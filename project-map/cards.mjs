// The project list lives in a private GitHub repo: one open issue ("card") per project.
//   title: the project's name      labels: "group: House", "status: waiting"
//   text:  Repo, Parts and Next step lines, and a Description line when the map keeps it. Anything else in the text is left alone.
// One more issue, without a Repo line, holds the map's settings and where the groups are.
import { call, ensureLabel, GitHubError, KINDS } from './github.mjs';

const DATA_REPO = 'ProgressMapData'; // looked for in the account the token belongs to
const COLORS = { group: '1d4a42', status: 'ffc933' };
const STATUSES = ['moving', 'waiting', 'resting'];
const NAMES = { code: 'Code', electronics: 'Electronics', build: 'Build' };
const NOTE = 'Progress Map reads this issue. Change the group and status with labels, and close the issue to take the project off the map.';
export const DEFAULT_GROUP = 'Other';

const SETTINGS_NOTE = "Progress Map reads this issue. Descriptions can be `repo` (saved to each GitHub repo) or `map` (saved in each project's issue here). Position lines are where groups were dragged to on the map, as distance right of and below the middle.";
export const descriptionsInMap = () => settings?.descriptions === 'map';

export const groupPositions = () => settings?.positions || {};

let settings = null; // { number, body, descriptions, positions: { House: [x, y] } }
let repo = null, cards = null; // cards: [{ number, body, labels, project }]
export const forgetCards = () => { repo = cards = settings = null; };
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
  if (!/^Repo:/im.test(body) || issue.pull_request) return null; // not a project
  const parts = line(body, 'Parts').toLowerCase().split(/[\s,]+/);
  const kinds = [...new Set(parts)].filter((k) => Object.hasOwn(KINDS, k));
  const status = labelled(labels, 'status')?.toLowerCase();
  return {
    number: issue.number, body, labels,
    project: {
      id: issue.number, repo: name || null, note: /^Description:/im.test(body) ? line(body, 'Description') : null, name: issue.title, area: labelled(labels, 'group') || DEFAULT_GROUP, kinds: kinds.length ? kinds : ['code'],
      status: STATUSES.includes(status) ? status : 'moving', next: Number(line(body, 'Next step').match(/(?:#|\/issues\/)(\d+)$/)?.[1]) || null,
    },
  };
}
function readSettings(issue) {
  const body = issue.body || '';
  if (/^Repo:/im.test(body) || !/^Descriptions:/im.test(body) || issue.pull_request) return null;
  const found = [...body.matchAll(/^Position of (.+): (-?\d{1,5}), (-?\d{1,5})[ \t]*\r?$/gim)];
  return {
    number: issue.number, body, descriptions: line(body, 'Descriptions').toLowerCase() === 'map' ? 'map' : 'repo',
    positions: Object.fromEntries(found.map(([, name, x, y]) => [name, [Number(x), Number(y)]])),
  };
}
function write(project, body = `\n${NOTE}`, labels = []) {
  const next = project.next ? `${project.repo}#${project.next}` : 'not chosen';
  let text = setLine(body, 'Next step', next);
  text = setLine(text, 'Parts', project.kinds.map((k) => NAMES[k]).join(', '));
  text = project.note !== null ? setLine(text, 'Description', project.note) : text.replace(/^Description:.*\r?\n?/im, '');
  text = setLine(text, 'Repo', project.repo ? `https://github.com/${project.repo}` : 'not attached yet');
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

const hasRepo = (list, name) => !!name && list.some((c) => c.project.repo && same(c.project.repo, name));

async function load(token, login) {
  const name = `${login}/${DATA_REPO}`;
  const info = await call(token, 'GET', `/repos/${name}`).catch((e) => {
    if (e.status === 403) throw new GitHubError(`The app can't find ${name}. Create it as a private repo, make sure your token includes it, then refresh.`, 409);
    throw e;
  });
  if (!info.private) throw new GitHubError(`${name} is public, so anyone could see your project list. Make it private in its GitHub settings, then refresh.`, 409);
  if (!info.has_issues) throw new GitHubError(`Issues are turned off in ${name}. Turn them on in its GitHub settings, then refresh.`, 409);
  const found = [];
  let setup = null;
  for (let page = 1; ; page++) {
    const batch = await call(token, 'GET', `/repos/${name}/issues?state=open&sort=created&direction=asc&per_page=100&page=${page}`);
    setup ??= batch.map(readSettings).find(Boolean) || null;
    for (const card of batch.map(read)) if (card && !hasRepo(found, card.project.repo)) found.push(card);
    if (batch.length < 100) break;
  }
  repo = name; cards = found; settings = setup;
}
const ready = async (token, login) => { if (!cards) await load(token, login); };

export const readCards = (token, login) => inTurn(async () => { await load(token, login); return list(); });
export const knownProjects = (token, login) => inTurn(async () => { await ready(token, login); return list(); });

async function saveSettings(token, descriptions, positions) {
  const lines = Object.entries(positions).map(([name, [x, y]]) => `\nPosition of ${name}: ${x}, ${y}`).join('');
  const body = setLine((settings?.body ?? `\n${SETTINGS_NOTE}`).replace(/^Position of .*(\r?\n|$)/gim, ''), 'Descriptions', descriptions)
    .replace(/^Descriptions:.*$/im, (l) => l.trimEnd() + lines);
  settings = readSettings(settings
    ? await call(token, 'PATCH', `/repos/${repo}/issues/${settings.number}`, { body })
    : await call(token, 'POST', `/repos/${repo}/issues`, { title: 'Map settings', body, labels: [] }));
}
export const keepDescriptionsIn = (token, login, where) => inTurn(async () => {
  await ready(token, login);
  if ((settings?.descriptions || 'repo') === where) return;
  await saveSettings(token, where, groupPositions());
});
export const placeGroups = (token, login, positions) => inTurn(async () => {
  await ready(token, login);
  await saveSettings(token, settings?.descriptions || 'repo', positions);
});

const cardFor = (id) => {
  const card = cards.find((c) => c.number === id);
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
  if (hasRepo(cards, project.repo)) throw new GitHubError('That repo is already on the map.', 400);
  const card = await send(token, 'POST', `/repos/${repo}/issues`, write({ ...project, area: groupName(cards, project.area) }));
  cards.push(card);
  return card.project;
});
export const changeCard = (token, login, id, fields) => inTurn(async () => {
  await ready(token, login);
  const card = cardFor(id);
  if (fields.repo && hasRepo(cards.filter((c) => c !== card), fields.repo)) throw new GitHubError('That repo is already on the map.', 400);
  return update(token, card, fields.area ? { ...fields, area: groupName(cards.filter((c) => c !== card), fields.area) } : fields);
});
export const removeCard = (token, login, id) => inTurn(async () => {
  await ready(token, login);
  const card = cardFor(id);
  await call(token, 'PATCH', `/repos/${repo}/issues/${card.number}`, { state: 'closed', state_reason: 'not_planned' });
  cards.splice(cards.indexOf(card), 1);
});
export const renameGroup = (token, login, from, to) => inTurn(async () => {
  await ready(token, login);
  const inside = cards.filter((c) => c.project.area === from);
  if (!inside.length) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  const name = groupName(cards.filter((c) => !inside.includes(c)), to);
  for (const card of inside) await update(token, card, { area: name });
  const { [from]: at, ...others } = groupPositions();
  if (at && name !== from) await saveSettings(token, settings.descriptions, { ...others, [name]: others[name] || at });
  return name;
});
