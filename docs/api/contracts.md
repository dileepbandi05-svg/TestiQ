# API contracts

The running system describes itself: http://localhost:8080/api/docs (interactive) and `/api/openapi.json`.

## Conventions

- Base path `/api/v1`, JSON, `Authorization: Bearer <Keycloak access token>`.
- Lists take `page`, `pageSize` (at most 100) and `search`, and return `{ items, total, page, pageSize }`.
- Errors are `application/problem+json` with `title`, `status`, `detail`, optional `errors[]` and `requestId`.
- Unknown fields are refused. In `PATCH`, a missing field is unchanged and `null` clears it.
- A project the user cannot access answers 404, the same as one that does not exist.

## Phase 1

| Method and path | Permission |
| --- | --- |
| `GET /health` | public |
| `GET /me` | any signed-in user |
| `GET /users` | user.view |
| `POST /users`, `PATCH /users/:id` | user.manage |
| `GET /projects`, `GET /projects/:id` | project.view and project access |
| `POST /projects`, `PATCH /projects/:id` | project.manage |
| `GET /projects/:id/members` | project.view and project access |
| `PUT`, `DELETE /projects/:id/members/:userId` | member.manage |
| `GET /projects/:id/environments` | project.view and project access |
| `POST`, `PATCH`, `DELETE /projects/:id/environments[/:envId]` | environment.manage |
| `GET /audit-logs` | audit.view |

## Phase 2

All paths start with `/projects/:projectId`. Archived projects refuse every change.

| Method and path | Permission |
| --- | --- |
| `GET /requirements[/:id]` | requirement.view |
| `POST /requirements`, `PATCH /requirements/:id`, `POST /requirements/import` | requirement.manage |
| `GET /test-suites`, `GET /test-cases[/:id]`, `GET /test-cases/export` | project access; Junior Testers receive only assigned cases |
| `POST`, `DELETE /test-suites[/:id]`, `POST /test-cases`, `PATCH /test-cases/:id`, `POST /test-cases/import` | testcase.manage |
| `GET`, `POST /test-plans`, `GET`, `PATCH /test-plans/:id` | plan.manage |
| `GET /executions[/:id]`, `PATCH /executions/:id/steps/:position`, `POST /executions/:id/finish` | execution.run; Junior Testers only for assigned runs |
| `POST /executions` | execution.manage |
| `GET /defects[/:id]` | project access |
| `POST /defects`, `POST /defects/:id/comments` | defect.create |
| `PATCH /defects/:id`, `POST /defects/:id/retest` | defect.manage |
| `GET /evidence`, `GET /evidence/:id/content` | access to the run or defect |
| `POST /evidence?executionId=` or `?defectId=` | defect.create and access to the run or defect |
| `GET /reports/:kind?format=json\|html\|csv\|xlsx` | report.view; contains only records the user can read |

## Phase 3

All paths start with `/projects/:projectId`. Junior Testers have none of these permissions.

| Method and path | Permission |
| --- | --- |
| `GET /automation/scripts[/:id]`, `GET /automation/scripts/:id/versions/:version` | automation.view |
| `POST /automation/scripts`, `PATCH /automation/scripts/:id` (needs `baseVersion`) | automation.manage |
| `GET /automation/configurations`, `GET /automation/project` (all files and the generated `playwright.config.ts`) | automation.view |
| `POST`, `PUT`, `DELETE /automation/configurations[/:id]` | automation.manage |
| `POST /automation/recommendations/:id/decision` | automation.manage |
| `GET /automation/framework` (choice, reusable parts, places that leave the conventions) | automation.view |
| `PUT /automation/framework`, `POST /automation/framework/pages` | automation.manage |
| `GET /api-automation` (framework, endpoints, coverage, tests, problems, recommended scenarios), `GET /api-automation/endpoints/:id` | automation.view |
| `PUT /api-automation`, `POST /api-automation/openapi`, `POST /api-automation/generate` | automation.manage |
| `POST /api-automation/runs` | automation.run; production also automation.production and `confirmProduction`. `allowChanges` allows requests that change data there |
| `GET /jobs[/:id]`, `GET /jobs/:id/logs?after=`, `GET /jobs/workers`, `GET /evidence?jobId=` | automation.view |
| `POST /jobs/runs`, `POST /jobs/explorations`, `POST /jobs/:id/rerun`, `POST /jobs/:id/cancel` | automation.run; production also automation.production and `confirmProduction` |
| `POST /jobs/recordings`, `POST /jobs/:id/recording/script` | automation.manage |
| `GET /application-versions[/:id]`, `GET /application-versions/:id/differences?with=` | automation.view |

