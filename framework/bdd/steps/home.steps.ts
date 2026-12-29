import { steps } from '../framework/bdd';
import { HomePage } from '../pages/home.page';

export const homeSteps = steps({
  'a visitor opens the home page': async ({ on }) => { await on(HomePage).open(); },
  'the page shows its content': async ({ on }) => { await on(HomePage).showsContent(); },
});
