# Implementation status

Statuses: Not Started, In Progress, Implemented, Tested, Blocked. A phase is complete only when its acceptance tests have passed. "Tested" says where.

| Step | Phase | Status |
| --- | --- | --- |
| 1 | Phase 1 Foundation | Tested (Linux, 2026-12-23) |
| 2 | Phase 2 QA management | Tested (Linux, 2026-12-23) |
| 3 | Phase 3 Browser automation | Tested (Linux, 2026-12-23) |
| 3 | I1 Extension, I2 Local agent, I3 Playwright | Tested (Linux, 2026-12-23). Android tests are written and run in the dashboard |
| 3 | Playwright Hybrid Automation Framework, asked for on 2026-12-24 | Tested (Windows 11 with Docker Desktop, 2026-12-24). What the AI writes with a real model was not tried |
| 5 | Rest Assured API Hybrid Automation Framework, asked for on 2026-12-24 | Tested (Windows 11 with Docker Desktop, 2026-12-24). What the AI writes with a real model was not tried |
| 4 | Phase 4 Local AI, I5 AI assistant | Tested (Linux, 2026-12-23) |
| 5 | Phase 5 API and database testing | Tested (Windows 11 with Docker Desktop, 2026-12-24) |
| 6 | Phase 6 Android, I4 Appium | Tested (Windows 11 with Docker Desktop, 2026-12-24), on an emulator |
| 7 | Phase 7 Performance, visual, accessibility | Tested (Windows 11 with Docker Desktop, 2026-12-24) |
| 8 | Phase 8 Git and CI/CD, I7 | Tested (Windows 11 with Docker Desktop, 2026-12-24), with a pretended Git host |
| 9 | Phase 9 Command center, I6 | Tested (Windows 11 with Docker Desktop, 2026-12-24) |
| 10 | Phase 10 Production readiness, I8 | In Progress. Backup, recovery, HTTPS and packaging: Tested (Windows 11 with Docker Desktop, 2026-12-24). Monitoring, multi-factor sign-in and key rotation: Not Started |
| 11 | Security Testing, asked for on 2026-12-24 | Tested (Windows 11 with Docker Desktop, 2026-12-24) with ZAP, Trivy and Gitleaks. Nuclei, MobSF and Dependency-Track: Not Started |
| 12 | More for Android: swipe, video, device log, crashes, wireless | Tested (Windows 11 with Docker Desktop, 2026-12-24) on an emulator. Pairing with a real phone was not tried |
| | Several Android devices at once | Not Started: does not fit into the memory of the owner's laptop. The owner decided on 2026-12-29 to use real devices, one at a time, instead |
| | iOS | On hold by the owner's decision of 2026-12-29. Needs a computer with macOS |

The order is explained in [docs/roadmap.md](docs/roadmap.md).

## On hold

- **iOS testing** — on hold by the owner's decision of 2026-12-29. It needs a computer with macOS, which the owner does not have now.

