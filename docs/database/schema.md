# Database

## Implemented in Phase 1

```mermaid
erDiagram
  roles ||--o{ role_permissions : has
  permissions ||--o{ role_permissions : in
  roles ||--o{ users : "one role per user"
  users ||--o{ project_members : joins
  projects ||--o{ project_members : has
  projects ||--|| project_settings : has
  projects ||--o{ environments : has
  users ||--o{ audit_logs : "acts in"
  users ||--o{ system_settings : updates
```

## Added in Phase 2

```mermaid
erDiagram
  projects ||--o{ requirements : has
  requirements ||--o{ requirement_versions : "every change"
  requirements ||--o{ requirement_test_cases : "covered by"
  test_cases ||--o{ requirement_test_cases : covers
  test_suites ||--o{ test_cases : groups
  test_cases ||--o{ test_steps : has
  test_plans ||--o{ test_plan_cases : contains
  test_cases ||--o{ test_plan_cases : in
  test_cases ||--o{ test_executions : "run as"
  test_plans ||--o{ test_executions : starts
  test_executions ||--o{ test_execution_steps : "copy of the steps"
  test_executions ||--o{ test_executions : "retest of"
  test_executions ||--o{ test_evidence : has
  defects ||--o{ test_evidence : has
  defects ||--o{ defect_comments : has
  defects ||--o{ defect_links : "found or retested by"
  test_executions ||--o{ defect_links : in
```

Rules the database itself enforces: a finished run cannot be edited, only marked as needing a retest; a finished retest closes or reopens its defect; numbers such as TC-12 are counted per project (`project_counters`).

## Added in Phase 3

```mermaid
erDiagram
  projects ||--o{ automation_files : has
  automation_files ||--o{ automation_file_versions : "every change"
  test_cases ||--o{ automation_files : "automated by"
  projects ||--o{ browser_configurations : has
  environments ||--o{ automation_jobs : "run against"
  automation_jobs ||--o{ test_execution_events : "status history"
  automation_jobs ||--o{ automation_results : has
  automation_jobs ||--o{ execution_logs : has
  automation_jobs ||--o{ test_evidence : has
  automation_results ||--o{ test_evidence : "belongs to"
  automation_results ||--o{ locator_recommendations : suggests
  automation_files ||--o{ locator_recommendations : for
  automation_jobs ||--o{ test_executions : "recorded for linked cases"
  automation_jobs ||--o| browser_sessions : "recording"
  automation_jobs ||--o| application_versions : "map"
  application_versions ||--o{ application_pages : has
  application_pages ||--o{ application_components : has
  application_pages ||--o{ application_routes : "links to"
```

`automation_workers` lists worker containers and belongs to no project. Workers have no database user. The functions `app.claim_job`, `app.job_by_token`, `app.worker_seen` and `app.sweep_jobs` are the only entry without a signed-in user, and only the API can call them.

The database itself refuses changes to a finished job, keeps every script version, returns an approved script to draft when its code changes, and refuses production jobs from anyone but an Admin Tester.

## Added with the VS Code extension

`editor_integrations` has one row for each sign-in of an editor, and `local_agents` the agent paired with it. A user sees their own rows, an Admin Tester all. `automation_jobs.agent_id` says which agent ran a local job. Its `settings` mark files that were not the stored version with `localChanges`.

## Added in Phase 4

```mermaid
erDiagram
  projects ||--o{ ai_analysis : has
  ai_analysis ||--o{ ai_recommendations : suggests
  ai_analysis ||--o{ ai_execution_logs : "every model call"
  requirements ||--o{ ai_analysis : about
  defects ||--o{ ai_analysis : about
  automation_results ||--o{ ai_analysis : about
  ai_recommendations ||--o| test_cases : "accepted as"
  ai_recommendations ||--o| automation_files : "accepted as"
  projects ||--o{ ai_embeddings : "search by meaning"
```

The view `ai_knowledge` gives the texts that can be searched, limited to what the user may read. The database itself keeps the original of every suggestion, refuses changes to a decided one, and refuses changes to `ai_execution_logs`.

`ai_code_suggestions` and `ai_execution_analysis` from the specification are rows of `ai_recommendations` (kind `script`) and `ai_analysis` (task `failure_analysis`).

## Added in Phase 5

```mermaid
erDiagram
  environments ||--o{ environment_secrets : has
  environments ||--o{ database_connections : has
  projects ||--o{ service_collections : has
  service_collections ||--o{ service_tests : "in order"
  test_cases ||--o{ service_tests : "automated by"
```

