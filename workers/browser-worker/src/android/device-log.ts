/** How an app ended: `title` in one line, `text` with the place in the code. */
export interface Crash { title: string; text: string }

const LINE = /^\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+ ([VDIWEFA]) (.*?)\s*: (.*)$/;
const KEEP = 3000;

/** Reads the log of a device. Keeps only what concerns one app, because other apps on a phone are nobody's business here. */
export class DeviceLog {
  private readonly processes = new Set<string>();
  private readonly lines: string[] = [];
  private readonly java = new Map<string, string[]>();
  private readonly ends: Crash[] = [];
  constructor(private readonly app: string) {}

  add(messages: string[]): void {
    for (const line of messages) {
      const [, pid, level, tag, text] = LINE.exec(line) ?? [];
      if (pid === undefined || tag === undefined || text === undefined) continue;
      const started = tag === 'ActivityManager' ? /^Start proc (\d+):([\w.]+)(?::[\w.]+)?\//.exec(text) : null;
      if (started && started[2] === this.app) this.processes.add(started[1]!);
      // The trace names its app only in its second line.
      if (tag === 'AndroidRuntime' && level === 'E') {
        if (text.startsWith('FATAL EXCEPTION')) this.java.set(pid, []);
        this.java.get(pid)?.push(text);
        if (this.ours(/^Process: ([\w.]+)/.exec(text)?.[1])) this.processes.add(pid);
      }
      if (tag === 'libc' && level === 'F' && text.startsWith('Fatal signal') && this.processes.has(pid)) this.ends.push({ title: text.split(', code')[0]!, text });
      const stuck = tag === 'ActivityManager' ? /^ANR in ([\w.]+)/.exec(text) : null;
      if (stuck && this.ours(stuck[1])) this.ends.push({ title: 'It did not react any more (ANR)', text });
      else if (!this.processes.has(pid)) continue;
      this.lines.push(line);
      if (this.lines.length > KEEP) this.lines.shift();
    }
  }
  private ours(name: string | undefined): boolean { return name === this.app; }

  text(): string { return this.lines.join('\n'); }
  /** The first crash of the app, or undefined. */
  crash(): Crash | undefined {
    for (const [pid, trace] of this.java) {
      if (!this.processes.has(pid)) continue;
      const at = trace.findIndex((l) => l.startsWith('Process: '));
      return { title: trace[at + 1] ?? 'Unknown exception', text: trace.join('\n') };
    }
    return this.ends[0];
  }
}
