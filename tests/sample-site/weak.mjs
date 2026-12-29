// A small shop with security mistakes on purpose, for the tests of the security scans. Never put it on a real network.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, normalize } from 'node:path';

// Its source code: an old library, a careless Dockerfile, and a key that was deleted but is still in the history.
const WORK = '/tmp/weak', BARE = '/tmp/weak.git', TOKEN = 'weak-git-token-1';
const git = (...args) => execFileSync('git', ['-C', WORK, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.test', ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: '/tmp' } }).toString().trim();
const lock = (version) => writeFileSync(join(WORK, 'package-lock.json'), JSON.stringify({ name: 'weak', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'weak', version: '1.0.0', dependencies: { lodash: version } }, 'node_modules/lodash': { version, license: 'MIT' } } }, null, 1));
const publish = () => { rmSync(BARE, { recursive: true, force: true }); execFileSync('git', ['clone', '-q', '--bare', WORK, BARE], { env: { PATH: process.env.PATH, HOME: '/tmp' } }); execFileSync('git', ['-C', BARE, 'update-server-info'], { env: { PATH: process.env.PATH, HOME: '/tmp' } }); };
function plant() {
  rmSync(WORK, { recursive: true, force: true }); mkdirSync(WORK); git('init', '-q', '-b', 'main');
  lock('4.17.4');
  writeFileSync(join(WORK, 'Dockerfile'), 'FROM node:latest\nUSER root\nCOPY . .\n');
  // Put together here, so that this file itself holds no key.
  writeFileSync(join(WORK, 'config.py'), `aws_key = "${['AK', 'IA', 'QYLPMN5HFIQR7XYA'].join('')}"\n`);
  // A repository must not be able to hide something from its own scan.
  writeFileSync(join(WORK, '.trivyignore'), 'CVE-2019-10744\n'); writeFileSync(join(WORK, '.gitleaks.toml'), 'title = "nothing"\n');
  git('add', '-A'); git('commit', '-qm', 'First version');
  rmSync(join(WORK, 'config.py')); git('add', '-A'); git('commit', '-qm', 'Remove the key'); publish();
}
plant();

let fixed = false;
const asked = []; // what a scan really sent
const page = (body) => `<!doctype html><title>Weak shop</title><h1>Weak shop</h1><nav><a href="/">Home</a> <a href="/search?q=tea">Search</a> <a href="/account">Account</a> <a href="/logout">Log out</a></nav>${body}`;
const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

createServer((req, res) => {
  const url = new URL(req.url, 'http://weak');
  if (url.pathname.startsWith('/_test/')) { // for the tests themselves
    if (url.pathname === '/_test/fix') fixed = url.searchParams.get('on') === '1';
    if (url.pathname === '/_test/clear') asked.length = 0;
    if (url.pathname === '/_test/update') { lock('4.18.1'); git('add', '-A'); git('commit', '-qm', 'Update lodash'); publish(); }
    if (url.pathname === '/_test/plant') plant();
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ fixed, asked }));
  }
  if (url.pathname.startsWith('/gh/')) { // like GitHub: its interface, and the repository itself
    const basic = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
    if (req.headers.authorization !== `Bearer ${TOKEN}` && basic !== `x-access-token:${TOKEN}`) { res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end(); return; }
    const file = url.pathname.startsWith('/gh/team/weak.git/') ? join(BARE, normalize(url.pathname.slice('/gh/team/weak.git'.length))) : '';
    if (file && existsSync(file) && statSync(file).isFile()) { res.end(readFileSync(file)); return; }
    const answer = { '/gh/repos/team/weak': { default_branch: 'main' }, '/gh/repos/team/weak/pulls': [], '/gh/repos/team/weak/commits': file ? null : git('log', '--format=%H%x09%s%x09%cI').split('\n').map((l) => l.split('\t')).map(([sha, message, date]) => ({ sha, html_url: '', commit: { message, author: { name: 'Dev', date }, committer: { date } } })) }[url.pathname];
    res.writeHead(answer ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(answer ?? {}));
    return;
  }
  let body = '';
  req.on('data', (d) => { if (body.length < 10_000) body += d; }).on('end', () => {
    if (asked.length < 20_000) asked.push({ method: req.method, path: url.pathname, query: url.search, key: req.headers['x-api-key'] ?? null });
    const send = (status, content, type = 'text/html; charset=utf-8') => {
      const headers = { 'content-type': type };
      if (fixed) Object.assign(headers, { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'", 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
      res.writeHead(status, headers).end(content);
    };
    if (url.pathname === '/') return send(200, page('<p>Tea and coffee.</p>'));
    if (url.pathname === '/search') { const q = url.searchParams.get('q') ?? ''; return send(200, page(`<form><input name="q" aria-label="Search"></form><p>Nothing found for ${fixed ? escape(q) : q}</p>`)); }
    if (url.pathname === '/account') { res.setHeader('set-cookie', fixed ? 'session=abc123; HttpOnly; SameSite=Lax; Path=/' : 'session=abc123; Path=/'); return send(200, page('<p>Hello</p>')); }
    if (url.pathname === '/logout') return send(200, page('<p>Bye</p>'));
    if (url.pathname === '/openapi.json') return send(200, JSON.stringify({ openapi: '3.0.3', info: { title: 'Weak shop', version: '1' }, servers: [{ url: `http://${req.headers.host}` }], paths: { '/api/items': { get: { parameters: [{ name: 'name', in: 'query', schema: { type: 'string' }, example: 'tea' }], responses: { 200: { description: 'ok' } } } } } }), 'application/json');
    if (url.pathname === '/api/items') return send(200, `<p>${fixed ? escape(url.searchParams.get('name') ?? '') : url.searchParams.get('name') ?? ''}</p>`);
    send(404, page('<p>Not found</p>'));
  });
}).listen(4100, () => console.log('weak shop on 4100'));
