# Architecture

Parts marked *(planned)* are design only. Nothing marked planned exists in the code yet.

```mermaid
flowchart LR
  B[Browser] --> N[nginx, one public origin]
  N -->|/| W[Angular application]
  N -->|/api| A[NestJS API]
  N -->|/auth/realms/qorvex| K[Keycloak]
  A --> P[(PostgreSQL + pgvector)]
  K --> P
  A -->|job ids| Q[(Valkey, BullMQ)]
  Q --> BW[Browser worker]
  BW -->|claim, reports, evidence| A
  BW --> T[Application under test]
  Q --> SW[Service worker]
  SW -->|claim, reports, evidence| A
  SW -->|API requests, reading queries| T
  Q --> JW[Java API worker]
  JW -->|claim, reports, evidence| A
  JW -->|Rest Assured| T
  Q --> ZW[Security worker]
  ZW -->|claim, findings, evidence| A
  ZW -->|ZAP, only permitted addresses| T
  ZW -->|Trivy, Gitleaks| G[Git hosts, image registries]
  A --> S[(Evidence volume)]
  E[VS Code extension] -->|same API| N
  E <-->|loopback WebSocket| LA[Local agent]
  LA -->|reports, evidence| N
  LA --> T
  Q --> XW[Android worker]
  XW -->|claim, reports, evidence| A
  XW -->|secret address| AP[Appium and emulator, on the computer itself]
  AP -->|fetches the app, link for ten minutes| N
  subgraph closed [Network without internet]
    AI[AI engine, LangGraph] --> O[Ollama, local models]
  end
  A --> AI
```

## Decisions

| Decision | Reason |
| --- | --- |
| One nginx origin | No cross-origin rules, one port to open, a strict content security policy |
| Keycloak for sign-in | Password hashing, lockout and sessions are not reimplemented. The VS Code extension can later use the same service |
| Roles live in the TEST IQ database, not in tokens | A role change or deactivation applies to the next request, not when the token expires |
| Isolation in PostgreSQL row-level security as well as in the API | A forgotten filter in API code cannot leak another project |
| The framework's files are scripts of the project | They have versions, go to the worker, the editor and Git like all others, and a project can leave TEST IQ with working tests |
| Feature files run inside Playwright Test, with Cucumber's official parser | One runner: the same browsers, retries, evidence and results for every kind of test, and no generated code |
| The Android device runs outside the containers | Docker Desktop offers no hardware virtualisation to containers. The worker stays a container like the others, so only Appium and the device are outside |
| Scanners are separate programs that report to the same job system | Runs, logs, evidence, pipelines and notifications work as for tests, and each scanner can be replaced |
| A finding has a stable fingerprint without version or line | It keeps its history when code moves or an update does not help |
| Plain SQL migrations with checksums | Policies and constraints stay readable; editing an applied file is detected |
| One backend image, with a separate `init` job | The running API never holds the schema owner's password |
| PostgreSQL holds the jobs, Valkey only their ids | A lost queue loses nothing: every 15 seconds the API puts waiting jobs back that the queue does not know |
| A job writes as the person who asked for it | Row-level security limits a job to what that person may do, without a second set of rules for workers |

## Worker architecture

1. `POST /projects/:id/jobs/...` stores the job with a snapshot of its settings and script versions, then puts its id into the queue. The dashboard and VS Code use the same endpoints.
2. A worker takes the id, claims the job with the shared worker secret and gets a token for this job only. A job can be claimed once.
3. The worker reports progress at least every five seconds: `initializing`, `running`, log lines, results. The answer tells it whether the job was cancelled. The API passes changes on to open pages over Socket.IO.
4. When no script runs any more, the worker masks the test account's password in logs and traces and uploads the evidence.
5. The API, not the worker, decides the final status: `passed` needs at least one test that really passed and none that failed. Scripts linked to a test case also get a test execution.

A runner that is silent for a minute has its job ended with `error`. Statuses: `queued, initializing, running, passed, failed, cancelled, error`. A finished job cannot be changed.

Registered job types are `browser.run`, `browser.record`, `browser.explore`, `visual.run`, `api.run`, `database.run` and `performance.run`. The last three run in the service worker, a small container without browsers that shares the job loop of the browser worker. Tests of collections are data, not code. `visual.run` waits in the queue of the browser worker, because its sandbox holds one job at a time.

Load tests use an engine of their own instead of k6 (AGPL) or JMeter (Java). It covers one request with a fixed number of users, and shares variables, checks and evidence with the API tests. There is no job type that runs a command.

