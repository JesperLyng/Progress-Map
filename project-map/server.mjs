import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { KINDS, GitHubError, whoAmI, listRepos, readProjects, createIssue, setDescription, setIssueDone, withIssue } from './github.mjs';
import { addProject, changeProject, DEFAULT_GROUP, descriptionsInMap, forgetMap, groupPositions, isDataRepo, keepDescriptionsIn, knownProjects, moveOnMap, placeAutomatically, projectPositions, readMap, removeProject, renameGroup } from './map.mjs';
import { forgetToken, loadToken, saveToken } from './store.mjs';

const PORT = Number(process.env.PORT) || 4780;
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/changes.js': ['changes.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const STATUSES = ['moving', 'waiting', 'resting'];

let token = await loadToken(), login = null;

const need = (ok, message) => { if (!ok) throw new GitHubError(message, 400); };
const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const groupText = (v) => text(typeof v === 'string' ? v.replace(/[,\s]+/g, ' ') : v, 40);
const isRepo = (v) => /^[\w.-]+\/[\w.-]+$/.test(v);
const describe = (v) => text(typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ') : v, 350); // GitHub's limits: one line, 350 characters
function repoText(v) {
  const repo = text(v, 200).replace(/^https:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, '');
  need(!repo || isRepo(repo), 'Enter the repo as owner/name.');
  return repo;
}
const isPlace = (at) => Array.isArray(at) && at.length === 2 && at.every((n) => Number.isInteger(n) && Math.abs(n) <= 40000);
function pinsFrom(v) {
  const ok = (o, key) => !!o && typeof o === 'object' && Object.entries(o).length <= 1000 && Object.entries(o).every(([k, at]) => key(k) && isPlace(at));
  need(ok(v?.groups, (k) => k && k === groupText(k)) && ok(v.projects, (k) => /^\d+$/.test(k)), 'Those positions are not valid.');
  return { groups: v.groups, projects: v.projects };
}
const me = async () => login ??= await whoAmI(token);
async function find(id) {
  const project = (await knownProjects(token, await me())).find((p) => p.id === id);
  need(project, "That project isn't on the map any more. Refresh to see the current ones.");
  return project;
}
const live = async (project) => (await readProjects(token, [project], descriptionsInMap()))[0];
// Saves a description in the right place and returns what the map should hold.
async function saveDescription(project, description) {
  if (!project.repo) return description || null;
  if (descriptionsInMap()) return description;
  await setDescription(token, project.repo, description);
  return null;
}
// The write has already worked here, so a failed read must not look like a failed save.
async function after(project, issue, kind, done) {
  const read = await live(project).catch(() => null);
  return { project: read && !read.error ? withIssue(read, issue, kind, done) : null, issue: { number: issue.number, title: issue.title, url: issue.html_url, kind, done } };
}

const routes = {
  'GET /api/map': async () => {
    if (!token) return { connected: false };
    await me();
    let projects;
    try { projects = await readMap(token, login); } catch (e) {
      if (e.status === 409) return { connected: true, login, projects: [], problem: e.message }; // the data repo needs attention
      throw e;
    }
    return { connected: true, login, settings: { descriptions: descriptionsInMap() ? 'map' : 'repo', positions: groupPositions(), offsets: projectPositions() }, projects: await readProjects(token, projects, descriptionsInMap()), fetchedAt: new Date().toISOString() };
  },
  'POST /api/token': async (b) => {
    const candidate = text(b.token, 500);
    need(/^[\w-]+$/.test(candidate), 'Paste the whole token. It starts with github_pat_ or ghp_.');
    login = await whoAmI(candidate);
    await saveToken(candidate);
    token = candidate;
    forgetMap();
    return { login };
  },
  'DELETE /api/token': async () => { await forgetToken(); forgetMap(); token = login = null; return {}; },
  'GET /api/repos': async () => {
    const used = (await knownProjects(token, await me())).map((p) => p.repo?.toLowerCase());
    return { repos: (await listRepos(token)).filter((r) => !used.includes(r.toLowerCase()) && !isDataRepo(r)) };
  },
  'POST /api/projects': async (b) => {
    const repo = repoText(b.repo) || null, name = text(b.name, 80) || repo?.split('/')[1];
    need(name, 'Give the project a name.');
    const kinds = Object.keys(KINDS).filter((k) => b.kinds?.includes(k));
    need(kinds.length, 'Choose at least one part.');
    const description = describe(b.description);
    const project = { repo, note: null, name, area: groupText(b.area) || DEFAULT_GROUP, kinds, status: 'moving', next: null };
    await knownProjects(token, await me()); // the settings come with it
    const read = await live(project);
    need(!repo || read.url, read.error);
    if (description) {
      if (b.keepInMap) await keepDescriptionsIn(token, login, 'map');
      project.note = await saveDescription(project, description);
      read.description = description;
    }
    return { project: { ...read, ...await addProject(token, await me(), project) } };
  },
  'POST /api/projects/repo': async (b) => {
    const project = await find(b.id), repo = repoText(b.repo);
    need(repo, 'Enter the repo as owner/name.');
    need(!project.repo, 'This project already has a repo.');
    const read = await live({ ...project, repo });
    need(read.url, read.error);
    // Hand the description over, unless the repo already has its own.
    let { note } = project, warning, code;
    if (note && !descriptionsInMap() && read.description === note) {
      try { await setDescription(token, repo, note); note = null; } catch (e) { code = e.code; warning = `The repo is attached, but its description wasn't saved to GitHub. ${e.message}`; }
    }
    return { project: { ...read, ...await changeProject(token, login, project.id, { repo, note }) }, warning, code };
  },
  'PATCH /api/projects': async (b) => {
    const project = await find(b.id), fields = {}, shown = {};
    if (STATUSES.includes(b.status)) fields.status = b.status;
    if (Number.isInteger(b.next)) fields.next = b.next;
    if (b.name !== undefined) { fields.name = text(b.name, 80); need(fields.name, 'Give the project a name.'); }
    if (b.area !== undefined) { fields.area = groupText(b.area); need(fields.area, 'Give the group a name.'); }
    if (b.kinds !== undefined) {
      const wanted = Object.keys(KINDS).filter((k) => Array.isArray(b.kinds) && b.kinds.includes(k));
      need(wanted.length, 'A project needs at least one category.');
      fields.kinds = [...project.kinds.filter((k) => wanted.includes(k)), ...wanted.filter((k) => !project.kinds.includes(k))]; // the first one stays first
    }
    if (b.description !== undefined) {
      shown.description = describe(b.description);
      if (b.keepInMap) await keepDescriptionsIn(token, login, 'map');
      const note = await saveDescription(project, shown.description);
      if (note !== project.note) fields.note = note;
    }
    if (b.at) need(isPlace(b.at), 'Those positions are not valid.');
    const pins = b.at && pinsFrom(b.pins);
    const changed = Object.keys(fields).length;
    need(changed || b.description !== undefined, 'There is nothing to change.');
    const saved = changed ? await changeProject(token, login, project.id, fields, b.at, pins) : null;
    // Other categories mean another count of the same issues, so read them again.
    const read = fields.kinds && saved.repo ? await live(saved).catch(() => null) : null;
    return { fields: { ...saved, ...shown }, project: read && !read.error ? read : null };
  },
  'DELETE /api/projects': async (b) => {
    await removeProject(token, await me(), b.id);
    return {};
  },
  'PATCH /api/settings': async (b) => {
    need(['map', 'repo'].includes(b.descriptions), 'Choose where to keep descriptions.');
    await keepDescriptionsIn(token, await me(), b.descriptions);
    return {};
  },
  'PATCH /api/positions': async (b) => {
    need((Number.isInteger(b.project) || (b.group && b.group === groupText(b.group))) && isPlace(b.at), 'Those positions are not valid.');
    await moveOnMap(token, await me(), { group: b.group, project: b.project, at: b.at, pins: pinsFrom(b.pins) });
    return {};
  },
  'DELETE /api/positions': async () => { await placeAutomatically(token, await me()); return {}; },
  'PATCH /api/groups': async (b) => {
    const name = groupText(b.name);
    need(name, 'Give the group a name.');
    return { name: await renameGroup(token, await me(), b.group, name) };
  },
  'POST /api/issues': async (b) => {
    let project = await find(b.id);
    need(project.repo, 'Attach a repo before creating issues.');
    const title = text(b.title, 256);
    need(title, 'Give the issue a title.');
    need(Object.hasOwn(KINDS, b.kind), 'Choose a part for the issue.');
    if (!project.kinds.includes(b.kind)) {
      project = await changeProject(token, login, project.id, { kinds: [...project.kinds, b.kind] });
    }
    const issue = await createIssue(token, project, title, b.kind);
    return after(project, issue, b.kind, false);
  },
  'PATCH /api/issues': async (b) => {
    const project = await find(b.id);
    need(project.repo, 'This project has no repo yet.');
    need(Number.isInteger(b.number) && b.number > 0 && typeof b.done === 'boolean', 'That issue number is not valid.');
    const issue = await setIssueDone(token, project.repo, b.number, b.done);
    const names = (issue.labels || []).map((l) => (l.name || l).toLowerCase());
    const kind = project.kinds.slice(1).find((k) => names.includes(KINDS[k].label)) || project.kinds[0];
    return after(project, issue, kind, b.done);
  },
};

async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; need(raw.length < 20000, 'That request is too large.'); }
  try { return raw ? Object(JSON.parse(raw)) : {}; } catch { throw new GitHubError('That request could not be read.', 400); }
}

