/** An answer of Appium that says the command failed. */
export class AppiumError extends Error { constructor(readonly code: string, message: string) { super(message); } }

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
export type By = 'text' | 'part' | 'id' | 'description' | 'xpath';

const java = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
/** The element in the words of UiAutomator, or as another strategy. */
export function locator(by: By, target: string, appPackage: string): { using: string; value: string } {
  if (by === 'xpath') return { using: 'xpath', value: target };
  return { using: '-android uiautomator', value: selector(by, target, appPackage) };
}
export function selector(by: Exclude<By, 'xpath'>, target: string, appPackage: string): string {
  const value = by === 'id' && !target.includes(':') ? `${appPackage}:id/${target}` : target;
  return `new UiSelector().${{ text: 'text', part: 'textContains', id: 'resourceId', description: 'description' }[by]}(${java(value)})`;
}

/** The part of the WebDriver protocol that Android tests need. */
export class Appium {
  private session = '';
  capabilities: Record<string, any> = {};
  constructor(private readonly url: string, private readonly stop: AbortSignal) {}

  static async ready(url: string): Promise<boolean> {
    try { return ((await (await fetch(`${url}/status`, { signal: AbortSignal.timeout(3000) })).json()) as { value?: { ready?: boolean } }).value?.ready === true; } catch { return false; }
  }

  async open(capabilities: Record<string, unknown>): Promise<void> {
    const value = await this.call('POST', '/session', { capabilities: { alwaysMatch: { platformName: 'Android', 'appium:automationName': 'UiAutomator2', ...capabilities }, firstMatch: [{}] } }, 300_000);
    this.session = `/session/${value.sessionId}`;
    this.capabilities = value.capabilities;
  }
  /** Also after a cancelled job, so that the device is free for the next one. */
  async close(): Promise<void> {
    if (this.session) await this.call('DELETE', this.session, undefined, 30_000, false).catch(() => {});
    this.session = '';
  }

  /** The id of the first match, or undefined. */
  async find(by: By, target: string, appPackage: string): Promise<string | undefined> {
    try { return (await this.at('POST', '/element', locator(by, target, appPackage)))[ELEMENT]; } catch (e) { if (e instanceof AppiumError && e.code === 'no such element') return undefined; throw e; }
  }
  /** Turns the pages of a list until the element can be seen. */
  async scrollTo(by: Exclude<By, 'xpath'>, target: string, appPackage: string): Promise<boolean> {
    try {
      await this.at('POST', '/element', { using: '-android uiautomator', value: `new UiScrollable(new UiSelector().scrollable(true)).scrollIntoView(${selector(by, target, appPackage)})` });
      return true;
    } catch (e) { if (e instanceof AppiumError && e.code === 'no such element') return false; throw e; }
  }
  click(id: string): Promise<void> { return this.at('POST', `/element/${id}/click`, {}); }
  clear(id: string): Promise<void> { return this.at('POST', `/element/${id}/clear`, {}); }
  type(id: string, text: string): Promise<void> { return this.at('POST', `/element/${id}/value`, { text }); }
  text(id: string): Promise<string> { return this.at('GET', `/element/${id}/text`); }
  back(): Promise<void> { return this.at('POST', '/back', {}); }
  source(): Promise<string> { return this.at('GET', '/source'); }
  async picture(): Promise<Buffer> { return Buffer.from(await this.at('GET', '/screenshot'), 'base64'); }
  size(): Promise<{ width: number; height: number }> { return this.at('GET', '/window/rect'); }
  /** What the device logged since the last call. */
  async log(): Promise<string[]> { return (await this.at('POST', '/se/log', { type: 'logcat' }) as { message: string }[]).map((l) => l.message); }
  /** Films the screen, at most half an hour. Android makes parts of three minutes; Appium joins them when ffmpeg is on the computer, otherwise only the last part is kept. */
  startVideo(): Promise<unknown> { return this.at('POST', '/appium/start_recording_screen', { options: { timeLimit: 1800, bitRate: 1_000_000, forceRestart: true } }); }
  async stopVideo(): Promise<Buffer> { return Buffer.from(await this.at('POST', '/appium/stop_recording_screen', {}) as string, 'base64'); }
  mobile(command: string, args: object): Promise<any> { return this.at('POST', '/execute/sync', { script: `mobile: ${command}`, args: [args] }); }

  private at(method: string, path: string, body?: unknown): Promise<any> { return this.call(method, this.session + path, body); }
  private async call(method: string, path: string, body?: unknown, limit = 60_000, stoppable = true): Promise<any> {
    const signal = AbortSignal.any([AbortSignal.timeout(limit), ...(stoppable ? [this.stop] : [])]);
    let res: Response;
    try {
      res = await fetch(this.url + path, { method, signal, headers: { 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    } catch (e) {
      if (this.stop.aborted) throw e;
      throw new Error(signal.aborted ? `The Android device did not react within ${limit / 1000} seconds.` : 'The connection to the Android device was lost. Is the Android window still open?');
    }
    const { value } = await res.json() as { value: any };
    if (!res.ok) throw new AppiumError(value?.error ?? 'unknown error', String(value?.message ?? `Appium answered with status ${res.status}`).split('\n')[0]!.slice(0, 1000));
    return value;
  }
}
