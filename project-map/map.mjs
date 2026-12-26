// The map lives in one file, map.json, in a private GitHub repo. Every save is a commit there.
//   settings: { snap? }   groups: [{ name, position? }]
//   projects: [{ id, name, description?, group, position?, status, repo, parts, nextIssue }]
// A group's position is counted from the middle of the map, a project's from the middle of its group.
// Anything else in the file is left alone.
import { call, GitHubError, KINDS } from './github.mjs';

const DATA_REPO = 'ProgressMapData', FILE = 'map.json', VERSION = 1; // the repo is looked for in the account the token belongs to
const STATUSES = ['moving', 'waiting', 'resting'];
export const DEFAULT_GROUP = 'Other';

let file = null; // { path, sha, data }
export const forgetMap = () => { file = null; };
export const isDataRepo = (name) => name.split('/')[1]?.toLowerCase() === DATA_REPO.toLowerCase();
export const snaps = () => file?.data.settings.snap !== false;
export const groupPositions = () => Object.fromEntries((file?.data.groups || []).filter((g) => isPosition(g.position)).map((g) => [g.name, g.position.map(Math.round)]));

export const projectPositions = () => Object.fromEntries((file?.data.projects || []).filter((p) => isPosition(p.position)).map((p) => [p.id, p.position.map(Math.round)]));

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isPosition = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);

// What the app works with. note: the description written here, or null to show the repo's own.
function toProject(p) {
  const kinds = [...new Set(Array.isArray(p.parts) ? p.parts : [])].filter((k) => Object.hasOwn(KINDS, k));
  return {
    id: p.id, repo: typeof p.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(p.repo) ? p.repo : null, note: typeof p.description === 'string' ? p.description : null,
    name: String(p.name || 'No name'), area: groupOf(p), kinds: kinds.length ? kinds : ['code'],
    status: STATUSES.includes(p.status) ? p.status : 'moving', next: Number.isInteger(p.nextIssue) ? p.nextIssue : null,
  };
}
const groupOf = (p) => typeof p.group === 'string' && p.group.trim() || DEFAULT_GROUP;
const FIELDS = { name: 'name', area: 'group', status: 'status', repo: 'repo', kinds: 'parts', next: 'nextIssue' };
function put(p, fields) {
  for (const [from, to] of Object.entries(FIELDS)) if (fields[from] !== undefined) p[to] = fields[from];
  if (fields.note === null) delete p.description; else if (fields.note !== undefined) p.description = fields.note;
  return p;
}

// Lists of plain values go on one line, so the file and its history are easy to read.
const toText = (data) => JSON.stringify(data, null, 2).replace(/\[\n\s+([^[\]{}]*?)\n\s*\]/g, (_, items) => `[${items.replace(/,\n\s+/g, ', ')}]`) + '\n';
function parse(text) {
  const fix = `Fix it on GitHub, or bring back an earlier version from its history, then refresh.`;
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new GitHubError(`${FILE} in ${DATA_REPO} isn't valid JSON: ${e.message}. ${fix}`, 409); }
  if (!isObject(data) || !Array.isArray(data.projects) || !data.projects.every(isObject)) throw new GitHubError(`${FILE} in ${DATA_REPO} has no proper list of projects. ${fix}`, 409);
  if (data.version > VERSION) throw new GitHubError(`${FILE} in ${DATA_REPO} was saved by a newer Progress Map. Update the app on this computer, then refresh.`, 409);
  return complete(data);
}
function complete(data) {
  const { version, settings, groups, projects, ...others } = data, ids = new Set();
  for (const p of projects) { if (!Number.isInteger(p.id) || ids.has(p.id)) p.id = Math.max(0, ...projects.map((x) => Number.isInteger(x.id) ? x.id : 0)) + 1; ids.add(p.id); }
  const { descriptions, ...kept } = isObject(settings) ? settings : {}; // descriptions: an old choice that no longer exists
  return { version: VERSION, settings: kept, groups: Array.isArray(groups) ? groups.filter((g) => isObject(g) && typeof g.name === 'string') : [], projects, ...others };
}
// The groups are the ones that have projects.
function tidyGroups(data) {
  const used = [...new Set(data.projects.map(groupOf))];
  data.groups = [...data.groups.filter((g) => used.includes(g.name)), ...used.filter((name) => !data.groups.some((g) => g.name === name)).map((name) => ({ name }))];
}

const refused = (e) => {
  if (e.status === 403) throw new GitHubError(`Your token can't use the files in ${DATA_REPO}. Edit it on GitHub and add the Contents permission with read and write access, then refresh.`, 409);
  throw e;
};
async function load(token, login) {
  const name = `${login}/${DATA_REPO}`, path = `/repos/${name}/contents/${FILE}`;
  const info = await call(token, 'GET', `/repos/${name}`).catch((e) => {
    if (e.status === 403) throw new GitHubError(`The app can't find ${name}. Create it as a private repo, make sure your token includes it, then refresh.`, 409);
    throw e;
  });
  if (!info.private) throw new GitHubError(`${name} is public, so anyone could see your project list. Make it private in its GitHub settings, then refresh.`, 409);
  const found = await call(token, 'GET', path).catch((e) => e.http === 404 ? null : refused(e));
  // Without a file the map starts empty, and the first save creates it.
  file = found ? { path, sha: found.sha, data: parse(Buffer.from(found.content, 'base64').toString('utf8')) } : { path, data: complete({ projects: [] }) };
}
const save = async (token, { path, sha, data }, message) =>
  (await call(token, 'PUT', path, { message, content: Buffer.from(toText(data)).toString('base64'), ...(sha && { sha }) }).catch(refused)).content.sha;

