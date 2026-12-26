// Signing in with GitHub, on this computer and on a server. Runs against the fake GitHub.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fakeGitHub } from './fake-github.mjs';

const EMPTY = Object.fromEntries(['PUBLIC_URL', 'ALLOWED_USERS', 'HOST', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_APP_SLUG', 'GITHUB_TOKEN'].map((k) => [k, '']));
let gh;
const made = [];
before(async () => { gh = await fakeGitHub(); });
after(async () => { for (const a of made) { await a.stop(); await rm(a.dir, { recursive: true }); } gh.close(); });

async function app(port, extra = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'signin-')), url = extra.PUBLIC_URL || `http://localhost:${port}`, host = new URL(url).host;
  const env = { ...process.env, ...EMPTY, PORT: port, MAP_DATA: dir, GITHUB_API: gh.url, GITHUB_WEB: gh.url, GITHUB_CLIENT_ID: gh.APP.id, GITHUB_CLIENT_SECRET: gh.APP.secret, GITHUB_APP_SLUG: 'fake-map', ...extra };
  let child;
  const me = { dir, url, env, async start() { child = spawn(process.execPath, ['server.mjs'], { env, cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'] }); await new Promise((r) => child.stdout.once('data', r)); }, stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }) };
  // A browser: keeps cookies, and doesn't follow redirects by itself.
  me.browser = () => {
    const jar = {};
    const go = (method, to, body, headers = {}) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: to, headers: { Host: host, ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(JSON.stringify(body)) }), Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers } }, async (res) => {
        let raw = ''; for await (const c of res) raw += c;
        for (const c of res.headers['set-cookie'] || []) { const [, k, v] = c.match(/^([^=]+)=([^;]*)/); if (v) jar[k] = v; else delete jar[k]; }
        let data = {}; try { data = JSON.parse(raw); } catch { /* a page */ }
        resolve({ status: res.statusCode, to: res.headers.location, cookies: res.headers['set-cookie'] || [], ...data });
      });
      req.on('error', reject); req.end(body && JSON.stringify(body));
    });
    const back = async () => { // from "Sign in" to the address GitHub sends the browser back to
      const { to } = await go('GET', '/auth/github');
      const there = new URL((await fetch(to, { redirect: 'manual' })).headers.get('location'));
      return { asked: new URL(to), there, path: there.pathname + there.search };
    };
    return { jar, go, back, api: (method, what, body, headers) => go(method, '/api/' + what, body, headers), signIn: async () => go('GET', (await back()).path) };
  };
  await me.start(); made.push(me);
  return me;
}
const SERVER = { PUBLIC_URL: 'https://map.example', ALLOWED_USERS: 'You, friend', HOST: '127.0.0.1' };
let local, server;
before(async () => { local = await app(4793); server = await app(4794, SERVER); });

