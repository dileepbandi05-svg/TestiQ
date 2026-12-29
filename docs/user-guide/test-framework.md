# Test framework

This page is about browser tests. For API tests in Java, see [API automation in Java](api-framework.md).

For Admin and Senior Testers. A framework keeps a growing number of tests in order: pages, locators and test data are written once and used by every test. Each project chooses for itself. Without a choice, tests are plain Playwright scripts as before.

## Choose

**Automation, Framework, Choose a framework.**

| Approach | Use it when |
| --- | --- |
| Without a framework | There are only a few tests |
| Page objects | Testers write TypeScript, and pages are used by several tests |
| Data-driven | The same test runs with many values, one test for each row of a file |
| Keyword-driven | Testers write tests as rows of a table instead of code |
| Hybrid | All of these are wanted |

*Cucumber feature files* are a separate choice and off by default. **Playwright Test runs all tests**, whichever approach you choose.

TEST IQ adds the files that are missing. It never changes or removes yours. You can change the choice later; then only new files are added. New example tests are drafts and wait for approval. Remove the examples when you no longer need them, except `pages/home.page.ts` if another file uses it.

## The files

| Folder | Holds |
| --- | --- |
| `framework/` | Shared code of TEST IQ: actions, page object base, API client, data, keywords, feature files. Not editable. When TEST IQ has a newer version, the page Framework offers it |
| `fixtures/test.ts` | Your fixtures and hooks. Every test imports `test` and `expect` from here |
| `locators/` | All locators, in one place |
| `pages/`, `components/` | Page objects, and parts that several pages share |
| `data/` | Test data as CSV or JSON |
| `keywords/`, `features/`, `steps/` | Keyword tables, feature files and their steps |
| `config/environments.json` | Settings for each environment of the project, by its name. `default` applies to all. No passwords |
| `tests/` | The tests |

## Page objects

Explore the application first (*Application Explorer*). Then choose a page on the map and **Create page object**. Its locators and its methods, such as `enterUserName` and `pressSignIn`, are written for you. Locators that exist are used again, and a second page object for the same page is refused.

```ts
import { test } from '../fixtures/test';
import { LoginPage } from '../pages/login.page';

test('a member signs in [TC-12]', async ({ on }) => {
  const login = await on(LoginPage).open();
  await login.enterUserName('{{username}}');
  await login.enterPassword('{{password}}');
  await login.pressSignIn();
});
```

`{{username}}` and `{{password}}` are the test account of the environment, `{{unique}}` is a new value each time, and any other name is a setting of `config/environments.json`.

## Test data

```ts
for (const row of csv('data/members.csv')) {
  test(`adds ${row.name}`, async ({ on }) => { await on(MembersPage).enterFullName(row.name!); });
}
```

The first line of a CSV file names the columns. `json('data/members.json')` reads JSON.

## Keywords

A table in `keywords/`, run by a test file with `keywordTests(test, 'keywords/login.csv', library)`:

```
test,keyword,target,value
Sign in [TC-12],open,/login,
,type,login.userName,{{username}}
,type,login.password,{{password}}
,click,login.signInButton,
,at,/members,
```

Keywords: open, at, click, type, clear, choose, check, uncheck, press, see, not see, text is, contains, value is, count. The target is a locator, as `group.name`. Add the locator groups and your own keywords to `keywords/library.ts`. A mistake in the table is reported before anything runs, with its place.

## Feature files

`features/*.feature` in Cucumber's language, with steps in `steps/`. A test file runs one with `featureTests(test, 'features/home.feature', homeSteps)`.

## API and UI in one test

`api` has its own session, `pageApi` shares the sign-in of the page:

```ts
const { status, body } = await api.get('/api/members');
```

## Test cases

Write `TC-12` in the title of a test, or `@TC-12` above a scenario, and its result goes to the history of that test case. Without it, the test case linked to the script counts.

## Suites, browsers and devices

The tags `smoke`, `sanity` and `regression` decide which approved scripts a suite contains; a tag belongs to a whole script file. *Run failed tests again* on a run page is the retest. A browser configuration also chooses a phone or tablet to imitate, retries, the number of tests at the same time, and whether tests of one file may run at the same time.

## Reports

Every run on the server stores `html-report.zip` and `allure-report.zip` with its evidence, if both are chosen. Unpack one and open `index.html`. Passwords are masked, also inside the traces. To open a trace from the HTML report, use `npx playwright show-report <folder>`, because browsers do not load it from a file. Allure's own reports tell Google when they are opened; TEST IQ removes that part.

## Conventions

The page **Framework** lists each place that leaves the conventions, with file and line:

- locators outside the folder `locators`
- test data or full addresses in a script
- `page` used directly in a test, fixed waits, `process.env`
- tests that do not import from `fixtures/test`
- page objects or locators written twice, or methods and files that do not exist

For scripts that people write, this is advice. **Scripts from the AI cannot be accepted until they follow the conventions.** The AI is given the project's page objects, locators, data files and keywords, writes only what is missing, and suggests all new files together.

When an element is not found, the suggested locator is changed in `locators/`, so every test that uses it is repaired at once.

## Limits

- The recorder writes a plain script. Move its locators to `locators/` afterwards; the page Framework lists them.
- The check of test data sees fixed texts that are passed to page objects, actions and API calls directly. It does not follow variables.
- An imitated phone is a browser window with the size, touch and name of a phone, not a real one. For apps, see [Android testing](android-testing.md).
