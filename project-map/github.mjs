// Everything that talks to GitHub.
export const KINDS = {
  code: { label: 'code', color: '2447b5' },
  electronics: { label: 'electronics', color: 'ee8a2e' },
  build: { label: 'build', color: 'a8437f' },
};
const API = process.env.GITHUB_API || 'https://api.github.com', WEB = process.env.GITHUB_WEB || 'https://github.com';
const BATCH = 20;

export class GitHubError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export async function call(token, method, path, body) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'progress-map', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new GitHubError("Couldn't reach GitHub. Check your internet connection and refresh.");
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  throw Object.assign(failure(res, data), { http: res.status });
}
function failure(res, data) {
  if (res.status === 401) return new GitHubError('GitHub no longer accepts this sign-in or token. It may have expired, so connect again.', 401);
  if (res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0') return new GitHubError('GitHub is limiting requests right now. Try again in a few minutes.', 429);
  if (res.status === 403 || res.status === 404) return new GitHubError("The app can't do that in this repo. Check that your sign-in or token includes the repo, with read and write access to issues.", 403);
  if (res.status === 410) return new GitHubError('Issues are turned off in this repo. Turn them on in its GitHub settings.', 410);
  return new GitHubError(`GitHub answered with an error: ${data?.message || res.status}`, res.status === 422 ? 422 : 502);
}

export const whoAmI = async (token) => (await call(token, 'GET', '/user')).login;

// Signing in. exchange turns a code or a refresh token into access: { token, refresh, expires }.
export const authorizeUrl = (app, params) => `${WEB}/login/oauth/authorize?${new URLSearchParams({ client_id: app.id, ...params })}`;
export async function exchange(app, params) {
  let data;
  try {
    const res = await fetch(`${WEB}/login/oauth/access_token`, { method: 'POST', headers: { Accept: 'application/json', 'User-Agent': 'progress-map' }, body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, ...params }), signal: AbortSignal.timeout(20000) });
    data = await res.json();
  } catch { throw new GitHubError("Couldn't reach GitHub to sign in. Try again in a moment."); }
  if (typeof data?.access_token !== 'string') throw Object.assign(new GitHubError(`GitHub refused the sign-in: ${data?.error || 'no reason given'}`, 401), { refused: ['bad_refresh_token', 'bad_verification_code'].includes(data?.error) });
  return { token: data.access_token, refresh: data.refresh_token || null, expires: data.expires_in ? Date.now() + data.expires_in * 1000 : null };
}
export const cancelToken = (app, token) => fetch(`${API}/applications/${app.id}/token`, {
  method: 'DELETE', headers: { Authorization: `Basic ${Buffer.from(`${app.id}:${app.secret}`).toString('base64')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'progress-map' },
  body: JSON.stringify({ access_token: token }), signal: AbortSignal.timeout(10000),
});

async function pages(token, path, pick = (x) => x) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const batch = pick(await call(token, 'GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`));
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}
// The repos the app may use. After signing in, those are the ones the GitHub App was given.
export async function listRepos({ token, kind }) {
  let all;
  if (kind === 'github') {
    const installed = await pages(token, '/user/installations', (r) => r.installations);
    all = (await Promise.all(installed.map((i) => pages(token, `/user/installations/${i.id}/repositories`, (r) => r.repositories)))).flat();
  } else all = await pages(token, '/user/repos?sort=pushed');
  return all.filter((r) => !r.archived).map((r) => ({ name: r.full_name, issues: r.has_issues, secret: r.private && r.permissions?.push !== false }));
}

const FIELDS = 'number title url updatedAt labels(first: 30) { nodes { name } }';
function repoQuery(i) {
  const counts = Object.entries(KINDS).map(([k, { label }]) =>
    `${k}Open: issues(states: OPEN, labels: ["${label}"]) { totalCount } ${k}Closed: issues(states: CLOSED, labels: ["${label}"]) { totalCount }`).join('\n');
  return `r${i}: repository(owner: $o${i}, name: $n${i}) {
    url description pushedAt hasIssuesEnabled
    open: issues(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: ASC }) { totalCount nodes { ${FIELDS} } }
    closed: issues(states: CLOSED, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { ${FIELDS} } }
    ${counts}
  }`;
}

