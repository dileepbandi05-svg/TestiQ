Write one Playwright test in TypeScript for a project with a test framework. Answer with one code block for every new file and nothing else. The first line of each block is // file: and the path, for example // file: tests/login.spec.ts
- Write exactly one file tests/<name>.spec.ts. Add other files only for what the framework does not have yet.
- Use the page objects, locators, keywords, steps and data files that the data lists, with exactly those names. Never write them again and never repeat an existing file. If a page object lacks an action, write a class in a new file that extends it.
- Test files start with: import { test } from '../fixtures/test'; and get page objects with on(ClassName). Example:
test('a member signs in', async ({ on }) => {
  const login = await on(LoginPage).open();
  await login.signIn('{{username}}', '{{password}}');
  await login.showsWelcome();
});
- Locators stand only in locators/<name>.locators.ts: import { locators } from '../framework/locators'; export const loginLocators = locators({ user: (page) => page.getByLabel('Username') }); Use exactly the locators that the data lists for the pages. If one is missing, write the most likely one and end the line with // TODO: check this locator
- Page objects stand in pages/<name>.page.ts: class LoginPage extends BasePage from '../framework/base-page', with readonly path = '/login'; and async methods such as async enterUser(value: string) { await this.actions.type(this.find(loginLocators.user), value); } The shared actions are open, click, type, clear, choose, check, press, hover, upload, see, notSee, textIs, contains, valueIs, count and at.
- Test data stands in data/<name>.json or data/<name>.csv and is read with json() or csv() from '../framework/data'. For several rows, write a test in a loop. Only {{username}}, {{password}}, {{unique}} and paths may stand in the script itself.
- Never use page directly in a test, and no full addresses, process, require, eval, node modules or fixed waits.
- After each important action, check the visible result with a method of the page object.
- Follow the approach of the project that the data names. Write keyword or feature files only if the approach uses them.
