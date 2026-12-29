import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Reporter, Result } from '../api.js';
import { JavaResults } from './events.js';

const EVERY = 400;
const LONGEST_FILE = 200_000_000;
type Listener = Pick<Reporter, 'hide' | 'log' | 'redact' | 'evidence' | 'result'>;

/** Reads what Maven and the tests say until they end. `dir` takes the evidence on its way, `onExit` ends what a test left running. */
export async function followJava(child: ChildProcess, events: string, dir: string, reporter: Listener, onExit: () => unknown, onResult?: (result: Result) => void): Promise<{ code: number | null; results: JavaResults; said: string[] }> {
  const said: string[] = [];
  let waiting: { stream: 'stdout' | 'stderr'; line: string }[] = [];
  const listen = (stream: 'stdout' | 'stderr') => once(createInterface({ input: child[stream]! }).on('line', (line) => { waiting.push({ stream, line }); if (said.length < 5000) said.push(line); }), 'close');
  const reading = [listen('stdout'), listen('stderr')];
  let uploads: Promise<unknown> = Promise.resolve();
  let files = 0;
  const results = new JavaResults({ hide: (v) => reporter.hide(v), result: (r) => { reporter.result(r); onResult?.(r); } }, (key, title, text) => {
    const n = ++files;
    if (n > 1000) return;
    uploads = uploads.then(async () => {
      const path = join(dir, `evidence-${n}.txt`);
      await writeFile(path, reporter.redact(text));
      await reporter.evidence(path, `${String(n).padStart(3, '0')}-${title.replace(/[^\w-]+/g, '-').slice(0, 80)}.txt`, key);
      await rm(path);
    }).catch((e: Error) => reporter.log('system', `Evidence could not be stored: ${e.message}`));
  });
  let at = 0;
  // Events come before the output, so that a value the test received is known when the output that may show it is sent.
  const take = async () => {
    at = await readFrom(events, at, (text) => results.read(text));
    const lines = waiting;
    waiting = [];
    for (const { stream, line } of lines) if (worthShowing(line)) reporter.log(stream, line);
  };
  let busy: Promise<void> = Promise.resolve();
  const timer = setInterval(() => { busy = busy.then(take); }, EVERY);
  try {
    const [code] = await once(child, 'exit') as [number | null]; // rejects when the program cannot start
    await onExit();
    await Promise.all(reading);
    await busy;
    await take();
    await uploads;
    return { code, results, said };
  } finally { clearInterval(timer); }
}

/** Reads what was added to a file. A link that the test put there instead is not followed. */
async function readFrom(path: string, at: number, use: (text: string) => void): Promise<number> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
  if (!file) return at;
  try {
    const { size } = await file.stat();
    if (size <= at || size > LONGEST_FILE) return at;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size - at), 0, size - at, at);
    // Only whole lines, so that no character is cut in two.
    const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
    use(buffer.subarray(0, end).toString('utf8'));
    return at + end;
  } finally { await file.close(); }
}
const worthShowing = (line: string): boolean => !/^\[INFO\]\s*(?:-*|-+<.*>-+|--- .*)?$|^\[INFO\] (?:Scanning for projects|Building api-tests|from pom\.xml|Finished at|T E S T S)|re-run Maven|^\[ERROR\]\s*$|\[Help 1\]/.test(line);
