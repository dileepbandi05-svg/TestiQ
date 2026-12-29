import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/** The real path of an existing file inside `root`, also when links are involved. */
export function inside(root: string, path: string): string {
  const real = realpathSync(resolve(root, path));
  const way = relative(realpathSync(root), real);
  if (!way || way.startsWith('..') || isAbsolute(way)) throw new Error(`${path} is outside of the test project.`);
  return real;
}
