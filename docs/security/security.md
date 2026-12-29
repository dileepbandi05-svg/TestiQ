# Security

## Roles

| Permission | Admin Tester | Senior Tester | Junior Tester |
| --- | --- | --- | --- |
| project.view | every project | member projects | member projects |
| user.view | yes | yes | no |
| Requirements, test cases, test plans, assigning runs, managing defects | yes | yes | no |
| automation.view, manage, run | yes | yes | no |
| ai.use | yes | yes | no |
| Security scans and findings (security.view, security.scan) | yes | yes, attacks only after approval | no |
| Scan permits, approval of attacks, accepting a risk, security policy (security.approve) | yes | no | no |
| automation.production | yes, after confirming each run | no | no |
| Test cases and runs | all | all in member projects | only those assigned to them |
| Submitting and commenting on defects, evidence, reports | yes | yes | yes, reports cover only their own runs |
| project, member, environment, user and settings management, audit.view | yes | no | no |

## Controls in place

- **Sign-in:** authorization code flow with PKCE. Keycloak hashes passwords, requires 12 characters and locks out after 5 failures. Password grant is off.
- **Cross-site request forgery:** the API accepts only a bearer header and never a cookie, so another site cannot make an authenticated request.
- **Cross-site scripting:** Angular escaping, and a content security policy that allows scripts from this origin only.
- **Isolation:** the API connects as `qorvex_app`, which owns no table and cannot bypass row-level security. The database reads the role itself from `users`.
- **Test credentials:** AES-256-GCM, bound to their environment row, write-only through the API, left out of the audit log.
- **Evidence:** private files, served only through the API after the same access check. The type is checked by extension and content, HTML and SVG are refused, and downloads are never shown as a page.
- **Spreadsheets:** text that a spreadsheet program would run as a formula is neutralised in exports.
- **Audit:** written in the same transaction as the change. The API role cannot update or delete it, and a trigger blocks the owner too.
- **Notifications:** only database triggers write them, for members of the project. The API can read and mark a person's own, and nothing else. They disappear from view with the access to the project. Titles of tests and defects are part of them, stored passwords and tokens are not.
- **Exposure:** only nginx publishes a port, on 127.0.0.1. The Keycloak admin console and master realm are not proxied.
- **Test scripts and web pages** are treated as untrusted: separate user, no secrets of the worker, read-only container, resource limits, no route to PostgreSQL or Keycloak, everything ended and deleted after each job. An acceptance test runs a script that tries to break out.
- **Worker access:** claiming a job needs a secret and is not reachable from outside. Each job has its own token, stored only as a hash, and acts with the rights of the person who asked for it.
- **Test account in runs:** scripts get it as environment variables. The password is masked in logs, results and traces before they are stored, including its encoded forms. The recorder writes `process.env.QORVEX_PASSWORD` instead of a typed password.
- **Reports of runs** are made from masked data by a process that has no password. Google Analytics is removed from Allure reports. They are stored as zip files, because HTML served by TEST IQ itself could run scripts in its name.
- **Editors:** each sign-in is listed under *Connected editors* and can be disconnected, which ends it at once. The extension keeps its refresh token and the test account in the editor's secret storage. It asks before it connects without encryption, installs anything, or runs against production.
- **Local agent:** loopback only, one editor, a new key for each start, no requests from web pages, a fixed list of actions, files only inside the test folder.
- **Stored test passwords** never leave the server for a tester's computer. For local runs the tester types the account once.
- **Local AI:** the model server and the AI engine have no route to the internet, no database access and no published port. The engine needs a token. An acceptance test checks all four.
- **AI and data:** prompts contain only records that the person who asked may read, from one project. Passwords, tokens and keys are replaced before a prompt is built or stored; the editor does this before code leaves it.
- **AI and actions:** answers are data. They cannot start tests, run code or change records. Text from requirements, logs or pages could try to instruct the model, so it is marked as data, and the worst result is a bad suggestion that a person must accept.
- **AI record:** every model call is kept and cannot be changed or deleted by the application.
- **Android tests:** Appium accepts connections only from this computer, at an address made from the worker token, and its insecure features are off. Tests are data, not code: they can use elements of the screen, nothing else of the device. Appium fetches an app through a link with a random key that works for ten minutes. A connected phone is used only when `--phone` is given.
- **API and database tests:** their worker is on the network of the browser workers, without a route to PostgreSQL or Keycloak. It refuses addresses of TEST IQ itself and of its own container. Headers, redirects and paths cannot send a request to another server with the test account.
- **API tests in Java** are code and run like browser scripts: separate user, no secrets of the worker, read-only container, limits. Maven works offline. Tokens, keys and passwords are masked in logs, requests, answers and reports before they are stored, also tokens that a test receives when it signs in.
- **Java tests and production:** only Admin Testers, after confirming. The framework refuses requests that change data before they are sent, unless they are allowed for that run.
- **Secrets and database passwords:** encrypted like the test account, write-only, masked in logs, results and evidence. A stored password is not kept when a connection is pointed at another server.
- **Database tests only read:** one statement in a read-only transaction that is always rolled back, with limits for time and rows. Values are bound, not inserted into the query. An acceptance test tries to delete, drop, commit and run a second statement, in PostgreSQL and MySQL.
- **Load tests** can only reach the address of an environment, with at most 200 users for 10 minutes. They refuse TEST IQ's own services, and end within seconds when cancelled.
- **Page tests** open pages in the same sandbox as the Application Explorer and press nothing. Only a person can approve a picture, and each approval is in the audit log.
- **Git hosts:** only an Admin Tester connects a repository. The access token is encrypted and write-only, and the address of a connected repository cannot be changed, so a stored token never goes to another server. Redirects are not followed. Addresses of this computer and of TEST IQ's own services are refused, and the connection goes to exactly the address that was checked.
- **Pipeline tokens** start one pipeline and read its runs. Only their hash is stored.
- **Runs that nobody starts by hand** use the present rights of the person who saved the pipeline or schedule last. They pass the same checks in API and database as that person's own requests.
- **Production:** only an Admin Tester can start automation against a production environment, and must confirm it. API and database both check this.
- **Security scans:** only of environments with a valid permit for exactly this address. Attacks need the approval of an Admin Tester for each scan and are impossible against production and in pipelines. The database checks the approval too. ZAP stays inside the permitted address, and TEST IQ's own services are refused as targets.
- **Scanners** read what strangers wrote, so they run like test scripts: separate user, read-only container, limits, no route to PostgreSQL or Keycloak. Their versions and checksums are fixed. A repository cannot switch off parts of its own scan. Secrets found in a repository are left out of findings, logs and reports.
- **Findings and AI:** findings come from the scanners only. The AI explains them in a separate record, and numbers that it made up are pointed out.
- **HTTPS:** optional, with your own certificate, TLS 1.2 or newer. Backups contain all secrets and are written with access for their owner only, where the system supports that.
- **Rate limit:** 300 requests per minute for each address.

