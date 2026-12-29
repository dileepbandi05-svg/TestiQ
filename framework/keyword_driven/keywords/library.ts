import { keywords, type Library } from '../framework/keywords';
import { homeLocators } from '../locators/home.locators';
import { HomePage } from '../pages/home.page';

/** What keyword files of this project can use, besides the keywords of the framework. */
export const library: Library = {
  locators: { home: homeLocators },
  keywords: keywords({
    'open home page': async ({ on }) => { await on(HomePage).open(); },
  }),
};