## Phase 4

Permission `ai.use` (Admin and Senior Testers), except where noted. The paths after the first two start with `/projects/:projectId/ai`.

| Method and path | Purpose |
| --- | --- |
| `GET /ai/status` | Whether the AI can be used, and its models with licences |
| `PUT /ai/settings` | Choose an installed model (settings.manage) |
| `POST /analyses` | Ask. `task` is `requirement_analysis`, `test_generation`, `failure_analysis`, `defect_triage`, `script_generation`, `assistant`, `command`, `api_scenarios` or `security_finding` |
| `GET /analyses[/:id]`, `GET /analyses/:id/calls`, `POST /analyses/:id/cancel` | Follow, read the record of model calls, stop |
| `PATCH /suggestions/:id`, `POST /suggestions/:id/decision` | Edit, then `accepted` or `rejected`. Decided suggestions cannot change |
| `GET /search?q=&types=`, `POST /similar-defects` | Search by meaning |
| `GET /risk-selection?limit=` | Approved test cases, most urgent first, with the reasons |

`POST /analyses` answers at once with an id. The result follows by polling or as `analysis` in the live updates of the project. Without the AI, only these paths answer 503.

## Phase 5

All paths start with `/projects/:projectId`. Junior Testers have none of these permissions.

| Method and path | Permission |
| --- | --- |
| `GET /android-apps` | automation.view |
| `POST /android-apps` (multipart `name` and `file`, or JSON `name` and `package`), `DELETE /android-apps/:name` | automation.manage |
| `GET /services/collections?kind=api\|database\|performance\|visual\|android`, `GET /services/collections/:id` | automation.view |
| `POST`, `PUT`, `DELETE /services/collections[/:id]`, `POST`, `PUT`, `DELETE /services/collections/:id/tests[/:testId]`, `PUT /services/collections/:id/order` | automation.manage |
| `GET /services/secrets` (names only), `GET /services/connections` (without passwords) | automation.view |
| `PUT`, `DELETE /services/secrets/:environmentId/:name`, `POST`, `PUT`, `DELETE /services/connections[/:id]` | environment.manage |
| `POST /jobs/service-runs` with `environmentId`, `collectionId` and optional `testIds` | automation.run; production also automation.production and `confirmProduction` |

These runs are ordinary jobs of type `api.run`, `database.run`, `performance.run`, `visual.run` or `android.run`. Read, cancel and repeat them through `/jobs`.

## Phase 7

Load and page tests use the paths of Phase 5. In addition:

| Method and path | Permission |
| --- | --- |
| `PUT /services/results/:resultId/baseline` approves the picture of a page test for the environment of its run | automation.manage |
| `GET /jobs/:id` returns `metrics` and `before` for load tests, and `isBaseline` for page tests | automation.view |
| `GET /evidence?jobId=&resultId=` | automation.view |

Workers read the approved picture from `GET /runner/:jobId/baselines/:testId` with their job token.

## Git, pipelines and schedules

Below `/projects/:projectId`:

