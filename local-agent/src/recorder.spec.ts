import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

test('recorded code keeps no address, user name or password', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/browser/recorder.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
  const { cleanRecording } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0]!.contents).toString('base64')}`) as typeof import('./browser/recorder.ts');
  const code = cleanRecording(`  await page.goto('http://shop.test/login');
  await page.getByRole('textbox', { name: 'User' }).fill('asha');
  await page.getByRole('textbox', { name: 'Password' }).fill('typed by hand');
  await page.getByLabel('Note').fill('password reset');`, { baseUrl: 'http://shop.test', username: 'asha', password: 'other' });
  assert.equal(code, `  await page.goto('/login');
  await page.getByRole('textbox', { name: 'User' }).fill(process.env.QORVEX_USERNAME!);
  await page.getByRole('textbox', { name: 'Password' }).fill(process.env.QORVEX_PASSWORD!);
  await page.getByLabel('Note').fill('password reset');`);
});
