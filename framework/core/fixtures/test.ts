import { test as base } from '../framework/test';

// The project's own fixtures and hooks. Tests import test and expect from this file.
interface Fixtures { hooks: void }

export const test = base.extend<Fixtures>({
  hooks: [async ({}, use) => {
    // Runs before every test.
    await use();
    // Runs after every test, also after a failed one.
  }, { auto: true }],
});
export { environment, expect } from '../framework/test';
