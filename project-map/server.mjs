import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BASE, HOSTED, HOSTS, LISTEN, ORIGINS, PORT, SIGN_IN } from './config.mjs';
import { KINDS, GitHubError, listRepos, readProjects, createIssue, renameIssue, setIssueDone, renameLabel, whoAmI, withIssue } from './github.mjs';
import { addProject, changeProject, changeSettings, DEFAULT_GROUP, knownProjects, moveOnMap, placeAutomatically, readMap, removeProject, renameGroup, tryHome, putInSuperGroup, renameSuperGroup, moveSuperGroup, colorSuperGroup, isColor } from './map.mjs';
import { dropSavedToken, finishSignIn, hasSavedToken, identify, signOut, startSignIn, useToken } from './auth.mjs';
import { homeOf, saveHome } from './store.mjs';

const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/changes.js': ['changes.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const STATUSES = ['moving', 'waiting', 'resting'];

const need = (ok, message) => { if (!ok) throw new GitHubError(message, 400); };
const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const groupText = (v) => text(typeof v === 'string' ? v.replace(/[,\s]+/g, ' ') : v, 40);
const isRepo = (v) => /^[\w.-]+\/[\w.-]+$/.test(v);
const describe = (v) => text(typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '') : v, 2000);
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
const notHome = (me, repo) => need(repo.toLowerCase() !== me.home.toLowerCase(), 'Your map is kept in that repo. Projects without their own repo already have their issues there.');
async function find(me, id) {
  const project = (await knownProjects(me)).find((p) => p.id === id);
  need(project, "That project isn't on the map any more. Refresh to see the current ones.");
  return project;
}
const live = async (me, project) => (await readProjects(me, [project]))[0];
// The write has already worked here, so a failed read must not look like a failed save.
async function after(me, project, issue, kind, done) {
  const read = await live(me, project).catch(() => null);
  return { project: read && !read.error ? withIssue(read, issue, kind, done) : null, issue: { number: issue.number, title: issue.title, url: issue.html_url, kind, done } };
}

