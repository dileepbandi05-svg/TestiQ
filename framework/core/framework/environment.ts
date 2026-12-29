import { existsSync, readFileSync } from 'node:fs';

type Settings = Record<string, string | number | boolean>;
const FILE = 'config/environments.json';
const all = (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}) as Record<string, Settings>;
const name = process.env.QORVEX_ENVIRONMENT ?? '';
const own = Object.entries(all).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

/** Where the tests run. Address and test account come from the environment in TEST IQ, never from a file. */
export const environment = {
  name,
  baseUrl: process.env.QORVEX_BASE_URL ?? '',
  loginUrl: process.env.QORVEX_LOGIN_URL ?? '',
  username: process.env.QORVEX_USERNAME ?? '',
  password: process.env.QORVEX_PASSWORD ?? '',
  /** A value of config/environments.json: that of this environment, or the one under "default". */
  setting<T extends string | number | boolean = string>(key: string, otherwise?: T): T {
    const value = own?.[key] ?? all['default']?.[key] ?? otherwise;
    if (value === undefined) throw new Error(`${FILE} has no value "${key}" for the environment "${name}" and none under "default".`);
    return value as T;
  },
};
