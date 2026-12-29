# Changelog

## 0.14.1 (2026-12-24)

- Fixed: the Application Explorer did not find the pages behind a sign-in when the start page has no link to them. It now also starts at the page that opens after signing in.

## 0.14.0 (2026-12-24), more for Android tests

- New steps *Swipe* and *Hold*.
- Video of the screen, kept if a test fails, always or never.
- Crashes and hanging apps (ANR) are found in the log of the device and fail the test, also after its last step. The result names the fault and the place in the code.
- Failed tests keep the log of the app, without lines of other apps and without known passwords.
- Phones without a cable: `start-android.cmd --pair` and `--wifi`. A broken connection is made again.
- The page Security Testing says "Not scanned yet" instead of showing zeros.
- New settings and migrations: none. Existing Android tests now keep a video when they fail.

## 0.13.0 (2026-12-24), Security Testing, release readiness, backup and HTTPS

- New page *Security Testing*: scans of websites, APIs, repositories and container images with OWASP ZAP, Trivy and Gitleaks. Only permitted environments, attacks only with the approval of an Admin Tester and never against production.
- Findings with severity, status, owner, history and repeated scans. Only a scan can verify that a finding is gone. List of the software in a repository or image, also as CycloneDX file.
- Security scans in pipelines and schedules, a security report in all formats, notifications, and explanations by the local AI apart from the findings.
- *Release readiness* in the Command Center: what is in the way of a release, by fixed rules.
- `scripts/backup.mjs` saves, checks and restores an installation. HTTPS with your own certificate. See [docs/deployment/production.md](docs/deployment/production.md).
- New colours: blue and violet on white, also in the dark theme.
- VS Code extension 0.11.0 starts security scans. Install the new file `vscode-extension/qa-assistant.vsix`.
- New service `security-worker`. New settings, all optional: `QORVEX_SECURITY_MEMORY`, `QORVEX_SECURITY_CPUS`, `QORVEX_TLS_DIR`, `QORVEX_HTTPS_PORT`. Migration 0015 is applied automatically.

## 0.12.0 (2026-12-24), the rest of Phase 9 and integration phase I6

- *Command Center*: one page for each project with its pass rate, runs that go on, release gates, failures, planned runs, workers, what is assigned to you, and what needs attention. It updates by itself.
- Notifications with a bell in the dashboard and a view in VS Code: your runs and pipelines, automatic runs that fail, assigned tests, defects and comments, AI analyses. Each person chooses the kinds.
- The Dashboard shows for each project what runs, what failed and which gates did not pass.
- Reports as PDF, also with Hindi, Telugu, Tamil, Kannada and Malayalam text.
- VS Code extension 0.10.0 shows runs and scripts that change in the dashboard without a refresh. Install the new file `vscode-extension/qa-assistant.vsix`.
- New settings: none. Migration 0014 is applied automatically.

## 0.11.0 (2026-12-24), Rest Assured API Hybrid Automation Framework

- API tests in Java with Rest Assured, TestNG and Maven, on the new page *API Automation* and in VS Code. Cucumber feature files are optional.
- Endpoint and service classes, models, request bodies, JSON schemas and scenarios made from an OpenAPI document.
- Endpoints with their last answer, time, coverage, tests and defects. Recommended scenarios and missing checks.
- Each run stores its requests and answers without secrets, and an Allure report.
- Production: only Admin Testers, after confirming. Requests that change data are refused unless they are allowed for that run.
- VS Code extension 0.9.0 sets up, finds, runs and debugs these tests.
- Fixed: on Windows, the extension found no tests in a folder that was opened from the command line.
- New service `api-worker`. New settings, both optional: `QORVEX_API_MEMORY`, `QORVEX_API_CPUS`. Migration 0013 is applied automatically.

## 0.10.0 (2026-12-24), Playwright Hybrid Automation Framework

- Each project chooses how its tests are built: plain Playwright, page objects, data-driven, keyword-driven or all of them. Cucumber feature files are optional. Playwright Test runs everything.
- Shared files for actions, page objects, API calls, data and keywords, which TEST IQ keeps up to date.
- Page objects and central locators made from the Application Explorer. Nothing is written twice.
- HTML and Allure reports of every run on the server, with masked passwords and without Allure's Google Analytics.
- The page Framework shows what can be used again and where scripts leave the conventions. The AI follows the project's framework, and its scripts are accepted only if they do.
- `TC-12` in the title of a test links that test to a test case.
- Sanity suites. Phones and tablets, and tests of one file at the same time, in browser configurations.
- New settings: none. Migration 0012 is applied automatically.

