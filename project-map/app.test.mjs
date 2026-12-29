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
  const env = { ...process.env, PORT, MAP_DATA: dir, GITHUB_API: gh.url, ...Object.fromEntries(['PUBLIC_URL', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_APP_SLUG', 'GITHUB_TOKEN'].map((k) => [k, ''])) };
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
  assert.equal((await api('GET', 'map')).home, null);
  assert.equal((await api('PUT', 'home', { repo: 'you/ProgressMapData' })).status, 200);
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
  "settings": {},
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
  assert.deepEqual((await readdir(dir)).sort(), ['homes.json', 'token']);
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
  assert.match((await api('GET', 'map')).problem, /can't open you\/ProgressMapData/);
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
  assert.equal((await api('GET', 'repos')).repos.join(), 'you/recipe-box,you/garden-shed,you/other-notes');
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
test('snapping to the grid is on until it is turned off', async () => {
  const snap = async () => (await api('GET', 'map')).settings.snap;
  assert.equal(await snap(), true);
  for (const on of [false, true]) { assert.equal((await api('PATCH', 'settings', { snap: on })).status, 200); assert.equal(await snap(), on); }
  for (const bad of [{}, { snap: 'no' }, { snap: null }]) assert.equal((await api('PATCH', 'settings', bad)).status, 400, JSON.stringify(bad));
});
test('an idea is kept in the map, and becomes a project in the same place', async () => {
  const find = async (id) => (await api('GET', 'map')).projects.find((p) => p.id === id), says = () => gh.log.at(-1)[2].message;
  assert.equal((await api('POST', 'projects', { idea: true, name: ' ' })).status, 400);
  const { project } = await api('POST', 'projects', { idea: true, name: 'Talking lamp', description: 'It could\nwhisper', repo: 'you/garden-shed' }), { id } = project;
  assert.deepEqual([project.idea, project.repo, project.area, says()], [true, null, 'Ideas', 'Add the idea Talking lamp']);
  assert.deepEqual(entry(id), { id, name: 'Talking lamp', group: 'Ideas', idea: true, description: 'It could\nwhisper' });
  for (const bad of [{ status: 'waiting' }, { kinds: ['build'] }, { idea: false }, { idea: false, kinds: [] }]) assert.equal((await api('PATCH', 'projects', { id, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await api('POST', 'projects/repo', { id, repo: 'you/garden-shed' })).status, 400);
  assert.equal((await api('POST', 'issues', { id, title: 'x', kind: 'code' })).status, 400);
  await api('PATCH', 'projects', { id, name: 'Whispering lamp', area: 'House' });
  await api('PATCH', 'positions', { project: id, at: [40, 80], pins: { groups: {}, projects: {} } });
  const { fields } = await api('PATCH', 'projects', { id, idea: false, kinds: ['electronics', 'build'] });
  assert.deepEqual([fields.idea, fields.kinds, says()], [false, ['electronics', 'build'], 'Turn the idea Whispering lamp into a project']);
  assert.deepEqual(entry(id), { id, name: 'Whispering lamp', group: 'House', description: 'It could\nwhisper', position: [40, 80], status: 'moving', repo: null, parts: ['electronics', 'build'] });
  assert.deepEqual((({ idea, description }) => [idea, description])(await find(id)), [false, 'It could\nwhisper']);
  assert.equal((await api('POST', 'projects/repo', { id, repo: 'you/other-notes' })).status, 200);
  const pins = { groups: { Ideas: [-240, 40], House: [9, 9] }, projects: {} }, put = { idea: true, name: 'Put down', area: 'Ideas', at: [-200, 0], pins };
  for (const bad of [{ at: 'x' }, { at: [1] }, { pins: undefined }, { pins: { groups: {}, projects: { '-1': [0, 0] } } }]) assert.equal((await api('POST', 'projects', { ...put, ...bad })).status, 400, JSON.stringify(bad));
  const down = (await api('POST', 'projects', put)).project, places = (await api('GET', 'map')).settings;
  assert.deepEqual([entry(down.id).position, places.positions.Ideas, places.offsets[id]], [[-200, 0], [-240, 40], [40, 80]]);
  await api('DELETE', 'projects', { id: down.id });
  await api('DELETE', 'projects', { id }); assert.equal(says(), 'Remove Whispering lamp');
  for (const [fields, message] of [[{ idea: true }, 'Delete the idea Gone'], [{ area: 'House', kinds: ['build'] }, 'Delete the project Gone']]) {
    await api('DELETE', 'projects', { id: (await api('POST', 'projects', { name: 'Gone', ...fields })).project.id });
    assert.equal(says(), message);
  }
  await api('DELETE', 'positions', {});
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
  assert.equal((await api('POST', 'projects/repo', { id, repo: 'you/progressmapdata' })).status, 400); // the map's own repo
  assert.equal((await api('POST', 'projects/repo', { id, repo: 'you/nope' })).status, 400);
  assert.equal((await api('POST', 'projects/repo', { id, repo })).status, 400);
  const attached = (await api('POST', 'projects/repo', { id, repo: 'you/new-idea' })).project;
  assert.deepEqual([attached.id, attached.repo, attached.status, part(attached, 'build')], [id, 'you/new-idea', 'resting', [0, 1]]);
  const all = (await api('GET', 'map')).projects;
  assert.deepEqual(all.filter((p) => p.name === 'Tree house').map((p) => p.repo), ['you/new-idea', null]);
  assert.equal((await api('POST', 'issues', { id, title: 'Buy rope', kind: 'build' })).status, 200);
});
test('a project without a repo keeps its issues in the repo of the map', async () => {
  const home = 'you/ProgressMapData', here = gh.repos[home], find = async (id) => (await api('GET', 'map')).projects.find((p) => p.id === id);
  const make = async (name) => (await api('POST', 'projects', { name, area: 'Boat', kinds: ['build', 'code'] })).project.id;
  const a = await make('Mast'), b = await make('Sail'), names = (i) => i.labels.map((l) => l.name);
  const first = (await api('POST', 'issues', { id: a, title: 'Sand it', kind: 'code' })).project;
  assert.deepEqual([names(here.at(-1)), first.repo, part(first, 'code')], [[`project-${a}: Mast`], null, [0, 1]]);
  const { number } = (await api('POST', 'issues', { id: a, title: 'Log the wind', kind: 'build' })).issue;
  assert.deepEqual(names(here.at(-1)), [`project-${a}: Mast`, 'build']);
  await api('POST', 'issues', { id: b, title: 'Sew it', kind: 'build' });
  assert.equal((await api('PATCH', 'issues', { id: a, number, done: true })).issue.kind, 'build');
  here.push({ ...here[0], number: 90, title: 'Not on the map', labels: [], state: 'open' }, { ...here[0], number: 91, title: 'Other number', labels: [{ name: `project-${a}0: Mast` }], state: 'open' }, { ...here[0], number: 92, title: 'A pull request', pull_request: {}, state: 'open' });
  const mast = await find(a);
  assert.deepEqual([part(mast, 'code'), part(mast, 'build'), mast.issues.map((i) => i.title), (await find(b)).issues.map((i) => i.title)], [[0, 1], [1, 0], ['Sand it', 'Log the wind'], ['Sew it']]);

  // Renaming takes the label along, but only the number matters.
  await api('PATCH', 'projects', { id: a, name: 'Tall mast' });
  assert.deepEqual([names(here[0]), (await find(a)).issues.length], [[`project-${a}: Tall mast`], 2]);
  await api('POST', 'issues', { id: a, title: 'Varnish', kind: 'build' });
  here.at(-1).labels = [{ name: `Project-${a}` }];
  assert.equal((await find(a)).issues.length, 3);

  // Trouble with these issues doesn't stop the rest of the map.
  for (const [status, words] of [[403, 'read and write access'], [410, 'turned off']]) {
    gh.hidden.noIssues = status;
    const { projects } = await api('GET', 'map');
    assert(projects.find((p) => p.id === a).error.includes(words)); assert.equal(projects.find((p) => p.repo === repo).error, null);
  }
  gh.hidden.noIssues = 0;

  // Attaching a repo leaves the issues behind, and the next step with them.
  await api('PATCH', 'projects', { id: a, next: 1 });
  gh.repos['you/mast'] = [];
  const moved = (await api('POST', 'projects/repo', { id: a, repo: 'you/mast' })).project;
  assert.deepEqual([moved.issues, entry(a).nextIssue, here.length], [[], null, 7]);
  await api('POST', 'issues', { id: a, title: 'New', kind: 'code' });
  assert.deepEqual([gh.repos['you/mast'].length, names(gh.repos['you/mast'][0])], [1, []]);

  // A new project never inherits the issues of a removed one.
  await api('DELETE', 'projects', { id: b });
  const c = await make('Keel');
  assert.deepEqual([c > b, (await find(c)).issues], [true, []]);
  for (const id of [a, c]) await api('DELETE', 'projects', { id });
  here.length = 0;
});
test('a project can be renamed without touching its repo', async () => {
  const id = await idOf(repo);
  assert.equal((await api('PATCH', 'projects', { id, name: '  Glass house ' })).fields.name, 'Glass house');
  assert.equal((await api('PATCH', 'projects', { id, name: ' ' })).status, 400);
  const p = (await api('GET', 'map')).projects.find((x) => x.id === id);
  assert.deepEqual([p.name, p.repo, entry(id).name], ['Glass house', repo, 'Glass house']);
});
test('descriptions are saved in the map and never on GitHub', async () => {
  gh.repos['you/own'] = []; gh.about['you/own'] = 'Has its own'; gh.repos['you/other'] = []; gh.about['you/other'] = 'Other';
  const shown = async (id) => (await api('GET', 'map')).projects.find((p) => p.id === id).description;
  const make = async (fields) => (await api('POST', 'projects', { area: 'House', kinds: ['build'], ...fields })).project;

  const a = await make({ name: 'A', description: ' Two\r\nlines\u0007 ' });
  assert.deepEqual([a.description, await shown(a.id), entry(a.id).description], ['Two\nlines', 'Two\nlines', 'Two\nlines']);
  assert.equal((await api('POST', 'projects/repo', { id: a.id, repo: 'you/other' })).project.description, 'Two\nlines'); // stays when a repo is attached

  const b = await make({ repo: 'you/own' });
  assert.deepEqual([b.description, 'description' in entry(b.id)], ['Has its own', false]); // the repo's own shows until one is written
  assert.equal((await api('PATCH', 'projects', { id: b.id, description: 'Mine' })).fields.description, 'Mine');
  assert.deepEqual([await shown(b.id), entry(b.id).description], ['Mine', 'Mine']);
  assert.equal((await api('PATCH', 'projects', { id: b.id, description: '' })).fields.description, '');
  assert.equal(await shown(b.id), ''); // cleared, so the repo's doesn't come back

  const c = await make({ name: 'C', description: 'x' });
  await api('PATCH', 'projects', { id: c.id, description: '' });
  assert.equal('description' in entry(c.id), false);
  assert.equal((await api('POST', 'projects/repo', { id: c.id, repo: 'you/mapped' })).status, 400); // no such repo
  assert.deepEqual([gh.about['you/own'], gh.about['you/other']], ['Has its own', 'Other']);
  assert.equal(gh.log.some(([m, url]) => m === 'PATCH' && !/\/(issues|labels)\//.test(url)), false);
});
test('the old choice of where to save descriptions is dropped from the file', async () => {
  byHand((d) => { d.settings = { descriptions: 'repo', mine: 1 }; });
  assert.equal((await api('GET', 'map')).connected, true);
  await api('PATCH', 'settings', { snap: true });
  assert.deepEqual(saved().settings, { mine: 1, snap: true });
});
test('groups can be put in super groups, which move as one', async () => {
  const says = () => gh.log.at(-1)[2].message, settings = async () => (await api('GET', 'map')).settings, group = (name) => saved().groups.find((g) => g.name === name);
  const ids = []; for (const area of ['Boat', 'Garden', 'Robots']) ids.push((await api('POST', 'projects', { name: `In ${area}`, area, kinds: ['build'] })).project.id);
  assert.equal((await api('PATCH', 'groups', { group: 'Boat', superGroup: ' My  life ' })).superGroup, 'My life');
  assert.equal(says(), 'Put Boat in the super group My life');
  assert.equal((await api('PATCH', 'groups', { group: 'Garden', superGroup: 'my LIFE' })).superGroup, 'My life');
  await api('PATCH', 'groups', { group: 'Robots', superGroup: 'Work' });
  assert.deepEqual((await settings()).supers, { Boat: 'My life', Garden: 'My life', Robots: 'Work' });
  assert.equal((await api('PATCH', 'groups', { group: 'Nope', superGroup: 'Work' })).status, 400);

  const pins = { groups: { Boat: [0, 40], Garden: [200, 80], Robots: [-400, 0] }, projects: { [ids[0]]: [223, 0] } };
  assert.equal((await api('PATCH', 'positions', { superGroup: 'My life', by: [40, -80], pins })).status, 200);
  assert.deepEqual([group('Boat').position, group('Garden').position, group('Robots').position, entry(ids[0]).position, says()], [[40, -40], [240, 0], [-400, 0], [223, 0], 'Move the super group My life']);
  for (const bad of [{ by: [1] }, { by: undefined }, { superGroup: 'Nope' }, { superGroup: '' }, { pins: null }]) assert.equal((await api('PATCH', 'positions', { superGroup: 'My life', by: [40, 40], pins, ...bad })).status, 400, JSON.stringify(bad));

  for (const [superGroup, color] of [['My life', '#8FD3FF'], ['Work', '#102030']]) assert.equal((await api('PATCH', 'supergroups', { superGroup, color })).status, 200);
  assert.equal(says(), 'Change the color of the super group Work');
  assert.deepEqual((await settings()).colors, { 'My life': '#8fd3ff', Work: '#102030' });
  for (const bad of [{ color: 'red' }, { color: '#fff' }, { color: null }, { color: '#8fd3ff;x' }, { superGroup: 'Nope', color: '#ffffff' }]) assert.equal((await api('PATCH', 'supergroups', { superGroup: 'Work', ...bad })).status, 400, JSON.stringify(bad));

  await api('PATCH', 'groups', { group: 'Boat', name: 'Ship' }); // a renamed group stays in it
  assert.equal(group('Ship').superGroup, 'My life');
  assert.equal((await api('PATCH', 'supergroups', { superGroup: 'My life', name: 'Personal' })).name, 'Personal');
  assert.equal((await api('PATCH', 'supergroups', { superGroup: 'Personal', name: ' ' })).status, 400);
  assert.equal((await api('PATCH', 'supergroups', { superGroup: 'My life', name: 'x' })).status, 400);
  assert.equal((await api('PATCH', 'supergroups', { superGroup: 'Work', name: 'personal' })).name, 'Personal'); // joins the other one
  assert.deepEqual((await settings()).supers, { Ship: 'Personal', Garden: 'Personal', Robots: 'Personal' });
  assert.deepEqual(saved().superGroups, [{ name: 'Personal', color: '#8fd3ff' }]); // the color follows the name
  await api('PATCH', 'groups', { group: 'Robots', superGroup: '' });
  assert.equal(says(), 'Take Robots out of the super group Personal');
  assert.equal((await api('DELETE', 'supergroups', { superGroup: 'Personal' })).status, 200);
  assert.deepEqual([(await settings()).supers, group('Ship')], [{}, { name: 'Ship', position: [40, -40] }]);
  assert.equal('superGroups' in saved(), false);
  for (const id of ids) await api('DELETE', 'projects', { id });
  await api('DELETE', 'positions', {});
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

  await api('PATCH', 'settings', { snap: false }); // other settings leave them alone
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

  // What the app placed itself can be held where it is while a project changes group or is removed.
  const make = async (name, area) => (await api('POST', 'projects', { name, area, kinds: ['build'] })).project.id, x = await make('X', 'Held'), y = await make('Y', 'Leaves'), hold = { groups: { Held: [320, 40] }, projects: { [x]: [223, 0], [y]: [1, 1] } };
  await api('PATCH', 'projects', { id: y, area: 'Held', pins: hold });
  assert.deepEqual([(await settings()).positions.Held, entry(x).position, entry(y).position], [[320, 40], [223, 0], undefined]);
  await make('Z', 'Also held');
  await api('DELETE', 'projects', { id: y, pins: { groups: { 'Also held': [9, 90] }, projects: {} } });
  assert.deepEqual((await settings()).positions['Also held'], [9, 90]);
  assert.equal((await api('DELETE', 'projects', { id: x, pins: { groups: 1 } })).status, 400);

  const ok = { group: 'Moved group', at: [0, 0], pins: none }, writes = gh.log.length;
  for (const bad of [{ at: [1] }, { at: [1.5, 2] }, { at: [1, 99999] }, { group: 'A\nB' }, { group: 'Nope' }, { group: undefined, project: 999 }, { pins: null }, { pins: { groups: { A: 'x' }, projects: {} } }, { pins: { groups: {}, projects: { x: [1, 1] } } }])
    assert.equal((await api('PATCH', 'positions', { ...ok, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal(gh.log.length, writes);
  await api('DELETE', 'positions', {});
  assert.doesNotMatch(gh.files[FILE], /position/);
  assert.equal(saved().settings.snap, false);
});
test('issues can be renamed and put in another order', async () => {
  gh.repos['you/kite'] = [];
  const { id } = (await api('POST', 'projects', { repo: 'you/kite', name: 'Kite', area: 'Toys', kinds: ['code', 'build'] })).project;
  for (const title of ['One', 'Two', 'Three']) await api('POST', 'issues', { id, title, kind: 'build' });
  await api('PATCH', 'issues', { id, number: 1, done: true });
  const read = async () => (await api('GET', 'map')).projects.find((p) => p.id === id);

  // Renaming leaves everything else alone, also on a closed issue.
  for (const [number, title, done] of [[1, 'First', true], [2, 'Second', false]]) {
    const { project, issue } = await api('PATCH', 'issues', { id, number, title: ` ${title} ` });
    assert.deepEqual([issue.title, issue.done, issue.kind, part(project, 'build')], [title, done, 'build', [1, 2]]);
    assert.deepEqual(gh.log.at(-1)[0] === 'PATCH' ? gh.log.at(-1)[2] : gh.log.findLast(([m]) => m === 'PATCH')[2], { title });
  }
  assert.deepEqual((await read()).issues.map((i) => i.title).sort(), ['First', 'Second', 'Three']);
  assert.equal((await api('PATCH', 'issues', { id, number: 2, title: ' ' })).status, 400);
  assert.equal((await api('PATCH', 'issues', { id, number: 2 })).status, 400);

  assert.deepEqual((await read()).order, []);
  assert.deepEqual((await api('PATCH', 'projects', { id, order: [3, 2] })).fields.order, [3, 2]);
  assert.deepEqual([(await read()).order, entry(id).issueOrder], [[3, 2], [3, 2]]);
  await api('PATCH', 'projects', { id, status: 'waiting' });
  assert.deepEqual(entry(id).issueOrder, [3, 2]);
  for (const order of [[1, 1], ['1'], [0], 'x', null]) assert.equal((await api('PATCH', 'projects', { id, order })).status, 400);
  await api('DELETE', 'projects', { id });

  // The order is about the issues in the map's repo, so it goes when a repo is attached.
  const loose = (await api('POST', 'projects', { name: 'Kite 2', area: 'Toys', kinds: ['build'] })).project.id;
  await api('PATCH', 'projects', { id: loose, order: [2, 1] });
  await api('POST', 'projects/repo', { id: loose, repo: 'you/kite' });
  assert.equal('issueOrder' in entry(loose), false);
  await api('DELETE', 'projects', { id: loose });
});
test('a slow GitHub read still shows the change', () => {
  const live = { parts: [{ kind: 'code', open: 1, closed: 0 }], issues: [{ number: 1, title: 'a', kind: 'code', done: false }] };
  assert.deepEqual(withIssue(live, { number: 1, title: 'a' }, 'code', true).parts[0], { kind: 'code', open: 0, closed: 1 });
  assert.deepEqual(withIssue(live, { number: 2, title: 'b' }, 'code', false).parts[0], { kind: 'code', open: 2, closed: 0 });
  const renamed = withIssue(live, { number: 1, title: 'c' }, 'code', false);
  assert.deepEqual([renamed.issues[0].title, renamed.parts[0]], ['c', { kind: 'code', open: 1, closed: 0 }]);
});