## Known gaps

- The protection of production in Java tests works inside Rest Assured. Code that avoids Rest Assured or removes its filters on purpose is not stopped, only reported on the page *API Automation* if it removes them. Read scripts before you approve them.
- Admin and Senior Testers write scripts that receive the test account, so they can find out its password. Use accounts made for testing only.
- A read-only transaction does not stop every database function with side effects, and MySQL allows locks in it. Use a database account that can only read.
- Rows and answers are stored as evidence. Personal data of the tested system is then readable by Admin and Senior Testers of the project.
- An Admin Tester agrees once that a pipeline may use production. After that, commits, schedules and the token start it without asking.
- A Git host can be connected over plain HTTP, for servers in your own network. The access token is then readable on the way. Use HTTPS.
- Every Senior Tester can start a load test against an environment that is not marked as production. Mark real systems as production.
- Masking works on text. A password shown in readable form on a page is visible in screenshots and videos.
- Traces contain the session cookies of the test account.
- Scripts can reach every address the worker container can reach, including the internet and your local network.
- Tests that run from VS Code act with the rights of the person at that computer. The extension is off in untrusted workspaces. Read code from others before you run it.
- While debugging, the test account is in the environment of the debugged process and visible in the debugger.
- The local copy of a trace and the local HTML report are not masked. Both folders are in `.gitignore`.
- Hiding secrets from the AI works with patterns. A password in an ordinary sentence is not recognised.
- Uploaded files are not scanned for viruses.
- An imported Excel file is limited to 5 MB but not checked for its unpacked size. Only Admin and Senior Testers can import.
- Without the settings in [Use in a network](../deployment/production.md), traffic is plain HTTP. That is acceptable on localhost only.
- Permits record what an Admin Tester confirmed. TEST IQ cannot check whether the owner of a system really agreed.
- Public container images can be scanned without a permit. This only downloads them.
- Backups are not encrypted. Keep them in a protected place.
- Access tokens are kept in the browser's session storage for up to 5 minutes each.
- `QORVEX_ENCRYPTION_KEY` cannot be rotated yet.
- There is no multi-factor sign-in policy yet, although Keycloak supports it.