| Method and path | Permission |
| --- | --- |
| `GET /git/repositories`, `/git/commits`, `/git/pulls`, and one of them with `/:id`, which adds files and concerned tests | automation.view |
| `POST /git/repositories`, `PUT` and `DELETE /git/repositories/:id` | environment.manage |
| `POST /git/repositories/:id/check` | automation.run |
| `GET /pipelines`, `/pipelines/:id`, `/pipelines/runs`, `/pipelines/runs/:id` | automation.view |
| `POST /pipelines`, `PUT` and `DELETE /pipelines/:id`, `POST` and `DELETE /pipelines/:id/token` | automation.manage |
| `POST /pipelines/:id/runs`, `POST /pipelines/runs/:id/cancel` | automation.run |
| `GET /schedules` | automation.view |
| `POST /schedules`, `PUT` and `DELETE /schedules/:id` | automation.manage |

For CI systems, with the token of one pipeline as bearer token:

| Method and path | Answer |
| --- | --- |
| `POST /ci/runs` with `commit` and `branch`, both optional | `id`, `number`, `status`, `finished`, `passed`, `total`, `error`, `url` |
| `GET /ci/runs/:id` | the same, for runs of this pipeline |

A pipeline run is `running`, `passed`, `failed`, `cancelled` or `error`. Its tests are ordinary jobs with `origin: "pipeline"`.

## Security testing

All below `/projects/:projectId/security`.

| Operation | Permission |
| --- | --- |
| `GET /overview`, `/scans`, `/scans/:id`, `/findings`, `/findings/:id`, `/components` | security.view |
| `POST /scans` with `kind` (`web`, `web_active`, `api`, `repository`, `image`) and `environmentId`, `repositoryId` or `image` | security.scan. Answers `{ id, jobId }`; `jobId` is null while the scan waits for approval. Admin Testers send `confirmActive` for attacks and `confirmProduction` for production |
| `PATCH /findings/:id` with `status`, `note`, `assignedTo`, `acceptedUntil` | security.scan, for `accepted` security.approve. `verified` is refused |
| `POST /findings/:id/retest` | security.scan |
| `POST /scans/:id/decision` with `approve`, `note`; `PUT` and `DELETE /permits/:environmentId`; `PUT /policy` | security.approve |

`GET /projects/:id/reports/security` needs security.view. A pipeline step `{ type: "security", scan: "web" | "repository" }` runs a scan. The AI task `security_finding` takes `vulnerabilityId`.

## Command center and notifications

| Operation | Permission |
| --- | --- |
| `GET /overview` | Signed in. One entry for each own project: running, failed in the last 24 hours, gates not passed, open critical defects |
| `GET /projects/:id/command-center` | Member. `automation` is null without automation.view |
| `GET /notifications?unread&page&pageSize` | Signed in, own ones only |
| `POST /notifications/read` with `{ ids }`, or `{}` for all | Signed in, own ones only |
| `GET` and `PUT /notifications/settings` with `{ muted }` | Signed in. Kinds: run, automatic, assigned, defect, ai |
| `GET /sync?projectId&after` | Signed in. For editors: unread, news after this id, and marks that change when runs or scripts change |

`GET /projects/:id/reports/:kind?format=pdf` answers with a PDF. An open page receives `notification` in the live updates.

## Editors

Tokens of the client `qorvex-editor` work only after `POST /editors`, and stop working when the editor is disconnected.

| Method and path | Who |
| --- | --- |
| `POST /editors`, `PUT /editors/agent` | the editor itself |
| `GET /editors`, `DELETE /editors/:id` | own editors; Admin Tester: all |

For a local run, `POST /projects/:projectId/jobs/runs` takes `runner: "local"` and `localFiles` (`path`, `sha256`, `run`) and answers with a job token. `titles` limits any run to certain tests. A run with local changes is not recorded for test cases.

## Live updates and runners

**Live updates:** Socket.IO at `/api/live`, with `auth: { token }`. Emit `watch` with `{ projectId }` or `{ jobId }` and receive `job`, `logs` and `results`.

**Runners:** `POST /runner/:jobId/report`, `/evidence` and `/finish` take the header `X-Job-Token`, which is valid for one job until it ends. `/worker/hello` and `/worker/claim` take `X-Worker-Token` and are not reachable through nginx.

## Results

The result of a run follows from its steps. The API refuses to finish a run while a step has no result, unless another step failed or was blocked.
