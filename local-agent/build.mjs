// Bundles the agent and the Playwright reporter into single files. The VS Code extension uses this too.
import { build } from 'esbuild';
import { join } from 'node:path';

const here = import.meta.dirname;
export async function buildAgent(outdir) {
  const common = { bundle: true, platform: 'node', target: 'node20', nodePaths: [join(here, 'node_modules')], legalComments: 'linked', logLevel: 'warning' };
  await Promise.all([
    build({ ...common, entryPoints: [join(here, 'src/main.ts')], outfile: join(outdir, 'agent.cjs'), format: 'cjs', external: ['bufferutil', 'utf-8-validate'] }),
    // Loaded by the Playwright of the test project.
    build({ ...common, entryPoints: [join(here, '../workers/browser-worker/src/reporter.ts')], outfile: join(outdir, 'reporter.mjs'), format: 'esm' }),
  ]);
}
if (process.argv[1] === import.meta.filename) await buildAgent(process.argv[2] ?? 'dist');
