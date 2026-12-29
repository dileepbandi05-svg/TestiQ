import { test as base, type Page } from '@playwright/test';
import { Actions } from './actions';
import { ApiClient } from './api';
import { environment } from './environment';

/** Gives the page object of a class. A test always gets the same one: on(HomePage).open() */
export type On = <T>(PageObject: new (page: Page) => T) => T;
/** What tests, keywords and steps can use. */
export interface World {
  page: Page; on: On; actions: Actions;
  /** Has its own session. */
  api: ApiClient;
  /** Shares the sign-in of the page. */
  pageApi: ApiClient;
}

export const test = base.extend<Omit<World, 'page'>>({
  // Every failure says where the page was and what its console reported.
  page: async ({ page }, use, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await use(page);
    if (info.status !== info.expectedStatus) await info.attach('page-state', { contentType: 'text/plain', body: [`Page: ${page.url()}`, ...errors.slice(0, 50).map((e) => `Console: ${e}`)].join('\n') });
  },
  on: async ({ page }, use) => {
    const made = new Map<unknown, unknown>();
    await use(((PageObject: new (page: Page) => unknown) => {
      if (!made.has(PageObject)) made.set(PageObject, new PageObject(page));
      return made.get(PageObject);
    }) as On);
  },
  actions: async ({ page }, use) => { await use(new Actions(page)); },
  api: async ({ playwright }, use) => {
    const request = await playwright.request.newContext({ baseURL: environment.setting('apiBaseUrl', environment.baseUrl) || environment.baseUrl });
    await use(new ApiClient(request));
    await request.dispose();
  },
  pageApi: async ({ page }, use) => { await use(new ApiClient(page.request)); },
});
export { expect } from '@playwright/test';
export { environment };
