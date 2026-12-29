import type { Locator, Page } from '@playwright/test';

/** Where to look: the whole page, or the part that belongs to a component. */
export type Scope = Page | Locator;
/** Finds one element. Further values make it flexible, for example the name in a row. */
export type Find = (scope: Scope, ...values: string[]) => Locator;

/** Declares the locators of a page or component. This is the only place where they are written. */
export const locators = <T extends Record<string, Find>>(all: T): T => all;
