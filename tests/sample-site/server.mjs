// A small membership application for the acceptance tests. Everything in it is sample data.
// POST /release {"version": 2} switches to a "new release" with a renamed button and an extra page.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { shop } from './shop.mjs';

const PASSWORD = process.env.SAMPLE_PASSWORD ?? 'sample';
const sessions = new Set();
let members = ['Asha', 'Bala'];
let version = 1;
const audit = { posts: 0 };
let flaky = 0;
let look = 'teal';
// A Git host with the interface of GitHub. POST /git/push and /git/pull play the part of a developer.
const git = { commits: [], pulls: [], statuses: [], files: {}, down: false };
const sha = (n) => n.toString(16).padStart(40, '0');
const push = (message, files) => { const id = sha(git.commits.length + 1); git.commits.unshift({ sha: id, message, at: new Date().toISOString() }); git.files[id] = files; return id; };
push('First version', ['README.md']);

const html = (title, body, signedIn) => `<!doctype html><html lang="en"><head><title>${title} - Sample Members</title></head><body>
<nav aria-label="Main"><a href="/">Home</a> <a href="/members">Members</a> ${version > 1 ? '<a href="/events">Events</a>' : ''} <a href="https://elsewhere.example/">Partner</a>
${signedIn ? '<a href="/logout">Sign out</a>' : '<a href="/login">Sign in</a>'}</nav><main><h1>${title}</h1>${body}</main></body></html>`;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://site');
  const session = /sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const signedIn = sessions.has(session);
  const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body); };
  const go = (to, headers = {}) => send(303, '', { location: to, ...headers });
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.method === 'POST' && url.pathname === '/release') { ({ version } = JSON.parse(body)); members = ['Asha', 'Bala']; return send(200, 'ok'); }
  if (url.pathname.startsWith('/git/')) {
    const answer = (status, value) => send(status, JSON.stringify(value), { 'content-type': 'application/json' });
    const part = url.pathname.slice(5);
    const data = body ? JSON.parse(body) : {};
    if (part === 'push') return answer(200, { sha: push(data.message, data.files) });
    if (part === 'pull') { const id = sha(1000 + git.pulls.length); git.pulls.unshift({ number: git.pulls.length + 1, sha: id, ...data }); git.files[`pull-${git.pulls.length}`] = data.files; return answer(200, { sha: id }); }
    if (part === 'statuses') return answer(200, git.statuses);
    if (part === 'down') { git.down = data.down; return answer(200, {}); }
    if (git.down) return answer(500, {});
    if (part === 'repos/team/moved') return send(302, '', { location: 'http://sample-site:4000/git/repos/team/shop' });
    if (req.headers.authorization !== 'Bearer git-token-1') return answer(req.headers.authorization ? 401 : 404, {});
    const file = (f) => ({ filename: f, status: 'modified' });
    if (part === 'repos/team/shop') return answer(200, { default_branch: 'main' });
    if (part === 'repos/team/shop/commits') return url.searchParams.get('sha') === 'main' ? answer(200, git.commits.map((c) => ({ sha: c.sha, html_url: 'javascript:alert(1)', commit: { message: c.message, author: { name: 'Dev', date: c.at }, committer: { date: c.at } } }))) : answer(404, {});
    if (part.startsWith('repos/team/shop/commits/')) return answer(200, { files: git.files[part.split('/').pop()].map(file) });
    if (part === 'repos/team/shop/pulls') return answer(200, git.pulls.map((p) => ({ number: p.number, title: p.title, user: { login: 'dev' }, state: 'open', merged_at: null, head: { ref: p.branch, sha: p.sha }, base: { ref: 'main' }, html_url: 'https://git.example/pull', updated_at: new Date().toISOString() })));
    if (/pulls\/\d+\/files$/.test(part)) return answer(200, git.files[`pull-${part.split('/').at(-2)}`].map(file));
    if (req.method === 'POST' && part.startsWith('repos/team/shop/statuses/')) { git.statuses.push({ sha: part.split('/').pop(), ...data }); return answer(201, {}); }
    return answer(404, {});
  }
  if (req.method === 'POST') audit.posts++;

  // A small JSON API: sign in with Basic, then use the token.
  const json = (status, value, headers = {}) => send(status, JSON.stringify(value), { 'content-type': 'application/json', ...headers });
  if (url.pathname === '/api/token') {
    const wanted = `Basic ${Buffer.from(`sample.user:${PASSWORD}`).toString('base64')}`;
    return req.headers.authorization === wanted ? json(200, { access_token: `token-${PASSWORD}`, user: { name: 'sample.user' } }) : json(401, { error: 'wrong account' });
  }
  if (url.pathname.startsWith('/shop/')) return shop(req, url, body, req.headers.authorization === `Bearer token-${PASSWORD}`, json);
  if (url.pathname === '/api/slow') return; // never answers
  if (url.pathname === '/api/flaky') return ++flaky % 4 ? json(200, { ok: true }) : json(503, { error: 'busy' });
  // A page whose look the tests change, with a part that always differs.
  if (url.pathname === '/look' && req.method === 'POST') { look = body; return send(200, 'ok'); }
  if (url.pathname === '/look') return send(200, html('Look', `<p class="now">${randomUUID()}</p><div style="width:200px;height:120px;background:${look}"></div>`, signedIn));
  if (url.pathname === '/barriers') return send(200, html('Barriers', '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="><button></button><input>', signedIn));
  if (url.pathname === '/api/echo') return json(200, { method: req.method, headers: req.headers, body });
  if (url.pathname.startsWith('/api/members')) {
    if (req.headers.authorization !== `Bearer token-${PASSWORD}`) return json(401, { error: 'sign in first' });
    if (req.method === 'POST') { const name = JSON.parse(body).name; members.push(name); return json(201, { id: members.length, name }); }
    const id = Number(url.pathname.split('/')[3]);
    if (id) return members[id - 1] ? json(200, { id, name: members[id - 1] }) : json(404, { error: 'not found' });
    return json(200, { members: members.map((name, i) => ({ id: i + 1, name })), total: members.length });
  }
  if (url.pathname === '/audit') return send(200, JSON.stringify({ ...audit, members, sessions: sessions.size }), { 'content-type': 'application/json' });
  if (url.pathname === '/') return send(200, html('Welcome', '<p>Sample application for TEST IQ.</p><script>console.log("home page ready")</script>', signedIn));
  if (url.pathname === '/broken') return send(200, html('Broken', '<script>console.error("sample failure"); fetch("/missing-api")</script>', signedIn));
  if (url.pathname === '/login' && req.method === 'GET') {
    return send(200, html('Sign in', `${url.searchParams.has('error') ? '<p role="alert">Wrong user name or password</p>' : ''}
      <form method="post" action="/login" aria-label="Sign in"><label>User name <input name="user" required></label><label>Password <input name="password" type="password" required></label><button>Sign in</button></form>`, signedIn));
  }
  if (url.pathname === '/login') {
    const form = new URLSearchParams(body);
    if (form.get('user') !== 'sample.user' || form.get('password') !== PASSWORD) return go('/login?error=1');
    const id = randomUUID();
    sessions.add(id);
    return go('/members', { 'set-cookie': `sid=${id}; HttpOnly; Path=/` });
  }
  if (url.pathname === '/plain') return send(200, '<!doctype html><title>Plain</title><main><h1>A start page without links</h1></main>');
  if (url.pathname === '/logout') { sessions.delete(session); return go('/'); }
  if (!signedIn && /^\/(members|events)/.test(url.pathname)) return go('/login');
  if (url.pathname === '/members' && req.method === 'POST') { members.push(new URLSearchParams(body).get('name') ?? ''); return go('/members'); }
  if (url.pathname === '/members') {
    return send(200, html('Members', `<table><caption>Members</caption><thead><tr><th>Name</th><th>Action</th></tr></thead><tbody>
      ${members.map((m, i) => `<tr><td><a href="/members/${i + 1}">${m.replace(/[<&]/g, '')}</a></td><td><a href="/members/${i + 1}/delete">Delete</a></td></tr>`).join('')}</tbody></table>
      <form method="post" aria-label="New member"><label>Full name <input name="name" required maxlength="50"></label>
      <label>Level <select name="level"><option>Basic</option><option>Gold</option></select></label>
      <button>${version > 1 ? 'Add new member' : 'Add member'}</button></form>`, signedIn));
  }
  const member = /^\/members\/(\d+)(\/delete)?$/.exec(url.pathname);
  if (member?.[2]) { members.splice(Number(member[1]) - 1, 1); return go('/members'); }
  if (member && members[member[1] - 1]) return send(200, html(members[member[1] - 1], '<p>Member details</p>', signedIn));
  if (url.pathname === '/events') return send(200, html('Events', '<p>No events yet</p>', signedIn));
  return send(404, html('Not found', '<p>This page does not exist.</p>', signedIn));
}).listen(4000);
