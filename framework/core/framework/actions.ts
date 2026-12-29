import { expect, type Locator, type Page } from '@playwright/test';
import { resolve } from './data';

/** What a test can do on a page. Playwright waits by itself until an element is ready. Texts may contain {{username}} and the like. */
export class Actions {
  constructor(readonly page: Page) {}

  async open(path: string): Promise<void> {
    if (/^\w+:\/\//.test(path)) throw new Error('Open a path such as /login. The address comes from the environment.');
    const answer = await this.page.goto(resolve(path));
    if (answer && answer.status() >= 500) throw new Error(`${path} answered with status ${answer.status()}.`);
  }
  async click(target: Locator): Promise<void> { await target.click(); }
  async type(target: Locator, value: string): Promise<void> { await target.fill(resolve(value)); }
  async clear(target: Locator): Promise<void> { await target.clear(); }
  async choose(target: Locator, option: string): Promise<void> { await target.selectOption({ label: resolve(option) }); }
  async check(target: Locator, on = true): Promise<void> { await target.setChecked(on); }
  async press(target: Locator, key: string): Promise<void> { await target.press(key); }
  async hover(target: Locator): Promise<void> { await target.hover(); }
  /** Files are part of the project, for example data/photo.json. */
  async upload(target: Locator, ...paths: string[]): Promise<void> { await target.setInputFiles(paths); }

  async see(target: Locator): Promise<void> { await expect(target).toBeVisible(); }
  async notSee(target: Locator): Promise<void> { await expect(target).toBeHidden(); }
  async textIs(target: Locator, text: string): Promise<void> { await expect(target).toHaveText(resolve(text)); }
  async contains(target: Locator, text: string): Promise<void> { await expect(target).toContainText(resolve(text)); }
  async valueIs(target: Locator, value: string): Promise<void> { await expect(target).toHaveValue(resolve(value)); }
  async count(target: Locator, number: number): Promise<void> { await expect(target).toHaveCount(number); }
  async at(path: string): Promise<void> { await expect(this.page).toHaveURL((url) => url.pathname === resolve(path)); }

  /** Repeats a group of steps until all of them succeed, for parts of an application that need several tries. */
  async retry(steps: () => Promise<void>, seconds = 15): Promise<void> { await expect(steps).toPass({ timeout: seconds * 1000 }); }
}