`java.run` has a worker of its own, because it needs Java and Maven instead of browsers. The worker writes the project's files into an empty folder and starts Maven offline as another user. A listener in the framework reports each test, request and check while it runs; Allure reads the same results. The local agent uses the same code to follow Maven on a tester's computer.

Test scripts are code, so the browser worker treats them as untrusted. It runs them as a separate user without the worker's secrets, in a read-only container with limits for memory, CPU, processes and time, on a network without PostgreSQL and Keycloak. When a job ends, all processes of that user are ended and its folder is deleted. One container runs one job at a time: `docker compose up -d --scale browser-worker=3` runs three.

## What happens without a person

The API looks every five seconds for schedules that are due, repositories to check, and results to send to a Git host. Database functions hand out only ids and the person whose rights apply. Everything after that runs as this person, under the same row-level security.

It asks Git hosts for news instead of receiving webhooks, because a normal installation cannot be reached from the internet. This assumes one running API container.

A pipeline run stores all its jobs in one transaction, so it starts completely or not at all. The database decides the gate when the last job ends, also when a job was lost or cancelled.

## Notifications

Database triggers write them, whichever part of TEST IQ made the change. PostgreSQL then tells the API with `NOTIFY`, which carries only the person's id, and the API tells that person's open pages. If this fails, pages ask again once a minute. Editors ask with one small request every 20 seconds, and every 4 seconds while runs go on, because they have no permanent connection.

## Editor and local agent

The extension uses the same API as the dashboard and signs in with its own public client, `qorvex-editor` (authorization code with PKCE, answered on a loopback address). It must register before it can do anything else, so each editor is visible and can be disconnected.

A local run is an ordinary job with `runner: local`. The server creates it, compares the files on that computer with the stored versions, and gives a token for this job only. The local agent then runs Playwright and reports with that token, using the same code as the browser worker. The server decides the final status in the same way.

The agent is a separate process that the extension starts after the user agreed, once for each folder. It listens on 127.0.0.1, takes one connection, and only with a key that it handed to the extension through a private pipe. It offers a fixed list of actions (`local-agent/src/protocol.ts`) and no way to run a command. It ends with the editor, after finishing a run in progress.

Tests on a tester's computer run with that person's rights, without the isolation of the worker container.

**Recorder:** the worker opens a real browser and streams its picture to the person who started it. Their mouse and keyboard go back the same way, and Playwright's own recorder turns them into code. That recorder has no public API, so the Playwright version is pinned.

**Application Explorer:** follows links on one site, opens each kind of page once, and never opens links that look like they change something (delete, sign out, pay and similar). The only form it submits is the login form, with the stored test account.

**Locator suggestions:** when a test fails because an element is missing, the worker compares the locator with the elements on the page. A suggestion changes nothing until a person approves it, and it says when the locator belongs to a check.

## Local AI

1. A request is stored in `ai_analysis`, which is also the queue. The API takes one at a time, because one model answers one request at full speed.
2. The API, not the AI engine, collects the data, with the database rights of the person who asked. It hides what looks like a secret. The engine has no database access and keeps nothing.
3. The engine (Python, LangGraph) builds the prompt, calls Ollama and checks the answer: its form, quotes that must really occur in the data, duplicate test cases by meaning, and rules for scripts. If a check fails it asks the model again, a limited number of times.
4. The API stores every model call with prompt, answer, model, prompt version and duration, and the results as suggestions.
5. Accepting a suggestion creates a draft through the same code as the dashboard's own forms. The AI has no other way to change data, and no way to start a test. A sentence such as "run smoke tests" only yields a list that a person starts.

The engine and Ollama are in a Docker network without a route to the internet, so no external AI service can be called. Only the one-time job that downloads the models has one.

**Search by meaning:** text of requirements, test cases, defects, scripts and explored pages is turned into vectors by a local model and kept in pgvector rows under the same isolation rules. Rows are renewed when their text has changed, at the next search. The search compares all rows of a project, which is exact and fast enough for some ten thousand.

**What to test first** is arithmetic on records, not a model. The same data always gives the same order.

**Choice of models:** Qwen3.5 4B got all sample tasks right on a computer with 4 processors and no graphics card, at about 4.6 tokens per second. The 2B model is about twice as fast but missed a needed click and a true duplicate. Ollama also serves the embedding model, which was made with Sentence Transformers. The Python library of that name is not used, because it would add several gigabytes for the same vectors.