// Every route gets the request's data, who it is from ({ token, login, kind, session, home }), and { req, cookies }.
const OPEN = ['GET /api/map', 'POST /api/token']; // work without being connected
const HOMELESS = [...OPEN, 'DELETE /api/token', 'GET /api/homes', 'PUT /api/home']; // work before a repo is chosen for the map
const about = (me) => ({ connected: !!me, signIn: !!SIGN_IN, hosted: HOSTED, ...(me && { login: me.login, kind: me.kind, session: me.session, savedToken: hasSavedToken(), home: me.home, access: me.kind === 'github' ? `https://github.com/apps/${encodeURIComponent(SIGN_IN.slug)}/installations/new` : null }) });
const routes = {
  'GET /api/map': async (b, me, ctx) => {
    if (!me) return { ...about(null), projects: [] };
    try {
      if (!me.home) { await whoAmI(me.token); return { ...about(me), projects: [] }; } // does GitHub still accept it?
      const { projects, settings } = await readMap(me);
      return { ...about(me), settings, projects: await readProjects(me, projects), fetchedAt: new Date().toISOString() };
    } catch (e) {
      if (e.status === 409) return { ...about(me), projects: [], problem: e.message }; // the map's repo needs attention
      // GitHub ended the sign-in. Go on with the saved token if there is one.
      if (e.status === 401 && me.session) { await signOut(ctx); const next = await who({ headers: {} }); return next ? routes['GET /api/map'](b, next, ctx) : { ...about(null), projects: [], message: e.message }; }
      throw e;
    }
  },
  'POST /api/token': async (b, me, ctx) => {
    const candidate = text(b.token, 500);
    need(/^[\w-]+$/.test(candidate), 'Paste the whole token. It starts with github_pat_ or ghp_.');
    return { login: await useToken(ctx, candidate) };
  },
  // saved: the token on this computer. Otherwise whatever is in use.
  'DELETE /api/token': async (b, me, ctx) => { if (me.session && !b.saved) await signOut(ctx); else await dropSavedToken(); return {}; },
  'GET /api/homes': async (b, me) => ({ repos: (await listRepos(me)).filter((r) => r.secret).map((r) => r.name) }),
  'PUT /api/home': async (b, me) => {
    const home = repoText(b.repo);
    need(home, 'Choose a repo for the map.');
    await tryHome({ ...me, home }, b.copy === true && me.home && me.home.toLowerCase() !== home.toLowerCase() ? me : null);
    await saveHome(me.login, home);
    return { home };
  },
  'GET /api/repos': async (b, me) => {
    const used = [me.home, ...(await knownProjects(me)).map((p) => p.repo)].map((r) => r?.toLowerCase());
    return { repos: (await listRepos(me)).filter((r) => r.issues && !used.includes(r.name.toLowerCase())).map((r) => r.name) };
  },
  'POST /api/projects': async (b, me) => {
    if (b.idea === true) {
      const name = text(b.name, 80), note = describe(b.description) || null;
      need(name, 'Give the idea a title.');
      if (b.at !== undefined) need(isPlace(b.at), 'Those positions are not valid.');
      const project = await addProject(me, { idea: true, name, note, area: groupText(b.area) || 'Ideas' }, b.at, b.at && pinsFrom(b.pins));
      return { project: await live(me, project) };
    }
    const repo = repoText(b.repo) || null, name = text(b.name, 80) || repo?.split('/')[1];
    need(name, 'Give the project a name.');
    if (repo) notHome(me, repo);
    const kinds = Object.keys(KINDS).filter((k) => b.kinds?.includes(k));
    need(kinds.length, 'Choose at least one part.');
    const description = describe(b.description);
    const project = { repo, note: description || null, name, area: groupText(b.area) || DEFAULT_GROUP, kinds, status: 'moving', next: null };
    const read = await live(me, project);
    need(!repo || read.url, read.error);
    return { project: { ...read, ...await addProject(me, project) } };
  },
  'POST /api/projects/repo': async (b, me) => {
    const project = await find(me, b.id), repo = repoText(b.repo);
    need(repo, 'Enter the repo as owner/name.');
    need(!project.idea, 'Turn the idea into a project first.');
    need(!project.repo, 'This project already has a repo.');
    notHome(me, repo);
    const read = await live(me, { ...project, repo });
    need(read.url, read.error);
    return { project: { ...read, ...await changeProject(me, project.id, { repo, next: null, order: [] }) } }; // those were about issues in the map's repo
  },
  'PATCH /api/projects': async (b, me) => {
    const project = await find(me, b.id), fields = {};
    if (STATUSES.includes(b.status)) fields.status = b.status;
    if (Number.isInteger(b.next)) fields.next = b.next;
    if (b.order !== undefined) {
      need(Array.isArray(b.order) && b.order.length <= 1000 && new Set(b.order).size === b.order.length && b.order.every((n) => Number.isInteger(n) && n > 0), 'That order is not valid.');
      fields.order = b.order;
    }
    if (b.name !== undefined) { fields.name = text(b.name, 80); need(fields.name, 'Give the project a name.'); }
    if (b.area !== undefined) { fields.area = groupText(b.area); need(fields.area, 'Give the group a name.'); }
    if (b.kinds !== undefined) {
      const wanted = Object.keys(KINDS).filter((k) => Array.isArray(b.kinds) && b.kinds.includes(k));
      need(wanted.length, 'A project needs at least one category.');
      fields.kinds = [...project.kinds.filter((k) => wanted.includes(k)), ...wanted.filter((k) => !project.kinds.includes(k))]; // the first one stays first
    }
    if (b.idea === false && project.idea) { need(fields.kinds, 'Choose at least one category.'); Object.assign(fields, { idea: false, status: 'moving', repo: null }); }
    if (b.description !== undefined) {
      const description = describe(b.description);
      fields.note = description || !project.repo ? description || null : ''; // cleared on purpose, so the repo's own doesn't show
    }
    if (b.at) need(isPlace(b.at), 'Those positions are not valid.');
    const pins = (b.at || b.pins) && pinsFrom(b.pins);
    need(Object.keys(fields).length, 'There is nothing to change.');
    need(!project.idea || fields.idea === false || !['status', 'next', 'order', 'kinds'].some((k) => k in fields), 'Turn the idea into a project first.');
    const saved = await changeProject(me, project.id, fields, b.at, pins);
    if (fields.name && !project.repo && !project.idea) await renameLabel(me, project, fields.name)?.catch(() => {}); // only for people reading GitHub, so it may fail
    // Other categories mean another count of the same issues, so read them again.
    const read = fields.kinds && !project.idea ? await live(me, saved).catch(() => null) : null;
    return { fields: { ...saved, ...(fields.note !== undefined && { description: fields.note || '' }) }, project: read && !read.error ? read : null };
  },
  'DELETE /api/projects': async (b, me) => {
    await removeProject(me, b.id, b.pins && pinsFrom(b.pins));
    return {};
  },
  'PATCH /api/settings': async (b, me) => {
    need(typeof b.snap === 'boolean', 'Choose whether to snap to the grid.');
    await changeSettings(me, { snap: b.snap });
    return {};
  },
  'PATCH /api/positions': async (b, me) => {
    if (b.superGroup !== undefined) {
      need(b.superGroup && b.superGroup === groupText(b.superGroup) && isPlace(b.by), 'Those positions are not valid.');
      await moveSuperGroup(me, b.superGroup, b.by, pinsFrom(b.pins));
      return {};
    }
    need((Number.isInteger(b.project) || (b.group && b.group === groupText(b.group))) && isPlace(b.at), 'Those positions are not valid.');
    await moveOnMap(me, { group: b.group, project: b.project, at: b.at, pins: pinsFrom(b.pins) });
    return {};
  },
  'DELETE /api/positions': async (b, me) => { await placeAutomatically(me); return {}; },
  'PATCH /api/supergroups': async (b, me) => {
    if (b.color !== undefined) {
      need(isColor(b.color), 'That color is not valid.');
      await colorSuperGroup(me, b.superGroup, b.color.toLowerCase());
      return {};
    }
    const name = groupText(b.name);
    need(name, 'Give the super group a name.');
    return { name: await renameSuperGroup(me, b.superGroup, name) };
  },
  'DELETE /api/supergroups': async (b, me) => { await renameSuperGroup(me, b.superGroup, ''); return {}; },
  'PATCH /api/groups': async (b, me) => {
    if (b.superGroup !== undefined) return { superGroup: await putInSuperGroup(me, b.group, groupText(b.superGroup)) };
    const name = groupText(b.name);
    need(name, 'Give the group a name.');
    return { name: await renameGroup(me, b.group, name) };
  },
  'POST /api/issues': async (b, me) => {
    let project = await find(me, b.id);
    need(!project.idea, 'Turn the idea into a project first.');
    const title = text(b.title, 256);
    need(title, 'Give the issue a title.');
    need(Object.hasOwn(KINDS, b.kind), 'Choose a part for the issue.');
    if (!project.kinds.includes(b.kind)) {
      project = await changeProject(me, project.id, { kinds: [...project.kinds, b.kind] });
    }
    const issue = await createIssue(me, project, title, b.kind);
    return after(me, project, issue, b.kind, false);
  },
  'PATCH /api/issues': async (b, me) => {
    const project = await find(me, b.id);
    need(!project.idea, 'Turn the idea into a project first.');
    need(Number.isInteger(b.number) && b.number > 0 && (b.title !== undefined || typeof b.done === 'boolean'), 'That issue number is not valid.');
    const title = text(b.title, 256), repo = project.repo || me.home;
    need(b.title === undefined || title, 'Give the issue a title.');
    const issue = title ? await renameIssue(me.token, repo, b.number, title) : await setIssueDone(me.token, repo, b.number, b.done);
    const names = (issue.labels || []).map((l) => (l.name || l).toLowerCase());
    const kind = project.kinds.slice(1).find((k) => names.includes(KINDS[k].label)) || project.kinds[0];
    return after(me, project, issue, kind, issue.state === 'closed');
  },
};

