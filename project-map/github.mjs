// Everything that talks to GitHub.
export const KINDS = {
  code: { label: 'code', color: '2447b5' },
  electronics: { label: 'electronics', color: 'ee8a2e' },
  build: { label: 'build', color: 'a8437f' },
};
const API = process.env.GITHUB_API || 'https://api.github.com';
const BATCH = 20;

export class GitHubError extends Error {
  constructor(message, status = 502, code) { super(message); this.status = status; this.code = code; }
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
  if (res.status === 401) return new GitHubError('GitHub rejected the token. It may have expired, so connect again with a new one.', 401);
  if (res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0') return new GitHubError('GitHub is limiting requests right now. Try again in a few minutes.', 429);
  if (res.status === 403 || res.status === 404) return new GitHubError("Your token can't do that in this repo. Check that it includes the repo, with read and write access to issues.", 403);
  if (res.status === 410) return new GitHubError('Issues are turned off in this repo. Turn them on in its GitHub settings.', 410);
  return new GitHubError(`GitHub answered with an error: ${data?.message || res.status}`, res.status === 422 ? 422 : 502);
}

export const whoAmI = async (token) => (await call(token, 'GET', '/user')).login;

export async function listRepos(token) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await call(token, 'GET', `/user/repos?per_page=100&sort=pushed&page=${page}`);
    all.push(...batch.filter((r) => !r.archived && r.has_issues).map((r) => r.full_name));
    if (batch.length < 100) break;
  }
  return all;
}

const FIELDS = 'number title url updatedAt labels(first: 30) { nodes { name } }';
function repoQuery(i) {
  const counts = Object.entries(KINDS).map(([k, { label }]) =>
    `${k}Open: issues(states: OPEN, labels: ["${label}"]) { totalCount } ${k}Closed: issues(states: CLOSED, labels: ["${label}"]) { totalCount }`).join('\n');
  return `r${i}: repository(owner: $o${i}, name: $n${i}) {
    url description isPrivate pushedAt hasIssuesEnabled
    open: issues(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: ASC }) { totalCount nodes { ${FIELDS} } }
    closed: issues(states: CLOSED, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { ${FIELDS} } }
    ${counts}
  }`;
}

// Issues without one of the project's other labels belong to its first part.
function shape(project, repo, inMap) {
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
    url: repo.url, description: (inMap && project.note !== null ? project.note : repo.description || project.note) || '', isPrivate: repo.isPrivate, touched, parts,
    issues: [...repo.open.nodes.map(issue(false)), ...repo.closed.nodes.map(issue(true))],
    error: repo.hasIssuesEnabled ? null : 'Issues are turned off in this repo. Turn them on in its GitHub settings.',
  };
}

const empty = (p, error) => ({ url: null, description: p.note || '', isPrivate: true, touched: null, parts: p.kinds.map((kind) => ({ kind, open: 0, closed: 0 })), issues: [], error });

export async function readProjects(token, all, inMap) { // inMap: the map's own description wins over the repo's
  const read = new Map(), projects = all.filter((p) => p.repo);
  for (let at = 0; at < projects.length; at += BATCH) {
    const group = projects.slice(at, at + BATCH), variables = {};
    group.forEach((p, i) => { [variables[`o${i}`], variables[`n${i}`]] = p.repo.split('/'); });
    const query = `query(${group.map((_, i) => `$o${i}: String!, $n${i}: String!`).join(', ')}) { ${group.map((_, i) => repoQuery(i)).join('\n')} }`;
    const { data, errors } = await call(token, 'POST', '/graphql', { query, variables });
    if (!data) throw new GitHubError(`GitHub answered with an error: ${errors?.[0]?.message || 'no data'}`);
    group.forEach((p, i) => {
      const repo = data[`r${i}`];
      read.set(p, repo ? shape(p, repo, inMap) : empty(p, "GitHub can't find this repo, or your token doesn't include it."));
    });
  }
  return all.map((p) => ({ ...p, ...(read.get(p) || empty(p, null)) }));
}

// GitHub answers 422 when the label is already there, which is fine.
export const ensureLabel = (token, repo, name, color) =>
  call(token, 'POST', `/repos/${repo}/labels`, { name, color }).catch((e) => { if (e.status !== 422) throw e; });

export const setDescription = (token, repo, description) =>
  call(token, 'PATCH', `/repos/${repo}`, { description }).catch((e) => {
    if (e.status === 403) throw new GitHubError("Your token can't change repo descriptions. That needs the Administration permission with read and write access.", 403, 'descriptions-refused');
    throw e;
  });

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