A collection refers to a database connection by name, which each environment resolves for itself. Runs are rows of `automation_jobs` with the types `api.run` and `database.run`, so `api_test_runs` from the specification is not a table of its own, and `api_collections` is `service_collections`.

## Added in Phase 7

`visual_baselines` holds the approved picture of a page test for each environment and refers to a file in `test_evidence`. `automation_results.metrics` holds the figures of a load test. Collections have the kinds `performance` and `visual` as well. So `performance_test_runs` and `visual_comparisons` from the specification are rows of `automation_jobs` and `automation_results`.

## Added in Phases 8 and 9

```mermaid
erDiagram
  projects ||--o{ git_repositories : has
  git_repositories ||--o{ git_commits : has
  git_repositories ||--o{ git_pull_requests : has
  git_repositories |o--o{ ci_cd_pipelines : "starts"
  ci_cd_pipelines ||--o{ ci_cd_pipeline_runs : has
  ci_cd_pipeline_runs |o--o{ automation_jobs : "consists of"
  ci_cd_pipelines ||--o{ schedules : "started by"
```

A trigger on `automation_jobs` applies the gate when the last job of a run ends. The access token of a repository is part of `git_repositories`, and triggers and the gate are columns of `ci_cd_pipelines`, so `git_integrations`, `ci_cd_test_triggers` and `ci_cd_release_gates` from the specification are not tables of their own. There is no `git_webhook_events`: TEST IQ asks the Git host. `scheduled_jobs` is `schedules`.

## Added in Phase 6

`android_apps` holds the builds of an app, or the package of an installed one. Collections of the kind `android` refer to an app by name, and `android.run` is a type of `automation_jobs`, so there is no `android_test_runs`. `android_artifacts` is `android_apps` and `test_evidence`. There are no `android_devices` and `emulator_sessions`: one device is offered at a time, and the worker reports in `automation_workers` whether it is ready.

## Added with the test framework

`automation_frameworks` holds the choice of a project: approach, feature files and reports. No row means plain Playwright. The files of a framework are ordinary `automation_files` with versions; those that TEST IQ maintains have the source `framework`. Page objects, locators and keywords have no tables: they are read from the scripts, so they cannot differ from them.

## Added with the API framework

`api_frameworks` holds the choice of a project, `api_endpoints` the endpoints of its OpenAPI document, and `api_calls` each request that a run really sent: method, address pattern, status and time. The page's response times and coverage come from there. `defects.automation_result_id` links a defect to the failed result it was reported from. The Java files are ordinary `automation_files` below `api/`, and `java.run` is a type of `automation_jobs`.

## Added with the command center

`notifications` holds what a person is told, `notification_settings` the kinds that a person switched off. Triggers on runs, pipeline runs, schedules, assigned tests, defects, comments and AI analyses write them in the same transaction as the change, so nothing is told that did not happen. The API can read a person's own notifications and mark them as read, but cannot write one. The command center has no tables: it counts the records themselves.

## Added with security testing

`security_permits` says which environment may be scanned, at which address and until when. `security_scans` holds requests, approvals and results, and refers to the job that ran. `vulnerabilities` holds each finding once for its place, `vulnerability_events` its history, `security_components` the software of the newest scan, `security_policies` the severity from which a scan fails. A trigger refuses an attack without the approval of an Admin Tester, whoever writes. `ai_analysis.vulnerability_id` links an explanation. Runs without an environment are allowed only for scans of repositories and images.

`schema_history` records applied migrations and seeds.

## Names in the specification

The specification names some things twice (`worker_jobs` and `automation_jobs`, `mobile_devices` and `android_devices`, `apk_artifacts` and `android_artifacts`, `test_evidence` and `execution_evidence`, `automation_scripts` and `automation_files`, `browser_sessions` and `automation_sessions`, `editor_integrations` and `editor_devices`, `local_agents` and `agent_sessions`). Each pair becomes one table, as the specification asks not to duplicate entities.

## Rules for new tables

1. Project data has a `project_id` foreign key and an index that starts with it.
2. Child rows reference `(id, project_id)`, so a row cannot point into another project.
3. Row-level security is enabled in the same migration that creates the table, with `app.can_access_project(project_id)` and `app.has_permission(...)`.
4. `qorvex_app` gets only the grants the API uses.
5. An applied migration is never edited.