## 0.9.0 (2026-12-24), Phase 6 and integration phase I4

- Android tests: steps such as tap, type and should see, written without code, on an emulator or a phone. They use the same runs, evidence, defects, pipelines and schedules as the other tests.
- Uploaded apps (APK) with the last five builds, and apps that are already on the device.
- `start-android.cmd` starts the emulator and Appium on the computer that runs TEST IQ.
- New service `android-worker`.
- New settings: `QORVEX_APPIUM_URL`, optional. Migration 0011 is applied automatically.

## 0.8.0 (2026-12-24), Phase 8 and the schedules of Phase 9

- Git Intelligence for GitHub, GitLab and Azure DevOps: commits, pull requests, and the tests each one concerns, with the reason.
- CI/CD pipelines: sets of tests with a release gate, started by hand, by a commit or pull request, by a CI system or by a schedule. Results can be shown at the Git host.
- Schedules on weekdays or at intervals.
- Fixed: a project could be saved with an outdated time zone name such as Asia/Calcutta, which made its reports fail.
- New settings: none. Migration 0010 is applied automatically.

## 0.7.0 (2026-12-24), Phase 7

- Load tests: many users send a request at the same time, with limits for time, failures and throughput, and a comparison with the run before.
- Visual tests: pictures of pages are compared with approved ones, for each environment.
- Accessibility checks of pages with axe-core.
- New settings: none. Migration 0009 is applied automatically.

## 0.6.0 (2026-12-24), Phase 5

- API tests: collections of requests that run in order, with checks and values passed on from one answer to the next request.
- Database tests for PostgreSQL, MySQL and MariaDB. They can only read.
- Encrypted secrets and database connections for each environment.
- New service `service-worker` that runs these tests. They use the same runs, evidence, defects and test case history as browser tests.
- Long lines of text evidence no longer make a page wider than the window.
- Fixed: the recorder could lose the first click if it came right after the page appeared.
- The product is now called TEST IQ on every screen. Internal names, such as those of settings and containers, are unchanged.

## 0.5.0 (2026-12-23), Phase 4 and integration phase I5

- Local AI with Ollama and open models. It has no internet route.
- Requirement reviews, generated test cases and Playwright scripts, explained failures, and duplicate defects. Each is a suggestion to edit, accept or reject.
- Search by meaning, and a list of what to test first with its reasons.
- Run tests by describing them. A person confirms the list.
- Record of every model call.
- VS Code: *Generate Test Using AI*, *Ask AI About This Code*, *Analyze Failure*, *Run Tests in Plain Words*.
- Fixed: the Application Explorer now includes the sign-in page.
- New settings: run `node scripts/setup.mjs` before you start this version.

## 0.4.0 (2026-12-23), integration phases I1 to I3

- VS Code extension: sign-in, project and environment, Testing view, runs on this computer or on the server, debugging, recorder, evidence and reports.
- Local agent that runs Playwright on the tester's computer and reports to the server.
- Runs say when they used files that differ from the stored versions.
- *Connected editors* in the account menu, with *Disconnect*.
- Fixed: *Run failed tests again* did not find tests that have tags.

## 0.3.0 (2026-12-23), Phase 3

- Playwright scripts with an editor, versions, approval, tags and links to test cases.
- Browser worker for Chromium, Firefox and WebKit with a job queue, live status and log, cancellation, screenshots, videos and traces.
- Browser configurations.
- Recorder in the dashboard: use the page, and get a Playwright script and, if wanted, a test case.
- Locator suggestions after a failure, applied only when approved.
- Application Explorer: a map of pages, links and components, and the changes between two versions.
- `scripts/setup.mjs` adds new settings to an existing `.env`.

## 0.2.0 (2026-12-23), Phase 2

- Requirements with versions, import, traceability and coverage.
- Test suites and test cases with steps, tags, approval, and CSV and Excel import and export.
- Test plans, assigned runs and a manual execution workspace. Finished runs cannot be changed.
- Evidence files on runs and defects.
- Defects with a lifecycle, comments and retests that close or reopen the defect.
- Reports on screen and as Excel, CSV and HTML.

## 0.1.0 (2026-12-23), Phase 1

- Sign-in with Keycloak, three application roles, user administration.
- Projects, environments with encrypted test credentials, project members.
- Project isolation by PostgreSQL row-level security.
- Append-only audit log, including refused attempts.
- Angular application with light and dark themes and a phone layout.
- Docker Compose installation and a clean-installation acceptance test.
