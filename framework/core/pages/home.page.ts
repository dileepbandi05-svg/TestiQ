import { BasePage } from '../framework/base-page';
import { homeLocators } from '../locators/home.locators';

export class HomePage extends BasePage {
  readonly path = '/';

  async showsContent(): Promise<void> { await this.actions.see(this.find(homeLocators.content)); }
}