async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; need(raw.length < 20000, 'That request is too large.'); }
  try { return raw ? Object(JSON.parse(raw)) : {}; } catch { throw new GitHubError('That request could not be read.', 400); }
}

async function who(req) {
  const me = await identify(req);
  return me && { ...me, home: await homeOf(me.login) };
}

http.createServer(async (req, res) => {
  const ctx = { req, cookies: [] };
  const send = (status, type, data, headers) => {
    res.writeHead(status, {
      'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...(HOSTED && { 'Strict-Transport-Security': 'max-age=31536000' }), ...(ctx.cookies.length && { 'Set-Cookie': ctx.cookies }), ...headers,
    });
    res.end(data);
  };
  const json = (status, data) => send(status, 'application/json', JSON.stringify(data)), go = (to) => send(302, 'text/plain', '', { Location: to });
  try {
    // Only this app's own page may use the API, so other websites can't act through it.
    if (!HOSTS.includes(req.headers.host)) return json(403, { error: `Open the map at ${BASE}.` });
    const { pathname, searchParams } = new URL(req.url, BASE);
    if (req.method === 'GET' && Object.hasOwn(FILES, pathname)) {
      const [file, type] = FILES[pathname];
      return send(200, type, await readFile(path.join(import.meta.dirname, 'public', file)));
    }
    if (SIGN_IN && req.method === 'GET' && pathname === '/auth/github') return go(`http://${req.headers.host}` === BASE || HOSTED ? startSignIn(ctx) : `${BASE}/auth/github`); // GitHub only sends people back to BASE
    if (SIGN_IN && req.method === 'GET' && pathname === '/auth/callback') { const wrong = await finishSignIn(ctx, searchParams); return go(wrong ? `/#signin-${wrong}` : '/'); }
    const key = `${req.method} ${pathname}`;
    if (!Object.hasOwn(routes, key)) return json(404, { error: 'Not found.' });
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if ((origin && !ORIGINS.includes(origin)) || !req.headers['content-type']?.startsWith('application/json')) return json(403, { error: 'That request came from another site.' });
    }
    const me = key === 'POST /api/token' ? null : await who(req); // a new token must work even when the old one doesn't
    if (!me && !OPEN.includes(key)) return json(401, { error: 'Connect to GitHub first.' });
    if (!me?.home && !HOMELESS.includes(key)) return json(400, { error: 'Choose a repo for your map first.' });
    json(200, await routes[key](req.method === 'GET' ? {} : await body(req), me, ctx));
  } catch (e) {
    if (!(e instanceof GitHubError)) console.error(e);
    if (e.status === 401 && req.url === '/api/map') return json(200, { ...about(null), projects: [], message: e.message });
    json(e instanceof GitHubError ? e.status : 500, { error: e instanceof GitHubError ? e.message : 'Something went wrong in the app. The window it runs in shows the details.' });
  }
}).listen(PORT, LISTEN, () => console.log(`Progress Map: ${BASE}`));