test('on a server, nobody sees anything without signing in', async () => {
  const b = server.browser();
  const map = await b.api('GET', 'map');
  assert.deepEqual([map.connected, map.signIn, map.hosted, map.projects, 'login' in map], [false, true, true, [], false]);
  for (const [m, what] of [['GET', 'repos'], ['GET', 'homes'], ['PUT', 'home'], ['POST', 'projects'], ['PATCH', 'projects'], ['DELETE', 'projects'], ['PATCH', 'issues'], ['POST', 'issues'], ['DELETE', 'token'], ['DELETE', 'positions'], ['PATCH', 'settings']]) assert.equal((await b.api(m, what, m === 'GET' ? null : {})).status, 401, m + what);
  b.jar['__Host-progress-map'] = 'made-up';
  assert.equal((await b.api('GET', 'map')).connected, false);
});
test('signing in, choosing a repo, and coming back after a restart', async () => {
  const b = server.browser(), { asked, path: back } = await b.back();
  assert.deepEqual([asked.searchParams.get('redirect_uri'), asked.searchParams.get('code_challenge_method')], ['https://map.example/auth/callback', 'S256']);
  const done = await b.go('GET', back), cookie = done.cookies.find((c) => c.startsWith('__Host-progress-map='));
  assert.equal(done.to, '/');
  for (const rule of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert(cookie.includes(rule), rule);
  let map = await b.api('GET', 'map');
  assert.deepEqual([map.connected, map.login, map.kind, map.home], [true, 'you', 'github', null]);
  assert.equal((await b.api('POST', 'projects', { name: 'x', area: 'y', kinds: ['code'] })).status, 400); // no place for the map yet
  const { repos } = await b.api('GET', 'homes');
  assert(repos.includes('you/ProgressMapData') && !repos.includes('you/recipe-box')); // only private ones
  assert.equal((await b.api('PUT', 'home', { repo: 'you/ProgressMapData' })).status, 200);
  assert.equal((await b.api('POST', 'projects', { repo: 'you/recipe-box', area: 'Web', kinds: ['code'] })).status, 200);
  await server.stop(); await server.start();
  map = await b.api('GET', 'map');
  assert.deepEqual([map.home, map.projects.map((p) => p.name)], ['you/ProgressMapData', ['recipe-box']]);
  const stored = await readFile(path.join(server.dir, 'sessions'), 'utf8');
  for (const secret of ['ghu_', 'ghr_', b.jar['__Host-progress-map']]) assert(!stored.includes(secret) && !Buffer.from(stored, 'base64').includes(secret));
});
test('people only get their own map', async () => {
  const you = server.browser(), friend = server.browser();
  await you.signIn();
  gh.hidden.person = 'friend'; await friend.signIn(); gh.hidden.person = 'you';
  assert.deepEqual([(await friend.api('GET', 'map')).login, (await friend.api('GET', 'map')).home], ['friend', null]);
  assert.equal((await friend.api('PUT', 'home', { repo: 'you/ProgressMapData' })).status, 409);
  await friend.api('PUT', 'home', { repo: 'friend/their-map' });
  await Promise.all([friend.api('POST', 'projects', { name: 'Theirs', area: 'A', kinds: ['code'] }), you.api('PATCH', 'settings', { snap: false })]);
  const [mine, theirs] = await Promise.all([you.api('GET', 'map'), friend.api('GET', 'map')]);
  assert.deepEqual([mine.projects.map((p) => p.name), mine.settings.snap], [['recipe-box'], false]);
  assert.deepEqual([theirs.projects.map((p) => p.name), theirs.settings.snap], [['Theirs'], true]);
});
test('people who are not on the list are turned away', async () => {
  const b = server.browser();
  gh.hidden.person = 'stranger';
  const r = await b.signIn(); gh.hidden.person = 'you';
  assert.deepEqual([r.to, (await b.api('GET', 'map')).connected], ['/#signin-not-allowed', false]);
  assert.equal((await b.api('POST', 'token', { token: 'github_pat_stranger' })).status, 403);
  assert.equal((await b.api('GET', 'map')).connected, false);
});
test('a sign-in only works in the browser that started it, and only once', async () => {
  const victim = server.browser(), attacker = server.browser(), started = await attacker.back();
  assert.equal((await victim.go('GET', started.path)).to, '/#signin-expired');
  await victim.back();
  assert.equal((await victim.go('GET', started.path)).to, '/#signin-expired');
  assert.equal((await victim.go('GET', '/auth/callback?code=x&state=')).to, '/#signin-expired');
  assert.equal((await victim.api('GET', 'map')).connected, false);
  assert.equal((await attacker.go('GET', started.path)).to, '/');
  assert.equal((await attacker.go('GET', started.path)).to, '/#signin-expired');
  gh.hidden.denies = true;
  assert.equal((await server.browser().signIn()).to, '/#signin-denied');
  gh.hidden.denies = false;
});
test('on a server a token is for one browser, and other sites and addresses are refused', async () => {
  const b = server.browser();
  assert.equal((await b.api('POST', 'token', { token: 'github_pat_wrong' })).status, 401);
  assert.equal((await b.api('POST', 'token', { token: 'github_pat_fake' })).login, 'you');
  const map = await b.api('GET', 'map');
  assert.deepEqual([map.kind, map.session, map.savedToken, map.home], ['token', true, false, 'you/ProgressMapData']);
  assert.equal((await server.browser().api('GET', 'map')).connected, false);
  assert.equal((await b.api('PATCH', 'settings', { snap: true }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await b.api('PATCH', 'settings', { snap: true }, { Origin: 'http://map.example' })).status, 403);
  assert.equal((await b.api('PATCH', 'settings', { snap: true }, { Origin: 'https://map.example' })).status, 200);
  assert.equal((await b.api('GET', 'map', null, { Host: 'localhost:4794' })).status, 403);
});
test('access is renewed once when requests arrive together, and signing out ends it', async () => {
  gh.hidden.lasts = 60; // already due for renewal
  const b = server.browser(); await b.signIn();
  gh.hidden.lasts = 28800;
  const renewals = () => gh.log.filter(([m, how]) => m === 'SIGN IN' && how === 'refresh_token').length, was = renewals();
  const all = await Promise.all([1, 2, 3, 4].map(() => b.api('GET', 'map')));
  assert.deepEqual([all.map((r) => r.connected), renewals() - was], [[true, true, true, true], 1]);
  const old = { ...b.jar }, live = () => Object.keys(gh.tokens).filter((t) => t.startsWith('ghu_')).length, before = live();
  await b.api('DELETE', 'token', {});
  assert.deepEqual([(await b.api('GET', 'map')).connected, b.jar], [false, {}]);
  Object.assign(b.jar, old);
  assert.equal((await b.api('GET', 'map')).connected, false); // a copied cookie is no use afterwards
  assert.equal(live(), before - 1);
});
test('access withdrawn on GitHub asks to sign in again', async () => {
  const b = server.browser(); await b.signIn();
  for (const t of Object.keys(gh.tokens)) if (t.startsWith('ghu_')) delete gh.tokens[t];
  const map = await b.api('GET', 'map');
  assert.deepEqual([map.connected, map.projects, /no longer accepts/.test(map.message)], [false, [], true]);
});
test('on this computer the saved token is the backup', async () => {
  const b = local.browser();
  await b.api('POST', 'token', { token: 'github_pat_friend' });
  assert.equal((await b.api('GET', 'map')).login, 'friend');
  assert.equal((await b.signIn()).to, '/');
  let map = await b.api('GET', 'map');
  assert.deepEqual([map.login, map.kind, map.savedToken], ['you', 'github', true]);
  for (const t of Object.keys(gh.tokens)) if (t.startsWith('ghu_')) delete gh.tokens[t];
  map = await b.api('GET', 'map'); // the sign-in stopped working
  assert.deepEqual([map.connected, map.login, map.kind], [true, 'friend', 'token']);
  await b.signIn();
  await b.api('DELETE', 'token', { saved: true });
  assert.deepEqual([(await b.api('GET', 'map')).login, (await b.api('GET', 'map')).savedToken], ['you', false]);
  await b.api('DELETE', 'token', {});
  assert.equal((await b.api('GET', 'map')).connected, false);
});
test('the map can move to another repo, with or without a copy', async () => {
  const b = local.browser(); await b.signIn();
  const file = (repo) => gh.files[`${repo}/map.json`], names = async () => (await b.api('GET', 'map')).projects.map((p) => p.name);
  await b.api('PUT', 'home', { repo: 'you/ProgressMapData' });
  const was = file('you/ProgressMapData');
  assert.equal((await b.api('PUT', 'home', { repo: 'you/other-notes', copy: true })).status, 200);
  assert.deepEqual([file('you/other-notes'), file('you/ProgressMapData'), await names()], [was, was, ['recipe-box']]);
  await b.api('POST', 'projects', { name: 'New here', area: 'A', kinds: ['code'] });
  await b.api('PUT', 'home', { repo: 'you/ProgressMapData', copy: true }); // it has a map already, so that one is kept
  assert.deepEqual([file('you/ProgressMapData'), await names()], [was, ['recipe-box']]);
  await b.api('PUT', 'home', { repo: 'you/garden-shed' });
  assert.deepEqual([file('you/garden-shed'), await names()], [undefined, []]);
  gh.files['you/greenhouse-monitor/map.json'] = '{"level": 1}'; // some other program's file
  for (const repo of ['you/greenhouse-monitor', 'you/nope', 'friend/their-map']) assert.equal((await b.api('PUT', 'home', { repo, copy: true })).status, 409, repo);
  for (const repo of ['', 'x', '../y/z', null]) assert.equal((await b.api('PUT', 'home', { repo })).status, 400);
  assert.deepEqual([gh.files['you/greenhouse-monitor/map.json'], (await b.api('GET', 'map')).home], ['{"level": 1}', 'you/garden-shed']);
  assert(!(await b.api('GET', 'repos')).repos.includes('you/garden-shed')); // the map's own repo isn't a project
});
test('it does not start with unsafe or half-finished settings', () => {
  for (const bad of [{ PUBLIC_URL: 'http://map.example' }, { PUBLIC_URL: 'https://map.example/map' }, { ALLOWED_USERS: '' }, { GITHUB_CLIENT_SECRET: '' }, { GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', GITHUB_APP_SLUG: '' }]) {
    const r = spawnSync(process.execPath, ['server.mjs'], { env: { ...server.env, PORT: 4795, ...bad }, cwd: import.meta.dirname, timeout: 8000 });
    assert.equal(r.status, 1, JSON.stringify(bad));
  }
});
