import type { Result } from '../../workers/browser-worker/src/api.js';

/** The only things the agent does. There is no action that runs a command of the caller's choice. */
export interface Actions {
  /** Which tools are installed. Changes nothing. */
  'environment.check': { params: Record<string, never>; result: Tools };
  /** `npm install` in the test project. */
  'project.install': { params: Record<string, never>; result: { output: string } };
  /** Downloads Playwright's browsers. */
  'browsers.install': { params: { browsers: Browser[] }; result: { output: string } };
  'tests.discover': { params: Record<string, never>; result: { tests: FoundTest[]; errors: string[] } };
  /** Fetches the Java libraries of the API tests and compiles them. */
  'java.prepare': { params: Record<string, never>; result: { output: string } };
  /** Starts Java API tests that wait for a debugger. The event `debugger` names its port. */
  'java.debug': { params: JavaDebug; result: { started: true } };
  'run.start': { params: LocalRun; result: { started: true } };
  'run.stop': { params: { jobId: string }; result: { stopping: boolean } };
  /** Opens Playwright's recorder. Answers with the finished script when its window is closed. */
  'record.start': { params: { url: string; environment: RunEnvironment }; result: { code: string } };
  'record.stop': { params: Record<string, never>; result: { stopping: boolean } };
  /** Shows a trace in Playwright's trace viewer. The file must be inside the test project or `folder`. */
  'trace.show': { params: { path: string }; result: { opened: true } };
  'report.show': { params: { kind: 'html' | 'allure' | 'api-allure' }; result: { opened: true; url: string } };
}
export type Action = keyof Actions;
export type Browser = 'chromium' | 'firefox' | 'webkit';

export interface Tools {
  agent: string; platform: string; node: string | null; npm: boolean; playwright: string | null; browsers: Record<Browser, boolean>; allure: boolean;
  java: string | null; maven: string | null;
}
export interface FoundTest { engine: 'playwright' | 'java'; file: string; line: number; title: string; tags: string[] }
export interface RunEnvironment { name: string; baseUrl: string; loginUrl: string | null; username: string | null; password: string | null }
export interface LocalRun {
  /** The address of TEST IQ and the job token it gave for this run. */
  serverUrl: string; job: { id: string; token: string };
  /** Relative paths of the tests to run. */
  files: string[]; titles?: string[];
  /** For API tests in Java. The files are then test classes. */
  java?: JavaPart;
  browsers?: Browser[]; headed: boolean; trace: string; environment: RunEnvironment;
}

export interface JavaPart {
  suite: string | null; threads: number; readOnly: boolean; only?: { class: string; title: string }[];
  /** Secrets of the environment by name, as typed on this computer. */
  secrets: Record<string, string>;
}
export interface JavaDebug { id: string; files: string[]; java: JavaPart; environment: RunEnvironment }

export type AgentEvent =
  | { event: 'debugger'; jobId: string; port: number }
  | { event: 'result'; jobId: string; result: Result; trace?: string }
  | { event: 'log'; jobId: string; stream: string; message: string }
  | { event: 'finished'; jobId: string; outcome: 'completed' | 'cancelled' | 'error'; error?: string }
  | { event: 'output'; message: string };
export type Request = { id: number; action: string; params: unknown };
export type Answer = { id: number; result: unknown } | { id: number; error: string };
/** The first line the agent prints, for the process that started it. */
export interface Greeting { port: number; key: string; version: string }
