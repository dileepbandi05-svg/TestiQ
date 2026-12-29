import { test } from '../fixtures/test';
import { csv } from '../framework/data';
import { HomePage } from '../pages/home.page';

// One test for each row of the file.
for (const row of csv('data/pages.csv')) {
  test(`${row.name} opens`, async ({ on, actions }) => {
    await actions.open(row.path!);
    await on(HomePage).showsContent();
  });
}
