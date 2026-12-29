import { locators } from '../framework/locators';

export const homeLocators = locators({
  content: (page) => page.locator('body'),
});
