# TEST IQ QA Assistant

Create, record, run and debug Playwright tests, and API tests in Java with Rest Assured, with your own TEST IQ server.

1. Run **TEST IQ: Connect to Server** and sign in with your browser.
2. Select a project and an environment.
3. Run **TEST IQ: Set Up Playwright Project** or **TEST IQ: Set Up API Tests**. Both ask before they install anything.
4. Run tests from the Testing view, the TEST IQ sidebar or the command palette.

The AI assistant uses the local model of your server. It writes suggestions, and nothing is saved or run before you agree.

Tests run on this computer through a local agent, or on the server. Every run also appears in the dashboard. Debug runs stay on this computer.

Browser tests need Node.js 20 or newer. API tests need a JDK 17 or newer and Apache Maven 3.9 or newer, and debugging them needs the extension *Debugger for Java*. The workspace must be trusted. The extension sends data only to the server you connect to. Maven fetches libraries from Maven Central.
