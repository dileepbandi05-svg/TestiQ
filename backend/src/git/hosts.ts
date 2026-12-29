import { type Answer, HostProblem } from './outbound.js';

export type Provider = 'github' | 'gitlab' | 'azure';
export interface Commit { sha: string; message: string; author: string; at: string; url: string }
export interface Pull { number: number; title: string; author: string; state: 'open' | 'merged' | 'closed'; source: string; target: string; sha: string; url: string; at: string }
export interface Change { path: string; status: 'added' | 'changed' | 'removed' | 'renamed' }
export type State = 'running' | 'passed' | 'failed' | 'cancelled' | 'error';
export interface Report { sha: string; state: State; name: string; text: string; url: string }

/** What TestiQ needs from a Git host. Everything but `report` only reads. */
export interface GitHost {
  defaultBranch(): Promise<string>;
  commits(branch: string): Promise<Commit[]>;
  pulls(): Promise<Pull[]>;
  commitFiles(sha: string): Promise<Change[]>;
  pullFiles(number: number): Promise<Change[]>;
  report(report: Report): Promise<void>;
}
export type Call = (method: string, url: string, headers: Record<string, string>, body?: unknown) => Promise<Answer>;

export const DEFAULT_URL: Record<Provider, string> = { github: 'https://api.github.com', gitlab: 'https://gitlab.com/api/v4', azure: 'https://dev.azure.com' };
export const PATHS: Record<Provider, { pattern: RegExp; example: string }> = {
  github: { pattern: /^[\w.-]+\/[\w.-]+$/, example: 'owner/repository' },
  gitlab: { pattern: /^[\w.-]+(\/[\w.-]+)+$/, example: 'group/repository' },
  azure: { pattern: /^[^/?#%\\]+\/[^/?#%\\]+\/[^/?#%\\]+$/, example: 'organisation/project/repository' },
};
const MANY = 50;
type Json = any;

export function gitHost(provider: Provider, base: string, path: string, token: string | null, call: Call): GitHost {
  const headers: Record<string, string> = !token ? {}
    : provider === 'github' ? { authorization: `Bearer ${token}` } : provider === 'gitlab' ? { 'private-token': token } : { authorization: `Basic ${Buffer.from(`:${token}`).toString('base64')}` };
  if (provider === 'github') Object.assign(headers, { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' });
  const ask = async (url: string, method = 'GET', body?: unknown): Promise<Json> => {
    const { status, body: answer } = await call(method, `${base.replace(/\/+$/, '')}${url}`, headers, body);
    if (status >= 200 && status < 300 && status !== 203 && answer !== undefined) return answer;
    throw new HostProblem(explain(status, !!token, method !== 'GET'));
  };
  return provider === 'github' ? github(path, ask) : provider === 'gitlab' ? gitlab(path, ask) : azure(path, ask);
}

function explain(status: number, hasToken: boolean, writing: boolean): string {
  // Azure answers a missing or wrong token with a sign-in page: 203, or a redirect.
  if (status === 401 || status === 203 || (status >= 300 && status < 400)) return hasToken ? 'The Git host does not accept the access token. It may have expired.' : 'This repository needs an access token.';
  if (status === 403 || status === 429) return writing ? 'The access token may not write commit statuses.' : hasToken ? 'The Git host refused. The access token may lack the right to read, or there were too many requests.' : 'The Git host allows no more requests without an access token for now. Add one.';
  if (status === 404) return hasToken ? 'The repository or branch was not found, or the access token may not see it.' : 'The repository or branch was not found. A private repository needs an access token.';
  return `The Git host answered with status ${status}.`;
}

type Ask = (url: string, method?: string, body?: unknown) => Promise<Json>;
const q = encodeURIComponent;
const list = (value: Json): Json[] => { if (Array.isArray(value)) return value; throw new HostProblem('This address does not answer like the chosen Git host. Check the type and the address.'); };

function github(path: string, ask: Ask): GitHost {
  const repo = `/repos/${path}`;
  const files = (all: Json): Change[] => list(all).map((f) => ({ path: f.filename, status: f.status === 'added' || f.status === 'removed' || f.status === 'renamed' ? f.status : 'changed' }));
  return {
    defaultBranch: async () => (await ask(repo)).default_branch,
    commits: async (branch) => list(await ask(`${repo}/commits?sha=${q(branch)}&per_page=${MANY}`)).map((c) => ({ sha: c.sha, message: c.commit.message, author: c.commit.author?.name ?? '', at: c.commit.committer?.date ?? c.commit.author.date, url: c.html_url })),
    pulls: async () => list(await ask(`${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${MANY}`)).map((p) => ({
      number: p.number, title: p.title, author: p.user?.login ?? '', state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed', source: p.head.ref, target: p.base.ref, sha: p.head.sha, url: p.html_url, at: p.updated_at,
    })),
    commitFiles: async (sha) => files((await ask(`${repo}/commits/${sha}`)).files ?? []),
    pullFiles: async (n) => files(await ask(`${repo}/pulls/${n}/files?per_page=100`)),
    report: async (r) => { await ask(`${repo}/statuses/${r.sha}`, 'POST', { state: ({ running: 'pending', passed: 'success', failed: 'failure', cancelled: 'error', error: 'error' } as const)[r.state], context: r.name, description: r.text.slice(0, 140), target_url: r.url }); },
  };
}

function gitlab(path: string, ask: Ask): GitHost {
  const repo = `/projects/${q(path)}`;
  const files = (all: Json): Change[] => list(all).map((f) => ({ path: f.new_path, status: f.new_file ? 'added' : f.deleted_file ? 'removed' : f.renamed_file ? 'renamed' : 'changed' }));
  return {
    defaultBranch: async () => (await ask(repo)).default_branch,
    commits: async (branch) => list(await ask(`${repo}/repository/commits?ref_name=${q(branch)}&per_page=${MANY}`)).map((c) => ({ sha: c.id, message: c.message, author: c.author_name, at: c.committed_date, url: c.web_url })),
    pulls: async () => list(await ask(`${repo}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=${MANY}`)).map((m) => ({
      number: m.iid, title: m.title, author: m.author?.name ?? '', state: m.state === 'merged' ? 'merged' : m.state === 'closed' ? 'closed' : 'open', source: m.source_branch, target: m.target_branch, sha: m.sha ?? '', url: m.web_url, at: m.updated_at,
    })),
    commitFiles: async (sha) => files(await ask(`${repo}/repository/commits/${sha}/diff?per_page=100`)),
    pullFiles: async (n) => files(await ask(`${repo}/merge_requests/${n}/diffs?per_page=100`)),
    report: async (r) => { await ask(`${repo}/statuses/${r.sha}`, 'POST', { state: ({ running: 'running', passed: 'success', failed: 'failed', cancelled: 'canceled', error: 'failed' } as const)[r.state], name: r.name, description: r.text.slice(0, 140), target_url: r.url }); },
  };
}

function azure(path: string, ask: Ask): GitHost {
  const [organisation, project, name] = path.split('/').map((p) => q(p)) as [string, string, string];
  const repo = `/${organisation}/${project}/_apis/git/repositories/${name}`;
  const web = (rest: string) => `https://dev.azure.com/${organisation}/${project}/_git/${name}/${rest}`;
  const branch = (ref: string | undefined) => (ref ?? '').replace(/^refs\/heads\//, '');
  const get = (url: string) => ask(`${repo}${url}${url.includes('?') ? '&' : '?'}api-version=7.1`);
  const files = (all: Json): Change[] => list(all).filter((c) => c.item?.path && !c.item.isFolder && c.item.gitObjectType !== 'tree').map((c) => {
    const type = String(c.changeType);
    return { path: String(c.item.path).replace(/^\//, ''), status: /add/.test(type) ? 'added' : /delete/.test(type) ? 'removed' : /rename/.test(type) ? 'renamed' : 'changed' };
  });
  return {
    defaultBranch: async () => branch((await get('')).defaultBranch),
    commits: async (b) => list((await get(`/commits?searchCriteria.itemVersion.version=${q(b)}&searchCriteria.$top=${MANY}`)).value).map((c) => ({ sha: c.commitId, message: c.comment, author: c.author?.name ?? '', at: c.committer?.date ?? c.author.date, url: c.remoteUrl ?? web(`commit/${c.commitId}`) })),
    pulls: async () => list((await get(`/pullrequests?searchCriteria.status=all&$top=${MANY}`)).value).map((p) => ({
      number: p.pullRequestId, title: p.title, author: p.createdBy?.displayName ?? '', state: p.status === 'completed' ? 'merged' : p.status === 'abandoned' ? 'closed' : 'open',
      source: branch(p.sourceRefName), target: branch(p.targetRefName), sha: p.lastMergeSourceCommit?.commitId ?? '', url: web(`pullrequest/${p.pullRequestId}`), at: p.closedDate ?? p.creationDate,
    })),
    commitFiles: async (sha) => files((await get(`/commits/${sha}/changes`)).changes),
    pullFiles: async (n) => {
      const last = list((await get(`/pullRequests/${n}/iterations`)).value).at(-1);
      return last ? files((await get(`/pullRequests/${n}/iterations/${last.id}/changes`)).changeEntries) : [];
    },
    report: async (r) => {
      await ask(`${repo}/commits/${r.sha}/statuses?api-version=7.1`, 'POST',
        { state: ({ running: 'pending', passed: 'succeeded', failed: 'failed', cancelled: 'error', error: 'error' } as const)[r.state], description: r.text.slice(0, 140), targetUrl: r.url, context: { name: r.name, genre: 'test-iq' } });
    },
  };
}
