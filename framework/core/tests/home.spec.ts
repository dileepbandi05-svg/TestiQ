import { test } from '../fixtures/test';
import { HomePage } from '../pages/home.page';

test('the home page opens', async ({ on }) => {
  const home = await on(HomePage).open();
  await home.showsContent();
});