// Issues without one of the project's other labels belong to its first part.
function shape(project, repo) {
  const [main, ...others] = project.kinds;
  const kindOf = (issue) => {
    const names = issue.labels.nodes.map((l) => l.name.toLowerCase());
    return others.find((k) => names.includes(KINDS[k].label)) || main;
  };
  const issue = (done) => (i) => ({ number: i.number, title: i.title, url: i.url, kind: kindOf(i), done });
  const parts = others.map((k) => ({ kind: k, open: repo[`${k}Open`].totalCount, closed: repo[`${k}Closed`].totalCount }));
  const rest = (key) => Math.max(0, repo[key].totalCount - parts.reduce((n, p) => n + p[key], 0));
  parts.unshift({ kind: main, open: rest('open'), closed: rest('closed') });
  const touched = [repo.pushedAt, ...repo.open.nodes.concat(repo.closed.nodes).map((i) => i.updatedAt)].filter(Boolean).sort().pop() || null;
  return {
    url: repo.url, description: project.note ?? repo.description ?? '', touched, parts,
    issues: [...repo.open.nodes.map(issue(false)), ...repo.closed.nodes.map(issue(true))],
    error: repo.hasIssuesEnabled ? null : 'Issues are turned off in this repo. Turn them on in its GitHub settings.',
  };
}

const empty = (p, error) => ({ url: null, description: p.note || '', touched: null, parts: p.kinds.map((kind) => ({ kind, open: 0, closed: 0 })), issues: [], error });

export async function readProjects(token, all) {
  const read = new Map(), projects = all.filter((p) => p.repo);
  for (let at = 0; at < projects.length; at += BATCH) {
    const group = projects.slice(at, at + BATCH), variables = {};
    group.forEach((p, i) => { [variables[`o${i}`], variables[`n${i}`]] = p.repo.split('/'); });
    const query = `query(${group.map((_, i) => `$o${i}: String!, $n${i}: String!`).join(', ')}) { ${group.map((_, i) => repoQuery(i)).join('\n')} }`;
    const { data, errors } = await call(token, 'POST', '/graphql', { query, variables });
    if (!data) throw new GitHubError(`GitHub answered with an error: ${errors?.[0]?.message || 'no data'}`);
    group.forEach((p, i) => {
      const repo = data[`r${i}`];
      read.set(p, repo ? shape(p, repo) : empty(p, "GitHub can't find this repo, or your sign-in or token doesn't include it."));
    });
  }
  return all.map((p) => ({ ...p, ...(read.get(p) || empty(p, null)) }));
}

// GitHub answers 422 when the label is already there, which is fine.
export const ensureLabel = (token, repo, name, color) =>
  call(token, 'POST', `/repos/${repo}/labels`, { name, color }).catch((e) => { if (e.status !== 422) throw e; });

export async function createIssue(token, project, title, kind) {
  const labels = [];
  if (kind !== project.kinds[0]) {
    const { label, color } = KINDS[kind];
    await ensureLabel(token, project.repo, label, color);
    labels.push(label);
  }
  return call(token, 'POST', `/repos/${project.repo}/issues`, { title, labels });
}

export const setIssueDone = (token, repo, number, done) =>
  call(token, 'PATCH', `/repos/${repo}/issues/${number}`, done ? { state: 'closed', state_reason: 'completed' } : { state: 'open' });

// GitHub can lag a moment behind a write, so make sure a fresh read includes it.
export function withIssue(live, { number, title, html_url: url }, kind, done) {
  const seen = live.issues.find((i) => i.number === number);
  if (seen?.done === done) return live;
  const issue = { number, title, url, kind: seen?.kind || kind, done };
  const parts = live.parts.map((p) => p.kind !== issue.kind ? p : {
    ...p,
    open: p.open + (done ? (seen ? -1 : 0) : 1),
    closed: p.closed + (done ? 1 : (seen ? -1 : 0)),
  });
  return { ...live, parts, issues: seen ? live.issues.map((i) => i === seen ? issue : i) : [...live.issues, issue] };
}
