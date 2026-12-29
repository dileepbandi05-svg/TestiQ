# TEST IQ in VS Code

For Admin and Senior Testers. You need VS Code or VSCodium 1.100 or newer and Node.js 20 or newer.

## Start

1. Install `vscode-extension/qa-assistant.vsix`: Extensions view, menu **...**, *Install from VSIX*.
2. Open a folder for your tests, or your application's folder.
3. Press F1 and run **TEST IQ: Connect to Server**. Sign in with your browser, then choose the project and environment.
4. Run **TEST IQ: Set Up Playwright Project**. It writes `playwright.config.ts`, gets the project's scripts, and asks before it pairs the local agent, installs Playwright or downloads browsers.

If your application runs on this computer, use an environment whose address starts with `http://localhost`.

## Run tests

| To run | Use |
| --- | --- |
| One test, file or suite | The run button in the Testing view or next to the test |
| Smoke or regression tests | **TEST IQ: Run Smoke Tests**, **Run Regression Tests** |
| What failed last time | **TEST IQ: Run Failed Tests** |
| Everything | **TEST IQ: Run All Tests** |
| On the server | **TEST IQ: Run on Server** |

A test belongs to the smoke tests if its script has the tag `smoke` in the dashboard, or if the code says `test('name', { tag: '@smoke' }, ...)`.

The first run on this computer asks for the test account. **TEST IQ: Change Test Account for This Computer** changes it. The browsers come from the browser configuration, or from the setting `qorvex.browsers`.

Every run appears in the dashboard with its results, log and evidence. The message at the end of a run opens it there. **TEST IQ: Stop Run** stops it, and so does *Cancel run* in the dashboard.

## API tests in Java

**TEST IQ: Set Up API Tests** gets the project's Rest Assured tests. They stand in the Testing view next to the browser tests. See [API automation in Java](api-framework.md#in-vs-code).

## Debug

Set a breakpoint and choose *Debug Test*. The browser is visible, and you can pause, continue and step. Debug runs stay on your computer and do not appear in the dashboard.

## Record

**TEST IQ: Start Browser Automation** opens Playwright's recorder. Use the page, add checks with the toolbar, then close the window. The code opens as a new test without your address, user name or password. Read it before you run it.

## Exchange scripts with the server

The *Test Explorer* in the TEST IQ sidebar shows which scripts are new or changed.

- **TEST IQ: Get Scripts from Server** updates your files. If you changed a file too, it asks which version to keep and can compare both.
- **TEST IQ: Send Changed Scripts to Server** sends what you select. A changed approved script becomes a draft and must be approved again in the dashboard.

You can run scripts before you send them. Such a run lists the changed files and is not recorded for test cases.

## AI assistant

The model runs on your TEST IQ server, not at a cloud service. Nothing it writes is saved or run before you agree.

- **TEST IQ: Generate Test Using AI** writes a test from your description or from a test case. It opens as unsaved text. Change it if needed, then *Save as Draft* stores the file here and a draft on the server, or *Discard*.
- **TEST IQ: Ask AI About This Code**, also in the right-click menu, explains or changes the open file or the selected lines. A change is shown next to your version, and only *Apply* writes it.
- **TEST IQ: Analyze Failure** explains a failed test of the last run, or of a run in *Execution History*.
- **TEST IQ: Run Tests in Plain Words** understands "Run smoke testing for login". It shows the tests it found, and you choose which run and where.

*AI Assistant* in the sidebar lists earlier requests, including tests that still wait for your review. Passwords, tokens and keys in code are replaced before the code leaves the editor, and put back into the answer.

## Reports and evidence

- **View Evidence**: screenshots, videos and traces of the last run, or of a run in *Execution History*.
- **Show Playwright HTML Report**, **Show Trace of Last Local Run**: from the last run on this computer.
- **Show Allure Report**: needs `allure` and `allure-playwright` in the test folder. *Set Up Playwright Project* installs them if the project's [framework](test-framework.md) uses Allure.
- **Generate Test Report**: the project's reports as HTML, Excel or CSV.

## Notifications

*Notifications* in the sidebar shows the same notifications as the bell in the dashboard, and the TEST IQ icon shows how many are unread. New ones also appear as a message. The setting `qorvex.notifications` turns the messages off. A run that you started and followed here is announced only once.

Runs and scripts that change in the dashboard appear here within about 20 seconds. **TEST IQ: Open Command Center in Dashboard** opens the [overview of the project](command-center.md).

## Security scans

**TEST IQ: Start Security Scan** scans an environment that an Admin Tester has permitted, or a connected repository, on the server. A repository is scanned as it is at the Git host, not with your local changes. A notification tells you when it is done, and **TEST IQ: Open Security Testing in Dashboard** shows the findings. See [Security testing](security-testing.md).

## Disconnect

**TEST IQ: Disconnect** ends the sign-in of this editor. For a lost computer, open the account menu in the dashboard, *Connected editors*, *Disconnect*. An Admin Tester can do that for everyone.

## In the dashboard

API, database and Android tests are written and run in the dashboard, not in the editor. The sidebar entries *API Testing*, *Mobile Automation* and *Device Manager* lead there.
