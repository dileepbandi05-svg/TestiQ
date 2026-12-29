import type { Locator, Page } from '@playwright/test';
import { Actions } from './actions';
import type { Find, Scope } from './locators';

/** What pages and components have in common. */
abstract class Part {
  protected readonly actions: Actions;
  constructor(readonly page: Page, protected readonly scope: Scope = page) { this.actions = new Actions(page); }

  /** The element of a locator from the folder locators. */
  protected find(locator: Find, ...values: string[]): Locator { return locator(this.scope, ...values); }
  /** A component inside this page, for example this.component(Navigation, homeLocators.navigation). */
  protected component<T>(Component: new (page: Page, scope: Scope) => T, root?: Find): T { return new Component(this.page, root ? root(this.scope) : this.scope); }
}

/** A part that several pages share, such as the navigation or a dialog. */
export abstract class BaseComponent extends Part {}

/** A page of the application. Its class says what a person can do there, not how the page is built. */
export abstract class BasePage extends Part {
  /** The path of the page. Parts such as :id are filled in when it is opened. */
  abstract readonly path: string;

  async open(values: Record<string, string> = {}): Promise<this> {
    await this.actions.open(this.address(values));
    return this;
  }
  async isOpen(values: Record<string, string> = {}): Promise<void> { await this.actions.at(this.address(values)); }

  private address(values: Record<string, string>): string {
    return this.path.replace(/:(\w+)/g, (_, name: string) => {
      if (values[name] === undefined) throw new Error(`${this.path}: give a value for ${name}.`);
      return encodeURIComponent(values[name]);
    });
  }
}