http.createServer(async (req, res) => {
  const send = (status, type, data) => {
    res.writeHead(status, {
      'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'",
    });
    res.end(data);
  };
  const json = (status, data) => send(status, 'application/json', JSON.stringify(data));
  try {
    // Only this app's own page may use the API, so other websites can't act through it.
    if (!HOSTS.includes(req.headers.host)) return json(403, { error: 'Open the map at its localhost address.' });
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && FILES[pathname]) {
      const [file, type] = FILES[pathname];
      return send(200, type, await readFile(path.join(import.meta.dirname, 'public', file)));
    }
    const key = `${req.method} ${pathname}`;
    if (!Object.hasOwn(routes, key)) return json(404, { error: 'Not found.' });
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if ((origin && !HOSTS.some((h) => origin === `http://${h}`)) || !req.headers['content-type']?.startsWith('application/json')) return json(403, { error: 'That request came from another site.' });
    }
    if (!token && !['GET /api/map', 'POST /api/token'].includes(key)) return json(401, { error: 'Connect to GitHub first.' });
    json(200, await routes[key](req.method === 'GET' ? {} : await body(req)));
  } catch (e) {
    if (!(e instanceof GitHubError)) console.error(e);
    json(e instanceof GitHubError ? e.status : 500, { code: e instanceof GitHubError ? e.code : undefined, error: e instanceof GitHubError ? e.message : 'Something went wrong in the app. The window it runs in shows the details.' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Progress Map: http://localhost:${PORT}`));