// Work runs one at a time, so two quick edits can't overwrite each other.
let queue = Promise.resolve();
const inTurn = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
const list = () => file.data.projects.map(toProject);

export const readMap = (token, login) => inTurn(async () => { await load(token, login); return list(); });
export const knownProjects = (token, login) => inTurn(async () => { if (!file) await load(token, login); return list(); });

// fn changes the data and returns [commit message, answer]. If the file was changed elsewhere
// in the meantime, GitHub refuses the save, and the same change is made to the new version.
const edit = (token, login, fn) => inTurn(async () => {
  for (let tries = 1; ; tries++) {
    if (!file) await load(token, login);
    const data = structuredClone(file.data), [message, answer] = fn(data);
    tidyGroups(data);
    if (toText(data) === toText(file.data)) return answer;
    try {
      file = { ...file, data, sha: await save(token, { ...file, data }, message) };
      return answer;
    } catch (e) {
      const changed = e.http === 409 || (e.http === 422 && !file.sha);
      if (!changed) throw e;
      file = null;
      if (tries === 3) throw new GitHubError(`${FILE} keeps changing on GitHub. Refresh and try again.`);
    }
  }
});

const pick = (data, id) => {
  const p = data.projects.find((x) => x.id === id);
  if (!p) throw new GitHubError("That project isn't on the map any more. Refresh to see the current ones.", 400);
  return p;
};
const checkRepo = (others, repo) => { if (repo && others.some((p) => p.repo && same(String(p.repo), repo))) throw new GitHubError('That repo is already on the map.', 400); };
// "house" joins an existing "House" instead of making a second group.
const groupName = (others, name) => others.map(groupOf).find((g) => same(g, name)) || name;
function describeChange(name, f) {
  if (f.repo) return `Attach ${f.repo} to ${name}`;
  if (f.name !== undefined) return `Rename ${name} to ${f.name}`;
  if (f.area !== undefined) return `Move ${name} to the group ${f.area}`;
  if (f.status !== undefined) return `Set ${name} to ${f.status}`;
  if (f.next !== undefined) return `Choose the next issue for ${name}`;
  if (f.kinds !== undefined) return `Set the categories of ${name} to ${f.kinds.join(', ')}`;
  return f.note !== undefined ? `Change the description of ${name}` : `Change ${name}`;
}

export const addProject = (token, login, project) => edit(token, login, (data) => {
  checkRepo(data.projects, project.repo);
  const p = put({ id: Math.max(0, ...data.projects.map((x) => x.id)) + 1 }, { ...project, area: groupName(data.projects, project.area) });
  data.projects.push(p);
  return [`Add ${project.name}`, toProject(p)];
});
// at: where the project sits in its new group, if it was placed by hand. Otherwise it gives up its place.
export const changeProject = (token, login, id, fields, at, pins) => edit(token, login, (data) => {
  const p = pick(data, id), others = data.projects.filter((x) => x !== p), before = toProject(p).name;
  checkRepo(others, fields.repo);
  const change = fields.area ? { ...fields, area: groupName(others, fields.area) } : fields;
  put(p, change);
  if (fields.area) { delete p.position; if (at) { p.position = at; pin(data, pins); } }
  return [describeChange(before, change), toProject(p)];
});
export const removeProject = (token, login, id) => edit(token, login, (data) => {
  const p = pick(data, id);
  data.projects.splice(data.projects.indexOf(p), 1);
  return [`Remove ${toProject(p).name}`];
});
export const renameGroup = (token, login, from, to) => edit(token, login, (data) => {
  const inside = data.projects.filter((p) => groupOf(p) === from), others = data.projects.filter((p) => groupOf(p) !== from);
  if (!inside.length) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  const name = groupName(others, to), group = data.groups.find((g) => g.name === from);
  const joins = others.some((p) => groupOf(p) === name);
  for (const p of inside) { p.group = name; if (joins) delete p.position; }
  if (group && !data.groups.some((g) => g !== group && g.name === name)) group.name = name;
  return [`Rename the group ${from} to ${name}`, name];
});
// Gives everything that has no position yet the one it has on screen, so moving one thing never shifts the others.
function pin(data, { groups, projects }) {
  tidyGroups(data);
  for (const g of data.groups) if (!isPosition(g.position) && Object.hasOwn(groups, g.name)) g.position = groups[g.name];
  for (const p of data.projects) if (!isPosition(p.position) && Object.hasOwn(projects, p.id)) p.position = projects[p.id];
}
export const moveOnMap = (token, login, { group, project, at, pins }) => edit(token, login, (data) => {
  tidyGroups(data);
  const moved = project ? pick(data, project) : data.groups.find((g) => g.name === group);
  if (!moved) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  moved.position = at;
  pin(data, pins);
  return [project ? `Move ${toProject(moved).name}` : `Move the group ${group}`];
});
export const placeAutomatically = (token, login) => edit(token, login, (data) => {
  for (const x of [...data.groups, ...data.projects]) delete x.position;
  return ['Place everything automatically'];
});
export const changeSettings = (token, login, fields) => edit(token, login, (data) => {
  Object.assign(data.settings, fields);
  return [`Turn ${fields.snap ? 'on' : 'off'} snapping to the grid`];
});
