# Browser automation

For Admin and Senior Testers. First add an environment to the project (Projects, then the project): its address, and if the application needs a sign-in, its login address and a test account.

## Write or record a test

**Automation, New script.** Files that end in `.spec.ts` are tests. Others are helpers that tests can import. Scripts are ordinary Playwright tests in TypeScript:

```ts
import { expect, test } from '@playwright/test';

test('members can sign in', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('User name').fill(process.env.QORVEX_USERNAME!);
  await page.getByLabel('Password').fill(process.env.QORVEX_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
});
```

Use paths such as `/login`, never full addresses, so that the test runs in every environment. Never write a password into a script.

**Automation, Record a test.** A browser on the server opens and appears on the page. Click and type in it. *Check visible*, *Check text* and *Check value* turn your next click into a check. *Type test password* fills in the stored password without showing it. Finish, look through the script, and save it. With a test case title, the steps also become a draft test case.

If many tests need a sign-in, put it into `tests/auth.setup.ts` and end that script with `await page.context().storageState({ path: '.auth/state.json' })`. It then runs once, before the others, which start signed in.

To share pages, locators and data between tests, choose a [test framework](test-framework.md) for the project.

## Approve and run

A changed script is a draft. **Approve** it so that it is part of *Run tests*. A single draft can still be run from its own page or by selecting it in the list.

The tags `smoke`, `sanity` and `regression` decide which approved tests such a run contains. **Browser Testing** holds browser configurations: which browsers, a phone or tablet to imitate, window size, time limit, retries, and when to keep screenshots, videos and traces.

A run page shows status and log live. A failed test shows the reason, its evidence, and a button to report a defect that is already filled in. When an element was not found but a similar one exists, there is a suggested locator. *Approve change* writes it into a new draft version of the script.

A script linked to a test case (*Edit details*) also adds each result to the history of that test case.

## Application Explorer

Opens the pages of the application through its links and lists headings, forms, fields, buttons, tables and API requests, with a locator for each. Explore again after a release and choose *Compare with* to see what changed. It presses no button and submits no form except the login form, so pages that open only through a button are not on the map.