Android testing uses **real devices, one at a time** (the owner's decision of 2026-12-29), not emulators and not several at once. The feature for this already exists (`start-android.cmd --phone` or `--wifi`).

The owner's earlier holds of 2026-12-23 (running Android tests, running commands on the laptop) ended on 2026-12-24.

## Phase 1 report

**Features:** sign-in, three roles, user administration, projects, environments with encrypted credentials, members, project isolation, audit log, API standards, migrations, Docker Compose.

**Database:** migrations 0001 to 0003 and one seed (DSP Yuvatha and Burger House, without invented URLs or results). See [docs/database/schema.md](docs/database/schema.md).

**API:** 17 operations. See [docs/api/contracts.md](docs/api/contracts.md).

**Screens:** Dashboard, Projects, Project, Users, Audit log. Sections that do not exist yet are listed in the menu as "Not built yet" and cannot be opened.

**Dependencies:** see [docs/dependencies-and-licences.md](docs/dependencies-and-licences.md).

| Acceptance test | Result |
| --- | --- |
| Users can sign in | Passed, through the real Keycloak page, including the forced password change |
| Role restrictions work | Passed, in the API and directly in the database |
| Projects can be created | Passed, in the API and in the application |
| Project isolation is verified | Passed, in the API and directly in the database |
| Migrations run successfully | Passed, on an empty database; a second run changes nothing |
| Services start using documented instructions | Passed on Linux with Docker Engine 29. Not run on Windows |

Unit tests: 3 of 3 passed. Acceptance tests: 16 of 16 passed, with Chromium only.

**Security checks:** see [docs/security/security.md](docs/security/security.md), including known gaps.

**Known limitations:** HTTP on localhost only; not run on Windows or macOS; no backup scripts yet; `system_settings` and the autonomy mode are stored but have no screen yet, because nothing uses them before Phases 3 and 9.

## Phase 2 report

**Features:** requirements with versions and import; suites and test cases with steps, approval, import and export; test plans; assigned runs and manual execution; evidence; defects with lifecycle, comments and retest; traceability; reports.

**Database:** migration 0004, 15 tables, all with row-level security. See [docs/database/schema.md](docs/database/schema.md).

**API and permissions:** see [docs/api/contracts.md](docs/api/contracts.md) and [docs/security/security.md](docs/security/security.md).

**Screens:** Requirements, Test Planner, Test Cases, Manual Testing, Defects, Reports, and a project switcher.

**Dependencies added:** csv-parse, csv-stringify, read-excel-file, write-excel-file (all MIT).

| Acceptance test | Result |
| --- | --- |
| Create a requirement | Passed, in the API and on screen |
| Generate or create a test case | Passed for creating; generating with AI is Phase 4 |
| Execute it manually | Passed, by a Junior Tester on screen |
| Save evidence | Passed, including refusal of disguised files |
| Create a defect | Passed |
| Retest and update its status | Passed: a failed retest reopens the defect, a passed one closes it |
| Generate an accurate report | Passed, compared with the database records |

Unit tests: 12 of 12 passed. Acceptance tests for Phases 1 and 2: 26 of 26 passed, with Chromium only.

**Known limitations:** the Test Planner has no AI suggestions until Phase 4; the assignee and requirement pickers show at most 100 entries; not run on Windows or macOS.

## Phase 3 report

**Features:** Playwright scripts with versions, approval and tags; runs in Chromium, Firefox and WebKit with live status and log; screenshots, videos and traces; browser configurations; recorder; locator suggestions that a person approves; Application Explorer with version comparison. How to use them: [docs/user-guide/browser-automation.md](docs/user-guide/browser-automation.md).

**Files:** `backend/src/automation/`, `workers/browser-worker/`, `frontend/src/app/pages/auto/`, `infrastructure/docker/browser-worker.Dockerfile`, `tests/phase3*.spec.ts`, `tests/sample-site/`.

**Database:** migration 0005. See [docs/database/schema.md](docs/database/schema.md).

**API and permissions:** see [docs/api/contracts.md](docs/api/contracts.md) and [docs/security/security.md](docs/security/security.md).

**Screens:** Automation, Script, Browser Testing, Automated run, Recorder, Application Explorer, Application map.

**Dependencies added:** Playwright, BullMQ, ioredis, Socket.IO, CodeMirror, fflate, Valkey. Licences and the copyleft review of the browsers: [docs/dependencies-and-licences.md](docs/dependencies-and-licences.md). `npm audit` found no known vulnerabilities in production dependencies.

| Acceptance test | Result |
| --- | --- |
| Run a real Playwright test and show its real result | Passed, in all three browsers |
| Capture screenshot, video, trace, console and network errors | Passed |
| A failure is reported as failed, with its reason | Passed; runs without a result are an error, never a pass |
| Record a test and replay it | Passed, on screen |
| Suggest a locator without changing the test silently | Passed: only an approved suggestion makes a new draft version |
| Map an application and find what a release changed | Passed, on the sample application in `tests/sample-site` |
| Workers survive outages, cancelling works | Passed |
| A hostile script cannot reach secrets, database or worker files | Passed |
| Upgrade from Phase 2 | Passed on the database: migrations 0005 and 0006 on Phase 2 data, all kept |

Unit tests: backend 16 of 16, worker 5 of 5. Acceptance tests for Phases 1 to 3: 42 of 42 passed. The dashboard itself was tested in Chromium only.

**Fixed on the way:** in form dialogs the cursor could jump back to the first field during fast typing, and the fields stood side by side with overlapping hints.

**Known limitations**

- Not run against DSP Yuvatha or Burger House, because their test addresses are not known yet.
- Traces are downloaded and opened with `npx playwright show-trace`; there is no viewer in the dashboard. HTML and Allure reports come with I3.
- Evidence of a run appears when all its tests have ended.
- The recorder and the Explorer use Chromium only.
- Workers run on the same Docker host as the platform.
- Not run on Windows or macOS.

## I1 to I3 report: VS Code extension, local agent, Playwright

**Features:** connect with the browser; projects, environments and browser configurations; native Testing view with files, suites and tests; runs on this computer or on the server; stop; debugging with breakpoints; run smoke, regression, failed or all tests; recorder; evidence, traces, HTML and Allure reports; project reports; exchange of scripts with conflict check; status bar, history and output. How to use them: [docs/user-guide/vs-code.md](docs/user-guide/vs-code.md).

**Files:** `vscode-extension/`, `local-agent/`, `backend/src/editors/`, `backend/src/auth/editor-client.ts`, `workers/browser-worker/src/results.ts` (shared by worker and agent), `tests/phase3c-editor.spec.ts`.

**Database:** migration 0006 with `editor_integrations`, `local_agents` and `automation_jobs.agent_id`.

**API:** `/editors`, and local runs in `/jobs/runs`. See [docs/api/contracts.md](docs/api/contracts.md).

**Screens:** the extension's sidebar, and *Connected editors* in the dashboard.

**Dependencies added:** ws (MIT). For building only: esbuild, @vscode/vsce (MIT).

| Acceptance test (Workflow A) | Result |
| --- | --- |
| Open VS Code, connect, select a project | Passed in Visual Studio Code 1.151 on Linux, with a sample project |
| Select smoke tests, run them with Playwright, follow them live | Passed |
| Screenshot and trace, results in the editor | Passed |
| Open the same execution in the dashboard | Passed |
| A failure is shown as failed; run failed tests | Passed |
| Run on the server, stop a run, debug with a breakpoint | Passed |
| Start and save a recording | Passed. The clicks inside the recorder's own window were not automated |
| Disconnect an editor | Passed: its tokens stop working at once |

Unit tests: backend 16 of 16, worker 5 of 5, local agent 9 of 9. Acceptance tests for everything so far: 54 of 54 passed on a clean installation.

**Security checks:** see [docs/security/security.md](docs/security/security.md). Tested: no connection without the key or from a web page, no action outside the fixed list, no files outside the test folder, password masked in everything that is sent and not stored in plain text by the editor.

**Fixed on the way:** *Run failed tests again* did not find tests with tags, on the server too.

**Known limitations**

- Not run against DSP Yuvatha or Burger House, because their test addresses are not known yet.
- Not run on Windows, macOS or in VSCodium. The package uses nothing that is specific to Microsoft's build.
- Android tests cannot be started from the editor. The sidebar leads to the dashboard.
- Pause and resume work in debug runs only. Playwright cannot pause a normal run.
- The sign-in of the editor ends after an hour without use and after 10 hours at the latest.

## Phase 4 and I5 report: local AI, AI assistant in VS Code

**Features:** local models with checksum-verified installation; requirement reviews; generated test cases and Playwright scripts; explained failures; duplicate defects with probable cause and severity; search by meaning; risk-based test selection; running tests by describing them; record of every model call; choice of model. In VS Code: generate a test, ask about or change code, analyse a failure, run tests in plain words. How to use them: [docs/user-guide/ai.md](docs/user-guide/ai.md) and [docs/user-guide/vs-code.md](docs/user-guide/vs-code.md).

**Files:** `ai-engine/`, `backend/src/ai/`, `frontend/src/app/pages/ai/`, `vscode-extension/src/ai/`, `infrastructure/docker/ai-engine.Dockerfile`, `tests/phase4.spec.ts`.

**Database:** migration 0007 with `ai_analysis`, `ai_recommendations`, `ai_execution_logs`, `ai_embeddings` and the view `ai_knowledge`. See [docs/database/schema.md](docs/database/schema.md).

**API and permissions:** `/ai` and `/projects/:id/ai`. See [docs/api/contracts.md](docs/api/contracts.md) and [docs/security/security.md](docs/security/security.md).

**Screens:** AI Intelligence, AI request with review, Search by meaning, What to test first; AI buttons on requirements, test cases, defects and runs.

**Dependencies added:** Ollama, LangGraph, FastAPI, Uvicorn, httpx, Pydantic; models Qwen3.5 4B and 2B, Nomic Embed Text 1.5. Licences and the review of certifi and meteorjson (MPL-2.0): [docs/dependencies-and-licences.md](docs/dependencies-and-licences.md).

| Acceptance test | Result |
| --- | --- |
| Run inference locally | Passed, with Qwen3.5 2B on 4 processors without a graphics card |
| Generate test cases from requirements | Passed |
| Store AI-generated results | Passed, with every model call; the original text cannot be changed |
| Review and edit suggestions | Passed, in the API and on screen. Accepted ones become drafts, decided ones cannot change |
| No mandatory external AI API is called | Passed: model server and AI engine have no route to the internet |
| Explain a real failure, with quotes that occur in its records | Passed |
| Secrets do not reach the model, its records or the logs | Passed |
| Project isolation of AI requests and search | Passed, in the API and directly in the database |
| The platform works while the AI is off | Passed |
| Generate, change, explain and run from VS Code, each after asking | Passed in Visual Studio Code 1.151 on Linux |
| Upgrade from 0.4.0 | Passed on the database and `.env`: all data and settings kept |

Unit tests: AI engine 17 of 17, backend 22 of 22. Acceptance tests for everything so far: 67 of 67 passed on a clean installation.

**Fixed on the way:** the Application Explorer did not include the sign-in page, so generated sign-in tests had to guess its fields.

**Known limitations**

- The tests check the form, origin and handling of answers, not whether the model is right. Small models make mistakes: in the samples, 4B solved all tasks, 2B missed a needed click and a true duplicate. That is why a person decides.
- Without a graphics card an answer takes from half a minute to several minutes. Requests wait for each other.
- Graphics cards were not tested.
- API and Android tests are recognised in requests but cannot be generated. API tests can be written and run since Phase 5.
- Not run on Windows or macOS.

## Phase 5 report

**Features:** collections of API tests and of database tests that run in order; checks on status, time, headers, JSON fields, text, rows and columns; values passed on to later tests; encrypted secrets and database connections for each environment; links to test cases. Runs, live log, evidence, defects, cancelling and repeating work as for browser tests. How to use them: [docs/user-guide/api-and-database-testing.md](docs/user-guide/api-and-database-testing.md).

**Files:** `backend/src/services/`, `workers/browser-worker/src/services/`, `workers/browser-worker/src/serve.ts` (job loop shared by both workers), `frontend/src/app/pages/services/`, `infrastructure/docker/service-worker.Dockerfile`, `tests/phase5.spec.ts`.

**Database:** migration 0008 with `environment_secrets`, `database_connections`, `service_collections` and `service_tests`, all with row-level security. See [docs/database/schema.md](docs/database/schema.md).

**API and permissions:** see [docs/api/contracts.md](docs/api/contracts.md) and [docs/security/security.md](docs/security/security.md).

**Screens:** API Testing, Database Testing, Collection with test editor.

**Dependencies added:** mysql2 (MIT), and pg (MIT) in the worker. `npm audit` found no known vulnerabilities in the worker's production dependencies.

| Acceptance test | Result |
| --- | --- |
| Send requests, sign in, pass a token on, check the answers | Passed, in the API and on screen |
| Wrong answers, missing fields and values, time limits and unreachable servers are failures with their reason | Passed |
| Query real databases | Passed with PostgreSQL 17 and MySQL 8.4. MariaDB 11 was checked by hand only |
| Tests cannot change the database | Passed: delete, drop, commit and a second statement are refused, and the data is unchanged |
| Passwords, secrets and database passwords appear in no result, log, evidence or audit entry | Passed |
| TEST IQ's own services cannot be reached by a test | Passed |
| Roles, production confirmation and project isolation | Passed, in the API; isolation also directly in the database |
| Results are recorded for the linked test case; cancel and repeat a run | Passed |

Unit tests: backend 22 of 22, worker 17 of 17, local agent 8 of 9. The local agent test "shows the HTML report" fails in the container used here, because nothing answers on port 9323. It fails in the same way without the changes of this phase.

Acceptance tests of Phases 1, 2, 3 and 5: 55 of 55 passed, with Google Chrome on Windows, on an installation that was new before Phase 1. The recorder was corrected after a failure in between, and Phases 3 and 5 were repeated afterwards. **Not run:** 11 tests of the VS Code extension in a real editor (skipped), and the 12 tests of Phase 4, because the local AI is switched off on this computer.

**Fixed on the way:** the recorder could lose the first click if it came right after the page appeared. MySQL ends `SLEEP` at the time limit without an error; such a query now counts as timed out.

**Known limitations**

- PostgreSQL, MySQL and MariaDB only. No SQL Server or Oracle.
- No import from Postman or OpenAPI, and no file uploads in requests.
- A collection cannot repeat only its failed tests, because later tests may need values of earlier ones.
- Encrypted database connections (TLS) were not tested against a real server.
- API and database tests cannot be started from VS Code or by AI.
- Not run against DSP Yuvatha or Burger House, because their test addresses are not known yet.

## Phase 7 report

Built before Phase 6 at the owner's request, because running Android tests is on hold.

**Features:** load tests with limits, course and comparison with the run before; pictures of pages compared with approved ones; accessibility checks. How to use them: [docs/user-guide/performance-and-visual-testing.md](docs/user-guide/performance-and-visual-testing.md).

**Files:** `workers/browser-worker/src/services/load.ts`, `workers/browser-worker/src/pages.ts`, `workers/browser-worker/src/pictures.ts`, `frontend/src/app/pages/services/`, `tests/phase7.spec.ts`.

**Database:** migration 0009 with `visual_baselines` and `automation_results.metrics`. See [docs/database/schema.md](docs/database/schema.md).

**Screens:** Performance Testing, Visual Testing, editor for page tests, figures and pictures on the page of a run.

**Dependencies added:** pixelmatch (ISC), pngjs (MIT), axe-core (MPL-2.0, reviewed). `npm audit` found no known vulnerabilities in the worker's production dependencies.

| Acceptance test | Result |
| --- | --- |
| Measure real requests of several users, check limits, compare with the run before | Passed, in the API and on screen |
| Failing and unanswered requests are counted, with their reason | Passed |
| Cancel a load test; TEST IQ's own services cannot be loaded | Passed |
| Approve a picture, pass while the page is unchanged, fail with a difference when it changes | Passed, in the API and on screen |
| Each environment has its own pictures; approvals are in the audit log | Passed |
| Find accessibility problems, also behind the sign-in | Passed |
| Roles, production confirmation and project isolation | Passed |

Unit tests: backend 22 of 22, worker 23 of 23, local agent 8 of 9 (the same failure as in Phase 5). Acceptance tests of Phases 1, 2, 3, 5 and 7: 63 of 63 passed on a clean installation, with Google Chrome on Windows. **Not run:** the 11 editor tests and the 12 tests of Phase 4, for the reasons given in Phase 5.

**Known limitations**

- A load test sends one request. Sequences, and tokens from an earlier request, are not possible.
- The load comes from one container. The largest number of users, 200, was tried for 30 seconds. For the full 10 minutes only the memory was checked, with made-up times.
- Page tests use Chromium only, and cannot click or type before the picture is taken.
- Page speed as a visitor feels it (Core Web Vitals) is not measured.
- Pictures of pages longer than 10,000 pixels are cut there.

## Phase 8 report, with the schedules of Phase 9

**Features:** repositories at GitHub, GitLab and Azure DevOps with commits, pull requests and the tests they concern; pipelines with a release gate, started by hand, commit, pull request, CI system or schedule; results at the Git host; schedules. How to use them: [docs/user-guide/git-pipelines-and-schedules.md](docs/user-guide/git-pipelines-and-schedules.md).

**Files:** `backend/src/git/`, `backend/src/pipelines/`, `backend/src/automation/job-starter.ts`, `frontend/src/app/pages/git/`, `frontend/src/app/pages/pipelines/`, `tests/phase8.spec.ts`.

**Database:** migration 0010 with `git_repositories`, `git_commits`, `git_pull_requests`, `ci_cd_pipelines`, `ci_cd_pipeline_runs` and `schedules`.

**Dependencies added:** none.

| Acceptance test | Result |
| --- | --- |
| Connect a repository only if it can be read; its token stays secret; TEST IQ's own services are refused | Passed |
| Link a change to tests, by file and by the records named in the message | Passed |
| The gate follows the share of passed tests and open critical defects; a pipeline starts completely or not at all | Passed |
| Cancel a pipeline run | Passed |
| New commits and pull requests start pipelines, also without anyone asking, and the Git host gets the result | Passed |
| The step offered for CI systems starts the pipeline and fails or passes with the gate | Passed, as a shell script |
| Schedules start when due, and leave out times that are too late or while the run before is going on | Passed |
| Roles, production, project isolation, and rights lost later | Passed |
| The whole path on screen | Passed |

Unit tests: backend 26 of 26. Acceptance tests of Phases 1, 2, 3, 5, 7 and 8: 74 of 74 passed on a clean installation. Migration 0010 was tried on a copy of the installation in use. **Not run:** the 11 editor tests and the 12 tests of Phase 4, for the reasons given in Phase 5.

**Tried with the real hosts, only reading public repositories:** GitHub and GitLab completely. Azure DevOps: repository, commits and an empty list of pull requests; changed files need a token there. **Not tried with real hosts:** access tokens, and showing results at the host.

**Known limitations**

- TEST IQ asks the host once a minute, so a commit is noticed with a delay. Of several commits that arrive together, only the newest starts a pipeline.
- Only one branch of a repository is followed, besides pull requests. Each check reads the newest 50 commits and 50 pull requests.
- The YAML for GitHub Actions, GitLab CI and Azure Pipelines contains the tested script, but was not run in those systems.
- The API must run as one container, because it is also the clock.

## Phase 6 report, with I4

**Features:** Android tests with steps, on an emulator or a phone; apps with their last five builds; device state on the page; use in pipelines and schedules. How to use them: [docs/user-guide/android-testing.md](docs/user-guide/android-testing.md).

**Files:** `workers/browser-worker/src/android/`, `backend/src/services/android-apps.controller.ts`, `frontend/src/app/pages/services/android-apps.ts`, `frontend/src/app/pages/services/android-editor.ts`, `scripts/android.mjs`, `start-android.cmd`, `tests/phase6.spec.ts`, `tests/sample-app/`.

**Database:** migration 0011 with `android_apps`.

**Dependencies added:** none in the package. On the computer: Android emulator and image (Google's terms), Appium 3 and its UiAutomator2 driver (Apache-2.0).

| Acceptance test, on an Android 15 emulator | Result |
| --- | --- |
| Only real APK files, only from people who may manage tests; five builds are kept | Passed |
| Tests without a check or an element are refused | Passed |
| Install the app, sign in, scroll, keep and delete its data; find wrong texts, missing elements and a crash; the password stays hidden | Passed |
| Test an app that is already on the device | Passed |
| Cancel a run; the device is free afterwards | Passed |
| Run in a pipeline | Passed |
| The whole path on screen | Passed |
| Roles and project isolation | Passed |

Unit tests: worker 27 of 27. Acceptance tests of Phases 1, 2, 3 and 5 to 8: 83 of 83 passed. Migration 0011 was tried on a copy of the installation in use. **Not run:** the 11 editor tests and the 12 tests of Phase 4, for the reasons given in Phase 5.

**Known limitations**

- Not tried: a real phone, `--install` on a computer without the Android tools, macOS and Linux, and a real app of the owner. The tests used a small app made for them.
- One device and one Android run at a time.
- Someone must start the device by hand, also before a schedule. Otherwise the run ends with an error that says so.
- No recorder: steps are written by hand. No swipes other than scrolling to an element, and no web content inside apps.
- The emulator used about 3.5 GB of memory. The owner's laptop had 0.5 GB left with it, a second installation for the tests, the editor and a browser.

## Playwright Hybrid Automation Framework report

**Features:** a framework for each project (plain, page objects, data-driven, keyword-driven, hybrid), optional Cucumber feature files, HTML and Allure reports, page objects from the Application Explorer, a check of the conventions, AI scripts that must follow them. How to use it: [docs/user-guide/test-framework.md](docs/user-guide/test-framework.md).

**Files:** `framework/`, `backend/src/framework/`, `workers/browser-worker/src/reports.ts`, `frontend/src/app/pages/auto/framework.ts`, `ai-engine/qorvex_ai/prompts/framework_generation.md`, `tests/phase3d-framework.spec.ts`.

**Database:** migration 0012 with `automation_frameworks`.

**Dependencies added, all in the browser worker:** `@cucumber/gherkin`, `@cucumber/messages`, `@cucumber/cucumber-expressions` (MIT), `allure`, `allure-playwright` (Apache-2.0).

| Asked for | Where | Tested |
| --- | --- | --- |
| Page objects and components, central locators, fixtures and hooks, action library | `framework/core` | Real runs in Chromium and WebKit. Components: compiled only |
| JSON and CSV data, keywords, optional Cucumber | `framework/` | Real runs with CSV data, a keyword table and a feature file. JSON data: compiled only |
| Settings for each environment, API and UI in one test | `config/environments.json`, `framework/api.ts` | Real run |
| Parallel tests, browsers, devices | Browser configurations | Real run on an imitated Pixel 7, three at a time |
| Smoke, sanity, regression, retesting | Tags and *Run failed tests again* | Real sanity and smoke runs |
| Screenshots, videos, traces, HTML and Allure reports without the password | Evidence of the run | Contents searched for the password |
| Retries and failures, repair of a central locator | Run page | Real failure, repaired and run again |
| Traceability | `TC-12` in a title | Real run |
| Choice for each project, no duplicates, no shortcuts | Page Framework | Yes |
| AI generation and failure analysis | AI Intelligence | Rules and acceptance tested with prepared answers, **not with a model** |
| Git integration | Git Intelligence (Phase 8), scripts in the tester's own repository through the extension | Not changed |

Unit tests: worker 30 of 30, server 32 of 32, AI engine 24 of 24, local agent 9 of 9. Acceptance tests of Phases 1 to 3, 5 to 8 and the framework: 91 of 91 passed. Migration 0012 was tried on a copy of the installation in use. **Not run:** the 11 editor tests and the 12 tests of Phase 4.

**Fixed on the way:** Allure's reports contacted Google Analytics, also those of the editor. The local agent's tests could not start on Windows.

**Known limitations**

- The quality of framework scripts from the local models is unknown. A small model may need a person to correct its script before it can be accepted.
- A tag belongs to a script file, not to a single test in it.
- The recorder writes plain scripts, whose locators have to be moved by hand.
- The check of fixed test data does not follow variables.

## Rest Assured API Hybrid Automation Framework report

**Features:** API tests in Java with Rest Assured, TestNG and Maven, in the dashboard, on the server and in VS Code. How to use it: [docs/user-guide/api-framework.md](docs/user-guide/api-framework.md).

**Files:** `rest-framework/`, `backend/src/api-framework/`, `workers/browser-worker/src/java/`, `infrastructure/docker/api-worker.Dockerfile`, `frontend/src/app/pages/java/`, `local-agent/src/{discovery,execution}/java.ts`, `vscode-extension/src/api-automation/`, `ai-engine/qorvex_ai/prompts/api_scenarios.md`, `tests/phase5b-rest-assured.spec.ts`.

**Database:** migration 0013 with `api_frameworks`, `api_endpoints`, `api_calls` and the link from a defect to its failed result.

| Asked for | Where | Tested |
| --- | --- | --- |
| Configuration, request specification, sign-in, endpoints, services, models, payloads, assertions, JSON schemas, chaining | `rest-framework/core` | Real requests to a sample shop |
| CSV and JSON data, keywords, optional Cucumber | `rest-framework/` | Real runs. A project without Cucumber contains none of it |
| Smoke, sanity, functional, negative, regression, at the same time | TestNG suites | Real runs |
| Allure, log, evidence without secrets | Evidence of the run | Contents searched for the secrets |
| OpenAPI, generated tests, recommended scenarios, missing checks, coverage | Page API Automation | Generated tests found a planted fault |
| Failure analysis, defects, run again, pipelines | Run page | Fault, defect, repair, run again |
| VS Code: create, find, run, failure at its line, server runs | Extension 0.9.0 | In real VS Code on Windows |
| Debugging in VS Code | Local agent | The agent's part with a real Java debugger connection. The step through *Debugger for Java* was **not tried**, because that extension is not installed |
| Production | Permission, confirmation, refused changes | Yes, with requests counted at the shop |
| AI scenarios and failure analysis | AI Intelligence | Rules and acceptance tested with prepared answers, **not with a model** |

Unit tests: worker 33 of 33, server 42 of 42, AI engine 26 of 26, local agent 14 of 14. Acceptance tests of Phases 1 to 3, 5, 7, 8 and both frameworks: 96 of 96 passed. Editor tests: 13 passed, 11 of them in real VS Code on Windows, and the one for the AI assistant was skipped. Migration 0013 was tried on a copy of the installation in use. **Not run this time:** the 12 tests of Phase 4 and the Android tests of Phase 6.

**Fixed on the way:** the extension found no tests in a folder that was opened from the command line on Windows.

**Known limitations**

- The server runs Maven offline, so tests cannot add Java libraries there.
- Code that avoids Rest Assured on purpose is not stopped from changing data in production.
- One Java run at a time for each worker.

## Phase 9 report, with integration phase I6

**Features:** command center, notifications, PDF reports, and the editor in step with the dashboard. How to use them: [docs/user-guide/command-center.md](docs/user-guide/command-center.md). Schedules were built with Phase 8.

**Scope:** the wording of the original request for this phase was no longer at hand. The scope comes from the roadmap and from what earlier reports had left for Phase 9.

**Database:** migration 0014 with `notifications`, `notification_settings` and the triggers that write them.

**Dependencies added:** pdfkit (MIT) and Noto Sans fonts (OFL-1.1).

| Acceptance test | Result |
| --- | --- |
| The person who started a run is told at once, without loading the page again, and nobody else is | Passed |
| Failed automatic runs and schedules that did not start are told to those who may see them, once | Passed |
| Assigned tests, defects and comments; nobody is told about their own change | Passed |
| Notifications are private, cannot be written by the application, and disappear with the access | Passed, in the API and directly in the database |
| Each person chooses what they are told about | Passed, on screen |
| The figures of the command center agree with the records, and follow a run that someone else starts | Passed. Looked at 1280 and 390 pixels wide |
| Junior Testers see their own work only | Passed |
| Reports as PDF, with Telugu and Hindi text | Passed, and looked at |
| VS Code shows notifications, new scripts and runs by itself | Passed, in real VS Code on Windows |

Server unit tests: 44 of 44. Acceptance tests of Phases 1 to 3, 5, 7, 8, 9 and both frameworks on a new installation: 106 of 106 passed. Five suites failed at first, because too many ran at the same time for the limit of 300 requests a minute and the single browser worker, and passed one after another. Editor tests: 14 passed, 12 of them in real VS Code on Windows, and the one for the AI assistant was skipped. Migration 0014 was tried on a copy of the installation in use. **Not run this time:** the 12 tests of Phase 4 and the Android tests of Phase 6.

**Fixed on the way:** the command center showed the worker for API, database and load tests as not running although it was. The end of a server run started in VS Code was announced twice.

**Known limitations**

- No e-mail, Teams or Slack messages. Notifications are seen only in TEST IQ and VS Code.
- A PDF contains at most 2,000 rows, and signs without a font appear as "?".
- The notification about a finished AI analysis was tested in the database, not with a model.

## Security Testing and Phase 10 report (version 0.13.0)

**Features:** security scans with OWASP ZAP, Trivy and Gitleaks, findings, permits, release readiness, backup and recovery, HTTPS, new colours, scans from VS Code. How to use them: [docs/user-guide/security-testing.md](docs/user-guide/security-testing.md) and [docs/deployment/production.md](docs/deployment/production.md).

**Scope:** the master prompt of 2026-12-24 without what existed already. See the [comparison](docs/master-prompt-comparison.md).

**Database:** migration 0015. See [docs/database/schema.md](docs/database/schema.md).

**Dependencies added:** see [docs/dependencies-and-licences.md](docs/dependencies-and-licences.md).

| Acceptance test | Result |
| --- | --- |
| Nothing is scanned without a permit that fits the address and the period | Passed |
| Attacks need the approval of an Admin Tester, and never run against production | Passed |
| Planted mistakes in a website, an API, a repository, its history and an image are found | Passed, with the real scanners |
| Only a later scan of the same kind that ran to its end verifies that a finding is gone | Passed |
| Found secrets are not shown or stored | Passed |
| Scans in pipelines, the report, and the screens on a computer and a phone | Passed, and looked at |
| A project that was never scanned is not shown as clean | Passed |
| A backup is complete, and a changed backup is refused | Passed |
| After the whole installation is deleted, the backup brings back people, records and files | Passed |
| A restore over existing data undoes later changes and saves the old state first | Checked by hand, not an automatic test |
| HTTPS with your own certificate, including sign-in | Passed |
| A scan is started from VS Code | Passed, in real VS Code on Windows |

Unit tests: server 44 of 44, workers 38 of 38, local agent 14 of 14, AI engine 27 of 27. Acceptance tests on a new installation: 123 of 123 passed (Phases 1 to 3, 5, 7, 8, 9, both frameworks, security, recovery). One test each of Phases 8 and 9 failed at first because of weaknesses in the tests, which were corrected. Editor tests: 15 passed, and the one for the AI assistant was skipped. Migration 0015 was tried on a copy of the installation in use. **Not run this time:** the 12 tests of Phase 4 and the Android tests of Phase 6.

**Known limitations**

- Explanations of findings by AI were tested with prepared answers, not with a model.
- Nuclei is left out, because Windows Defender reported its templates as malware on the owner's computer. This is probably a false alarm, but the owner decides.
- MobSF and Dependency-Track do not fit into the memory of the owner's laptop next to the rest, so they could not be tested and were not built.
- No monitoring with Prometheus, Grafana or OpenSearch. No multi-factor sign-in, and the encryption key cannot be changed.

## More for Android report (version 0.14.0)

**Features:** steps Swipe and Hold, video, log of the app, detection of crashes and hanging apps, phones without a cable. How to use them: [docs/user-guide/android-testing.md](docs/user-guide/android-testing.md).

**Database and dependencies:** nothing new.

| Acceptance test, on an Android 15 emulator | Result |
| --- | --- |
| Swipe over an element and the screen, and hold | Passed |
| Video if a test fails, always or never; it plays on the page | Passed, and looked at |
| A crash after the last step fails the test, with its place in the code | Passed |
| An app that hangs is noticed | Passed |
| The log has no lines of other programs and no password | Passed |
| Wireless: connect, connect again after a break, run tests | Passed with the emulator reached over the network of the computer, not Wi-Fi. Connecting again was checked by hand |
| Pairing with a code | **Not tried**, because it needs a real phone. Only wrong entries were checked |

Unit tests of the workers: 42 of 42. All 11 tests of Phase 6 passed, and the 16 of Phase 1 and 11 of Phase 5 on the same new installation. The other suites were not repeated, because their code did not change.

**Known limitations**

- One device at a time. Without ffmpeg, only the last three minutes of a longer video are kept.
- Crashes in native code were tested with sample lines of a log, not with a real app.
- A video can show passwords that the app itself shows.

**0.14.1:** the Application Explorer also starts at the page that opens after signing in. Workers 42 of 42 unit tests, Phases 1, 3 (without its screen and editor tests) and 7 passed again.
