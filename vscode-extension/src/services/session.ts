import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import * as vscode from 'vscode';

interface Tokens { access_token: string; refresh_token: string; expires_in: number }
const CLIENT = 'qorvex-editor';
const KEY = 'qorvex.session';

/** The sign-in. Only the refresh token is kept, in the editor's secret storage. */
export class Session {
  url = '';
  private refreshToken = '';
  private access?: { value: string; expiresAt: number };
  private refreshing?: Promise<string>;
  private readonly changed = new vscode.EventEmitter<boolean>();
  readonly onChange = this.changed.event;

  constructor(private readonly secrets: vscode.SecretStorage) {}
  get connected(): boolean { return !!this.refreshToken; }

  /** Continues the sign-in of the last time, if it is still valid. */
  async resume(): Promise<boolean> {
    const saved = await this.secrets.get(KEY);
    if (!saved) return false;
    ({ url: this.url, refreshToken: this.refreshToken } = JSON.parse(saved) as { url: string; refreshToken: string });
    try { await this.token(); return true; } catch { return this.connected; }
  }

  /** Signs in with the browser: authorization code with PKCE, answered on a loopback address (RFC 8252). */
  async signIn(url: string, cancel: vscode.CancellationToken): Promise<void> {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
    try {
      const answer = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The sign-in took too long. Try again.')), 5 * 60_000);
        cancel.onCancellationRequested(() => { clearTimeout(timer); reject(new vscode.CancellationError()); });
        server.on('request', (req, res) => {
          const query = new URL(req.url ?? '/', redirect);
          if (query.pathname !== '/callback' || query.searchParams.get('state') !== state) { res.writeHead(404).end(); return; }
          const code = query.searchParams.get('code');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
            .end(`<!doctype html><html lang="en"><title>TEST IQ</title><body style="font:16px system-ui;margin:4em"><h1 style="font-size:22px">${code ? 'You are signed in' : 'The sign-in did not work'}</h1><p>You can close this page and return to your editor.</p></body></html>`);
          clearTimeout(timer);
          if (code) resolve(code); else reject(new Error(`The sign-in was refused: ${query.searchParams.get('error_description') ?? query.searchParams.get('error') ?? 'no reason given'}`));
        });
      });
      const query = new URLSearchParams({
        client_id: CLIENT, response_type: 'code', scope: 'openid', redirect_uri: redirect, state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      });
      const waiting = answer.catch((e: unknown) => e as Error); // no unhandled rejection while the browser opens
      if (!await vscode.env.openExternal(vscode.Uri.parse(`${realm(url)}/auth?${query}`, true))) throw new Error('The browser could not be opened.');
      const code = await waiting;
      if (code instanceof Error) throw code;
      this.url = url;
      await this.keep(await exchange(url, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }));
    } finally { server.close(); }
  }

  /** A valid access token. */
  token(): Promise<string> {
    if (!this.refreshToken) return Promise.reject(new Error('Connect to TEST IQ first.'));
    if (this.access && this.access.expiresAt > Date.now()) return Promise.resolve(this.access.value);
    return this.refreshing ??= (async () => {
      try {
        await this.keep(await exchange(this.url, { grant_type: 'refresh_token', refresh_token: this.refreshToken }));
        return this.access!.value;
      } catch (e) {
        if (e instanceof Refused) { await this.forget(); throw new Error('Your session has expired. Connect again.'); }
        throw e;
      } finally { this.refreshing = undefined; }
    })();
  }

  announce(): void { this.changed.fire(this.connected); }
  async forget(): Promise<void> {
    this.refreshToken = '';
    this.access = undefined;
    await this.secrets.delete(KEY);
    this.announce();
  }

  private async keep(t: Tokens): Promise<void> {
    this.access = { value: t.access_token, expiresAt: Date.now() + (t.expires_in - 20) * 1000 };
    this.refreshToken = t.refresh_token;
    await this.secrets.store(KEY, JSON.stringify({ url: this.url, refreshToken: t.refresh_token }));
  }
}

class Refused extends Error {}
const realm = (url: string) => `${url}/auth/realms/qorvex/protocol/openid-connect`;
async function exchange(url: string, body: Record<string, string>): Promise<Tokens> {
  let res: Response;
  try { res = await fetch(`${realm(url)}/token`, { method: 'POST', body: new URLSearchParams({ client_id: CLIENT, ...body }), signal: AbortSignal.timeout(15_000) }); }
  catch { throw new Error(`TEST IQ does not answer at ${url}. Check that it is running.`); }
  if (res.ok) return await res.json() as Tokens;
  if (res.status === 400) throw new Refused('The sign-in service refused the request.');
  throw new Error(`The sign-in service answered ${res.status}.`);
}
