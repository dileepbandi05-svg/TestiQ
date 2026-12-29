import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { explore } from './explore.js';
import { runPageTests } from './pages.js';
import { record } from './record.js';
import { runTests } from './run.js';
import { APP, clearWorkspaces, killAll } from './sandbox.js';
import { serve } from './serve.js';

const { version } = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { version: string };
const { version: playwright } = JSON.parse(readFileSync(join(APP, 'node_modules/@playwright/test/package.json'), 'utf8')) as { version: string };
await clearWorkspaces();
const id = await serve({
  kind: 'browser', version, capabilities: { playwright, browsers: ['chromium', 'firefox', 'webkit'] },
  handlers: { 'browser.run': runTests, 'browser.explore': explore, 'browser.record': record, 'visual.run': runPageTests }, cleanUp: () => killAll(),
});
console.log(`Worker ${id} is ready (Playwright ${playwright})`);
