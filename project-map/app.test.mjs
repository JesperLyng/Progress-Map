import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fakeGitHub } from './fake-github.mjs';
import { withIssue } from './github.mjs';

const PORT = 4791, base = `http://localhost:${PORT}`;
const FIRST = { repo: 'you/recipe-box', name: 'Recipe box', area: 'Web and apps', kinds: ['code'], status: 'waiting', next: 2 };
let gh, dir, app;
const start = () => new Promise((resolve) => {
  const env = { ...process.env, PORT, MAP_DATA: dir, GITHUB_API: gh.url }; delete env.GITHUB_TOKEN;
  app = spawn(process.execPath, ['server.mjs'], { env, cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'inherit'] });
  app.stdout.once('data', resolve);
});
const stop = () => new Promise((r) => { app.once('exit', r); app.kill(); });
const api = async (method, url, body, headers = { 'Content-Type': 'application/json' }) => {
  const r = await fetch(base + '/api/' + url, { method, headers: body && headers, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
before(async () => { gh = await fakeGitHub(); dir = await mkdtemp(path.join(os.tmpdir(), 'map-')); await start(); });
after(async () => { await stop(); gh.close(); await rm(dir, { recursive: true }); });

const idOf = async (name) => (await api('GET', 'map')).projects.find((p) => p.repo === name)?.id;
const repo = 'you/greenhouse-monitor', part = (p, kind) => { const x = p.parts.find((y) => y.kind === kind); return [x.closed, x.open]; };
test('connects, and keeps the token encrypted across a restart', async () => {
  assert.equal((await api('GET', 'map')).connected, false);
  assert.equal((await api('GET', 'repos')).status, 401);
  assert.equal((await api('POST', 'token', { token: 'github_pat_wrong' })).status, 401);
  assert.equal((await api('POST', 'token', { token: 'github_pat_fake' })).login, 'you');
  if (process.platform === 'win32') assert(!(await readFile(path.join(dir, 'token'), 'utf8')).includes('fake'));
  await stop(); await start();
  assert.equal((await api('GET', 'map')).connected, true);
});
const FILE = 'you/ProgressMapData/map.json', saved = () => JSON.parse(gh.files[FILE]), entry = (id) => saved().projects.find((p) => p.id === id);
const byHand = (fn) => { const d = saved(); fn(d); gh.files[FILE] = JSON.stringify(d); };
test('the project list is kept on GitHub, not on this computer', async () => {
  await api('POST', 'projects', FIRST);
  await api('PATCH', 'projects', { id: await idOf(FIRST.repo), status: FIRST.status, next: FIRST.next });
  const { projects } = await api('GET', 'map');
  const { repo, name, area, kinds, status, next } = projects[0];
  assert.deepEqual({ repo, name, area, kinds, status, next }, FIRST);
  assert.equal(gh.files[FILE], `{
  "version": 1,
  "settings": {
    "descriptions": "repo"
  },
  "groups": [
    {
      "name": "Web and apps"
    }
  ],
  "projects": [
    {
      "id": 1,
      "name": "Recipe box",
      "group": "Web and apps",
      "status": "waiting",
      "repo": "you/recipe-box",
      "parts": ["code"],
      "nextIssue": 2
    }
  ]
}
`);
  assert.deepEqual(gh.log.filter(([m]) => m === 'PUT').map(([, , b]) => b.message), ['Add Recipe box', 'Set Recipe box to waiting']);
  assert.equal(gh.repos['you/ProgressMapData'].length, 0);
  assert.deepEqual(await readdir(dir), ['token']);
});
test('edits made on GitHub show up, and unknown parts of the file are kept', async () => {
  byHand((d) => { Object.assign(d.projects[0], { group: 'Kitchen', status: 'resting', mine: 'My own notes' }); d.extra = [1]; });
  const p = (await api('GET', 'map')).projects[0];
  assert.deepEqual([p.area, p.status, p.next], ['Kitchen', 'resting', 2]);
  await api('PATCH', 'projects', { id: p.id, status: 'moving', next: 1 });
  assert.deepEqual([entry(p.id).mine, entry(p.id).nextIssue, entry(p.id).status, saved().extra, saved().groups], ['My own notes', 1, 'moving', [1], [{ name: 'Kitchen' }]]);
});
test('a change made elsewhere is never overwritten', async () => {
  const { id } = (await api('GET', 'map')).projects[0];
  byHand((d) => { d.projects[0].name = 'Changed elsewhere'; });
  assert.deepEqual((({ name, status }) => [name, status])((await api('PATCH', 'projects', { id, status: 'waiting' })).fields), ['Changed elsewhere', 'waiting']);
  assert.deepEqual([entry(id).name, entry(id).status], ['Changed elsewhere', 'waiting']);
  byHand((d) => { d.projects[0].name = 'Recipe box'; });
  await api('GET', 'map');
});
test('a broken file or missing permission is explained, and the file is left alone', async () => {
  const good = gh.files[FILE], writes = gh.log.length;
  for (const [text, message] of [['{ "projects": [', /isn't valid JSON/], ['{}', /list of projects/], [JSON.stringify({ ...JSON.parse(good), version: 2 }), /newer Progress Map/]]) {
    gh.files[FILE] = text;
    assert.match((await api('GET', 'map')).problem, message);
    assert.equal(gh.files[FILE], text);
  }
  gh.files[FILE] = good; gh.hidden.noContents = true;
  assert.match((await api('GET', 'map')).problem, /Contents permission/);
  gh.hidden.noContents = false;
  assert.equal(gh.log.length, writes);
  assert.equal((await api('GET', 'map')).projects.length, 1);
});
test('a missing or public data repo is explained, not written to', async () => {
  const kept = gh.repos['you/ProgressMapData'], before = gh.log.length;
  gh.hidden.public = true;
  assert.match((await api('GET', 'map')).problem, /is public/);
  gh.hidden.public = false; delete gh.repos['you/ProgressMapData'];
  assert.match((await api('GET', 'map')).problem, /can't find you\/ProgressMapData/);
  gh.repos['you/ProgressMapData'] = kept;
  assert.equal(gh.log.length, before);
});
test('removing a project takes it out of the file', async () => {
  await api('DELETE', 'projects', { id: await idOf(FIRST.repo) });
  assert.deepEqual([saved().projects, saved().groups], [[], []]);
  assert.equal((await api('GET', 'map')).projects.length, 0);
});
test('a rejected new token leaves the old one working', async () => {
  assert.equal((await api('POST', 'token', { token: 'github_pat_wrong' })).status, 401);
  assert.equal((await api('GET', 'map')).login, 'you');
  await stop(); await start();
  assert.equal((await api('GET', 'map')).connected, true);
});
test('adds a project and counts issues by label', async () => {
  const { project } = await api('POST', 'projects', { repo: 'https://github.com/' + repo, name: 'Greenhouse', area: 'Gadgets', kinds: ['build', 'code', 'electronics'] });
  assert.deepEqual(['code', 'electronics', 'build'].map((k) => part(project, k)), [[1, 1], [1, 1], [0, 1]]);
  assert.equal((await api('POST', 'projects', { repo, kinds: ['code'] })).status, 400);
  assert.equal((await api('POST', 'projects', { repo: 'you/nope', kinds: ['code'] })).status, 400);
  assert.equal((await api('GET', 'repos')).repos.length, 2);
});
test('creates issues with the right labels', async () => {
  const a = await api('POST', 'issues', { id: await idOf(repo), title: 'Seal against damp', kind: 'build' });
  assert.deepEqual(part(a.project, 'build'), [0, 2]);
  assert.deepEqual(gh.log.at(-1), ['POST', `/repos/${repo}/issues`, { title: 'Seal against damp', labels: ['build'] }]);
  await api('POST', 'issues', { id: await idOf(repo), title: 'Chart it', kind: 'code' });
  assert.deepEqual(gh.log.at(-1)[2].labels, []);
  assert.equal((await api('POST', 'issues', { id: await idOf(repo), title: ' ', kind: 'code' })).status, 400);
});
test('closes and reopens, and a refresh agrees', async () => {
  const closed = await api('PATCH', 'issues', { id: await idOf(repo), number: 3, done: true });
  assert.deepEqual(part(closed.project, 'electronics'), [2, 0]);
  assert.deepEqual(part((await api('GET', 'map')).projects[0], 'electronics'), [2, 0]);
  assert.deepEqual(part((await api('PATCH', 'issues', { id: await idOf(repo), number: 3, done: false })).project, 'electronics'), [1, 1]);
});
test('a new part joins the project, status is kept', async () => {
  await api('POST', 'projects', { repo: 'you/garden-shed', area: 'House', kinds: ['build'] });
  const { project } = await api('POST', 'issues', { id: await idOf('you/garden-shed'), title: 'Add a light', kind: 'electronics' });
  assert.deepEqual(project.kinds, ['build', 'electronics']);
  await api('PATCH', 'projects', { id: await idOf(repo), status: 'waiting', next: 5 });
  const p = (await api('GET', 'map')).projects[0];
  assert.deepEqual([p.status, p.next], ['waiting', 5]);
});
test('groups can be renamed, merged and split', async () => {
  const areas = async () => (await api('GET', 'map')).projects.map((p) => p.area);
  assert.equal((await api('PATCH', 'groups', { group: 'Gadgets', name: ' Sensors ' })).name, 'Sensors');
  assert.deepEqual(await areas(), ['Sensors', 'House']);
  assert.equal((await api('PATCH', 'groups', { group: 'House', name: ' ' })).status, 400);
  assert.equal((await api('PATCH', 'groups', { group: 'Nope', name: 'x' })).status, 400);
  assert.equal((await api('PATCH', 'groups', { group: 'Sensors', name: 'house' })).name, 'House');
  assert.deepEqual(await areas(), ['House', 'House']);
  await api('PATCH', 'projects', { id: await idOf(repo), area: 'Garden' });
  assert.deepEqual(await areas(), ['Garden', 'House']);
});
test('a category can be removed and added back without touching its issues', async () => {
  const id = await idOf(repo), issues = () => JSON.stringify(gh.repos[repo]), before = issues(), counts = (p) => p.parts.map((x) => [x.kind, x.closed, x.open]);
  const was = (await api('GET', 'map')).projects.find((p) => p.id === id), sum = (p, key) => p.parts.reduce((n, x) => n + x[key], 0);
  assert.deepEqual(was.kinds, ['code', 'electronics', 'build']);
  const less = await api('PATCH', 'projects', { id, kinds: ['build', 'code'] });
  assert.deepEqual([less.project.kinds, entry(id).parts], [['code', 'build'], ['code', 'build']]); // the order is kept
  assert.deepEqual([sum(less.project, 'open'), sum(less.project, 'closed')], [sum(was, 'open'), sum(was, 'closed')]);
  const noMain = (await api('PATCH', 'projects', { id, kinds: ['electronics'] })).project;
  assert.deepEqual(counts(noMain), [['electronics', sum(was, 'closed'), sum(was, 'open')]]);
  assert(noMain.issues.every((i) => i.kind === 'electronics'));
  for (const kinds of [[], ['nope'], 'code', null]) assert.equal((await api('PATCH', 'projects', { id, kinds })).status, 400);
  await api('PATCH', 'projects', { id, kinds: ['build', 'electronics'] });
  assert.deepEqual(entry(id).parts, ['electronics', 'build']);
  assert.equal(issues(), before);
  byHand((d) => { d.projects.find((p) => p.id === id).parts = ['code', 'electronics', 'build']; });
  assert.deepEqual(counts((await api('GET', 'map')).projects.find((p) => p.id === id)), counts(was));
});
test('other websites cannot use it', async () => {
  const before = gh.log.length, body = { id: await idOf(repo), title: 'x', kind: 'code' };
  assert.equal((await api('POST', 'issues', body, { 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status, 403);
  assert.equal((await api('POST', 'issues', body, { 'Content-Type': 'text/plain' })).status, 403);
  const status = await new Promise((r) => http.get({ host: '127.0.0.1', port: PORT, path: '/api/map', headers: { Host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
  assert.equal(gh.log.length, before);
});
test('a save that worked is not reported as failed when the read after it fails', async () => {
  const id = await idOf(repo);
  gh.hidden.failReads = true;
  const r = await api('PATCH', 'issues', { id, number: 2, done: true });
  gh.hidden.failReads = false;
  assert.deepEqual([r.status, r.project, r.issue.done], [200, null, true]);
});
test('a project can be added right after a restart, from a page that was already open', async () => {
  await stop(); await start();
  assert.equal((await api('POST', 'projects', { repo: 'you/recipe-box', area: 'House', kinds: ['code'] })).status, 200);
});
test('a project can start without a repo and get one later', async () => {
  gh.repos['you/new-idea'] = [{ ...gh.repos['you/garden-shed'][0], number: 1, state: 'open' }];
  assert.equal((await api('POST', 'projects', { area: 'House', kinds: ['build'] })).status, 400);
  const { project } = await api('POST', 'projects', { name: 'Tree house', area: 'House', kinds: ['build'] });
  assert.deepEqual([project.repo, project.error, project.issues], [null, null, []]);
  assert.equal(entry(project.id).repo, null);
  await api('POST', 'projects', { name: 'Tree house', area: 'House', kinds: ['build'] }); // a second one without a repo is fine
  const { id } = project;
  assert.equal((await api('PATCH', 'projects', { id, status: 'resting' })).fields.status, 'resting');
  assert.equal((await api('POST', 'issues', { id, title: 'x', kind: 'build' })).status, 400);
  assert.equal((await api('POST', 'projects/repo', { id, repo: 'you/nope' })).status, 400);
  assert.equal((await api('POST', 'projects/repo', { id, repo })).status, 400);
  const attached = (await api('POST', 'projects/repo', { id, repo: 'you/new-idea' })).project;
  assert.deepEqual([attached.id, attached.repo, attached.status, part(attached, 'build')], [id, 'you/new-idea', 'resting', [0, 1]]);
  const all = (await api('GET', 'map')).projects;
  assert.deepEqual(all.filter((p) => p.name === 'Tree house').map((p) => p.repo), ['you/new-idea', null]);
  assert.equal((await api('POST', 'issues', { id, title: 'Buy rope', kind: 'build' })).status, 200);
});
test('a project can be renamed without touching its repo', async () => {
  const id = await idOf(repo);
  assert.equal((await api('PATCH', 'projects', { id, name: '  Glass house ' })).fields.name, 'Glass house');
  assert.equal((await api('PATCH', 'projects', { id, name: ' ' })).status, 400);
  const p = (await api('GET', 'map')).projects.find((x) => x.id === id);
  assert.deepEqual([p.name, p.repo, entry(id).name], ['Glass house', repo, 'Glass house']);
});
test('a description lives in the repo, or with the project until there is one', async () => {
  gh.repos['you/plain'] = []; gh.repos['you/own'] = []; gh.about['you/own'] = 'Has its own';
  const get = async (id) => (await api('GET', 'map')).projects.find((p) => p.id === id);
  const make = async (fields) => (await api('POST', 'projects', { area: 'House', kinds: ['build'], ...fields })).project;

  const a = await make({ name: 'A', description: ' Two\nlines ' });
  assert.deepEqual([a.description, (await get(a.id)).description], ['Two lines', 'Two lines']);
  assert.equal(entry(a.id).description, 'Two lines');
  await api('POST', 'projects/repo', { id: a.id, repo: 'you/plain' });
  assert.deepEqual([gh.about['you/plain'], (await get(a.id)).description], ['Two lines', 'Two lines']);
  assert.equal('description' in entry(a.id), false);
  assert.equal((await api('PATCH', 'projects', { id: a.id, description: '' })).fields.description, '');
  assert.deepEqual([gh.about['you/plain'], (await get(a.id)).description], ['', '']);

  const b = await make({ name: 'B', description: 'Mine' });
  assert.equal((await api('POST', 'projects/repo', { id: b.id, repo: 'you/own' })).project.description, 'Has its own');
  assert.equal(gh.about['you/own'], 'Has its own');

  gh.hidden.noAdmin = true;
  assert.match((await api('PATCH', 'projects', { id: a.id, description: 'x' })).error, /Administration/);
  gh.repos['you/late'] = [];
  const c = await make({ name: 'C', description: 'Kept' });
  const late = await api('POST', 'projects/repo', { id: c.id, repo: 'you/late' });
  assert.match(late.warning, /Administration/);
  assert.deepEqual([late.project.repo, (await get(c.id)).description], ['you/late', 'Kept']);
  gh.hidden.noAdmin = false;
});
test('descriptions can be kept in the map instead, from then on', async () => {
  const map = async () => api('GET', 'map'), get = async (id) => (await map()).projects.find((p) => p.id === id);
  gh.repos['you/mapped'] = []; gh.about['you/mapped'] = 'On the repo';
  const { id } = (await api('POST', 'projects', { repo: 'you/mapped', area: 'House', kinds: ['build'] })).project;
  gh.hidden.noAdmin = true;
  const no = await api('PATCH', 'projects', { id, description: 'In the map' });
  assert.deepEqual([no.status, no.code, (await map()).settings.descriptions], [403, 'descriptions-refused', 'repo']);
  assert.equal((await api('PATCH', 'projects', { id, description: 'In the map', keepInMap: true })).status, 200);
  await stop(); await start(); // the choice is remembered
  assert.deepEqual([(await map()).settings.descriptions, (await get(id)).description, gh.about['you/mapped']], ['map', 'In the map', 'On the repo']);
  await api('PATCH', 'projects', { id, description: '' });
  assert.equal((await get(id)).description, ''); // cleared, so the repo's doesn't come back
  gh.repos['you/mapped2'] = [];
  assert.equal((await api('POST', 'projects', { repo: 'you/mapped2', area: 'House', kinds: ['build'], description: 'New' })).project.description, 'New');
  gh.hidden.noAdmin = false;
  await api('PATCH', 'settings', { descriptions: 'repo' });
  await api('PATCH', 'projects', { id, description: 'Back on the repo' });
  assert.deepEqual([gh.about['you/mapped'], (await get(id)).description], ['Back on the repo', 'Back on the repo']);
});
test('groups and projects stay where they are dragged', async () => {
  const settings = async () => (await api('GET', 'map')).settings, none = { groups: {}, projects: {} };
  const { projects } = await api('GET', 'map'), area = projects[0].area, inHouse = projects.filter((p) => p.area === 'House'), [a, b] = inHouse, last = () => gh.log.at(-1)[2].message;
  assert.notEqual(area, 'House');
  assert.equal((await api('PATCH', 'positions', { group: area, at: [200, -120], pins: { groups: { [area]: [1, 1], House: [-160, 0], Gone: [1, 1] }, projects: {} } })).status, 200);
  assert.equal(last(), 'Move the group ' + area);
  assert.match(gh.files[FILE], /"position": \[200, -120\]/);
  const at = Object.fromEntries(inHouse.map((p, i) => [p.id, [-223, i * 92]]));
  await api('PATCH', 'positions', { project: a.id, at: [40, 80], pins: { groups: { House: [9, 9] }, projects: { ...at, 999: [1, 1] } } }); // pins never replace a place
  assert.equal(last(), 'Move ' + a.name);
  await stop(); await start();
  assert.deepEqual((({ positions, offsets }) => [positions, offsets])(await settings()), [{ [area]: [200, -120], House: [-160, 0] }, { ...at, [a.id]: [40, 80] }]);

  await api('PATCH', 'settings', { descriptions: 'map' }); // other settings leave them alone
  await api('PATCH', 'groups', { group: 'House', name: 'Moved group' });
  assert.deepEqual([(await settings()).positions['Moved group'], (await settings()).offsets[a.id]], [[-160, 0], [40, 80]]);
  // Into another group: a place of its own if one is given, otherwise none.
  await api('PATCH', 'projects', { id: a.id, area, at: [-320, 200], pins: none });
  assert.deepEqual([entry(a.id).group, entry(a.id).position], [area, [-320, 200]]);
  await api('PATCH', 'projects', { id: b.id, area });
  assert.deepEqual([entry(b.id).group, 'position' in entry(b.id)], [area, false]);
  await api('PATCH', 'projects', { id: b.id, status: 'resting' });
  assert.deepEqual(entry(a.id).position, [-320, 200]);
  await api('PATCH', 'groups', { group: area, name: 'Moved group' }); // joining another group gives up the places
  assert.equal('position' in entry(a.id), false);

  const ok = { group: 'Moved group', at: [0, 0], pins: none }, writes = gh.log.length;
  for (const bad of [{ at: [1] }, { at: [1.5, 2] }, { at: [1, 99999] }, { group: 'A\nB' }, { group: 'Nope' }, { group: undefined, project: 999 }, { pins: null }, { pins: { groups: { A: 'x' }, projects: {} } }, { pins: { groups: {}, projects: { x: [1, 1] } } }])
    assert.equal((await api('PATCH', 'positions', { ...ok, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal(gh.log.length, writes);
  await api('DELETE', 'positions', {});
  assert.doesNotMatch(gh.files[FILE], /position/);
  assert.equal(saved().settings.descriptions, 'map');
});
test('a slow GitHub read still shows the change', () => {
  const live = { parts: [{ kind: 'code', open: 1, closed: 0 }], issues: [{ number: 1, title: 'a', kind: 'code', done: false }] };
  assert.deepEqual(withIssue(live, { number: 1, title: 'a' }, 'code', true).parts[0], { kind: 'code', open: 0, closed: 1 });
  assert.deepEqual(withIssue(live, { number: 2, title: 'b' }, 'code', false).parts[0], { kind: 'code', open: 2, closed: 0 });
});
