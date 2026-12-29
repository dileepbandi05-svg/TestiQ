// Bundles the extension, the local agent and the Playwright reporter into dist/.
import { build } from 'esbuild';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildAgent } from '../local-agent/build.mjs';

const here = import.meta.dirname;
const outdir = join(here, 'dist');
await rm(outdir, { recursive: true, force: true });
await Promise.all([
  build({
    entryPoints: [join(here, 'src/extension.ts')], outfile: join(outdir, 'extension.js'), bundle: true, platform: 'node', target: 'node20', format: 'cjs', minify: true,
    external: ['vscode', 'bufferutil', 'utf-8-validate'], nodePaths: [join(here, 'node_modules')], legalComments: 'linked', logLevel: 'warning',
  }),
  buildAgent(outdir),
]);
// The licences of the bundled libraries require their text to come along.
await writeFile(join(outdir, 'THIRD-PARTY-LICENCES.txt'), (await Promise.all(['ws', 'fflate'].map(async (name) =>
  `${name}\n\n${await readFile(join(here, 'node_modules', name, 'LICENSE'), 'utf8')}`))).join('\n\n'));
