// The project list lives in a private GitHub repo: one open issue ("card") per project.
//   title: the project's name      labels: "group: House", "status: waiting"
//   text:  Repo, Parts and Next step lines. Anything else in the text is left alone.
import { call, ensureLabel, GitHubError, KINDS } from './github.mjs';
import { oldProjects, retireOldProjects } from './store.mjs';

const DATA_REPO = 'ProgressMapData'; // looked for in the account the token belongs to
const COLORS = { group: '1d4a42', status: 'ffc933' };
const STATUSES = ['moving', 'waiting', 'resting'];
const NAMES = { code: 'Code', electronics: 'Electronics', build: 'Build' };
const NOTE = 'Progress Map reads this issue. Change the group and status with labels, and close the issue to take the project off the map.';
export const DEFAULT_GROUP = 'Other';

let repo = null, cards = null; // cards: [{ number, body, labels, project }]
export const forgetCards = () => { repo = cards = null; };
export const isDataRepo = (name) => name.split('/')[1]?.toLowerCase() === DATA_REPO.toLowerCase();

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const labelled = (labels, prefix) => labels.find((l) => l.toLowerCase().startsWith(prefix + ':'))?.slice(prefix.length + 1).trim();
const line = (body, key) => body.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'im'))?.[1] || '';
const setLine = (body, key, value) => {
  const at = new RegExp(`^${key}:.*$`, 'im'), text = `${key}: ${value}`;
  return at.test(body) ? body.replace(at, () => text) : `${text}\n${body}`;
};

function read(issue) {
  const body = issue.body || '', labels = issue.labels.map((l) => l.name ?? l);
  const name = line(body, 'Repo').match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1];
  if (!name || issue.pull_request) return null;
  const parts = line(body, 'Parts').toLowerCase().split(/[\s,]+/);
  const kinds = [...new Set(parts)].filter((k) => Object.hasOwn(KINDS, k));
  const status = labelled(labels, 'status')?.toLowerCase();
  return {
    number: issue.number, body, labels,
    project: {
      repo: name, name: issue.title, area: labelled(labels, 'group') || DEFAULT_GROUP, kinds: kinds.length ? kinds : ['code'],
      status: STATUSES.includes(status) ? status : 'moving', next: Number(line(body, 'Next step').match(/(?:#|\/issues\/)(\d+)$/)?.[1]) || null,
    },
  };
}
function write(project, body = `\n${NOTE}`, labels = []) {
  const next = project.next ? `${project.repo}#${project.next}` : 'not chosen';
  let text = setLine(body, 'Next step', next);
  text = setLine(text, 'Parts', project.kinds.map((k) => NAMES[k]).join(', '));
  text = setLine(text, 'Repo', `https://github.com/${project.repo}`);
  const others = labels.filter((l) => !/^(group|status):/i.test(l));
  return { title: project.name, body: text, labels: [`group: ${project.area}`, `status: ${project.status}`, ...others] };
}
async function send(token, method, path, content) {
  for (const l of content.labels.slice(0, 2)) await ensureLabel(token, repo, l, COLORS[l.split(':')[0]]);
  return read(await call(token, method, path, content));
}

// Changes run one at a time, so two quick edits can't overwrite each other.
let queue = Promise.resolve();
const inTurn = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
const list = () => cards.map((c) => c.project);

async function load(token, login) {
  const name = `${login}/${DATA_REPO}`;
  const info = await call(token, 'GET', `/repos/${name}`).catch((e) => {
    if (e.status === 403) throw new GitHubError(`The app can't find ${name}. Create it as a private repo, make sure your token includes it, then refresh.`, 409);
    throw e;
  });
  if (!info.private) throw new GitHubError(`${name} is public, so anyone could see your project list. Make it private in its GitHub settings, then refresh.`, 409);
  if (!info.has_issues) throw new GitHubError(`Issues are turned off in ${name}. Turn them on in its GitHub settings, then refresh.`, 409);
  const found = [];
  for (let page = 1; ; page++) {
    const batch = await call(token, 'GET', `/repos/${name}/issues?state=open&sort=created&direction=asc&per_page=100&page=${page}`);
    for (const card of batch.map(read)) if (card && !found.some((c) => same(c.project.repo, card.project.repo))) found.push(card);
    if (batch.length < 100) break;
  }
  repo = name; cards = found;
  // Bring over a list saved on this computer by an earlier version. Safe to run again if it stops halfway.
  const old = await oldProjects();
  if (old) {
    for (const p of old) if (!cards.some((c) => same(c.project.repo, p.repo))) cards.push(await send(token, 'POST', `/repos/${repo}/issues`, write(p)));
    await retireOldProjects();
  }
}
const ready = async (token, login) => { if (!cards) await load(token, login); };

export const readCards = (token, login) => inTurn(async () => { await load(token, login); return list(); });
export const knownProjects = (token, login) => inTurn(async () => { await ready(token, login); return list(); });

const cardFor = (name) => {
  const card = cards.find((c) => same(c.project.repo, String(name)));
  if (!card) throw new GitHubError("That project isn't on the map any more. Refresh to see the current ones.", 400);
  return card;
};
// "house" joins an existing "House" instead of making a second group.
const groupName = (others, name) => others.find((c) => same(c.project.area, name))?.project.area || name;
async function update(token, card, fields) {
  const next = await send(token, 'PATCH', `/repos/${repo}/issues/${card.number}`, write({ ...card.project, ...fields }, card.body, card.labels));
  cards[cards.indexOf(card)] = next;
  return next.project;
}

export const addCard = (token, login, project) => inTurn(async () => {
  await ready(token, login);
  if (cards.some((c) => same(c.project.repo, project.repo))) throw new GitHubError('That repo is already on the map.', 400);
  const card = await send(token, 'POST', `/repos/${repo}/issues`, write({ ...project, area: groupName(cards, project.area) }));
  cards.push(card);
  return card.project;
});
export const changeCard = (token, login, name, fields) => inTurn(async () => {
  await ready(token, login);
  const card = cardFor(name);
  return update(token, card, fields.area ? { ...fields, area: groupName(cards.filter((c) => c !== card), fields.area) } : fields);
});
export const removeCard = (token, login, name) => inTurn(async () => {
  await ready(token, login);
  const card = cardFor(name);
  await call(token, 'PATCH', `/repos/${repo}/issues/${card.number}`, { state: 'closed', state_reason: 'not_planned' });
  cards.splice(cards.indexOf(card), 1);
});
export const renameGroup = (token, login, from, to) => inTurn(async () => {
  await ready(token, login);
  const inside = cards.filter((c) => c.project.area === from);
  if (!inside.length) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  const name = groupName(cards.filter((c) => !inside.includes(c)), to);
  for (const card of inside) await update(token, card, { area: name });
  return name;
});
