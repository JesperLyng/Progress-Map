// A map lives in one file, map.json, in a private GitHub repo that its owner chose. Every save is a commit there.
// me: { token, login, home }, where home is that repo.
//   settings: { snap? }   groups: [{ name, position?, superGroup? }]
//   superGroups: [{ name, color }], only those with a chosen color
//   projects: [{ id, name, description?, group, position?, status, repo, parts, nextIssue, issueOrder? }]
//   lastId: the highest number of a removed project. Numbers aren't used again, because issues refer to them.
//   An idea is in the same list, as { id, name, description?, group, position?, idea: true }.
// A group's position is counted from the middle of the map, a project's from the middle of its group.
// Anything else in the file is left alone.
import { call, GitHubError, KINDS } from './github.mjs';

const FILE = 'map.json', VERSION = 1;
const STATUSES = ['moving', 'waiting', 'resting'];
export const DEFAULT_GROUP = 'Other';

// Each person's map is kept apart: { file: { path, sha, data }, queue }.
const maps = new Map();
function mine({ login, home }) {
  const key = `${login} ${home}`;
  if (!maps.has(key)) maps.set(key, { file: null, queue: Promise.resolve() });
  return maps.get(key);
}
const settingsOf = ({ settings, groups, superGroups, projects }) => ({
  snap: settings.snap !== false,
  positions: Object.fromEntries(groups.filter((g) => isPosition(g.position)).map((g) => [g.name, g.position.map(Math.round)])),
  supers: Object.fromEntries(groups.filter(superOf).map((g) => [g.name, superOf(g)])),
  colors: Object.fromEntries(colored(superGroups).map((s) => [s.name, s.color.toLowerCase()])),
  offsets: Object.fromEntries(projects.filter((p) => isPosition(p.position)).map((p) => [p.id, p.position.map(Math.round)])),
});

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const superOf = (g) => typeof g.superGroup === 'string' ? g.superGroup.trim() : '';
const colored = (list) => Array.isArray(list) ? list.filter((s) => isObject(s) && typeof s.name === 'string' && isColor(s.color)) : [];
export const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const isPosition = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);

// What the app works with. note: the description written here, or null to show the repo's own.
function toProject(p) {
  const kinds = [...new Set(Array.isArray(p.parts) ? p.parts : [])].filter((k) => Object.hasOwn(KINDS, k));
  return {
    id: p.id, idea: p.idea === true, repo: p.idea !== true && typeof p.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(p.repo) ? p.repo : null, note: typeof p.description === 'string' ? p.description : null,
    name: String(p.name || 'No name'), area: groupOf(p), kinds: kinds.length ? kinds : ['code'],
    status: STATUSES.includes(p.status) ? p.status : 'moving', next: Number.isInteger(p.nextIssue) ? p.nextIssue : null,
    order: Array.isArray(p.issueOrder) ? p.issueOrder.filter(Number.isInteger) : [], // open issues that aren't in it come last
  };
}
const groupOf = (p) => typeof p.group === 'string' && p.group.trim() || DEFAULT_GROUP;
const FIELDS = { name: 'name', area: 'group', status: 'status', repo: 'repo', kinds: 'parts', next: 'nextIssue' };
function put(p, fields) {
  for (const [from, to] of Object.entries(FIELDS)) if (fields[from] !== undefined) p[to] = fields[from];
  if (fields.order?.length) p.issueOrder = fields.order; else if (fields.order) delete p.issueOrder;
  if (fields.idea) p.idea = true; else if (fields.idea === false) delete p.idea;
  if (fields.note === null) delete p.description; else if (fields.note !== undefined) p.description = fields.note;
  return p;
}

// Lists of plain values go on one line, so the file and its history are easy to read.
const toText = (data) => JSON.stringify(data, null, 2).replace(/\[\n\s+([^[\]{}]*?)\n\s*\]/g, (_, items) => `[${items.replace(/,\n\s+/g, ', ')}]`) + '\n';
function parse(text, home) {
  const fix = `Fix it on GitHub, or bring back an earlier version from its history, then refresh.`;
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new GitHubError(`${FILE} in ${home} isn't valid JSON: ${e.message}. ${fix}`, 409); }
  if (!isObject(data) || !Array.isArray(data.projects) || !data.projects.every(isObject)) throw new GitHubError(`${FILE} in ${home} has no proper list of projects. ${fix}`, 409);
  if (data.version > VERSION) throw new GitHubError(`${FILE} in ${home} was saved by a newer Progress Map. Update the app on this computer, then refresh.`, 409);
  return complete(data);
}
const nextId = ({ projects, lastId }) => Math.max(0, ...[lastId, ...projects.map((x) => x.id)].filter(Number.isInteger)) + 1;
function complete(data) {
  const { version, settings, groups, projects, ...others } = data, ids = new Set();
  for (const p of projects) { if (!Number.isInteger(p.id) || ids.has(p.id)) p.id = nextId(data); ids.add(p.id); }
  const { descriptions, ...kept } = isObject(settings) ? settings : {}; // descriptions: an old choice that no longer exists
  return { version: VERSION, settings: kept, groups: Array.isArray(groups) ? groups.filter((g) => isObject(g) && typeof g.name === 'string') : [], projects, ...others };
}
// The groups are the ones that have projects.
function tidyGroups(data) {
  const used = [...new Set(data.projects.map(groupOf))];
  data.groups = [...data.groups.filter((g) => used.includes(g.name)), ...used.filter((name) => !data.groups.some((g) => g.name === name)).map((name) => ({ name }))];
  if (Array.isArray(data.superGroups)) data.superGroups = data.superGroups.filter((s) => data.groups.some((g) => superOf(g) === s?.name));
  if (!data.superGroups?.length) delete data.superGroups;
}

const refused = (home) => (e) => {
  if (e.status === 403) throw new GitHubError(`The app can't use the files in ${home}. Your sign-in or token needs the Contents permission with read and write access. Change that on GitHub, then refresh.`, 409);
  throw e;
};
async function load({ token, home: name }) {
  const path = `/repos/${name}/contents/${FILE}`;
  const info = await call(token, 'GET', `/repos/${name}`).catch((e) => {
    if (e.status === 403) throw new GitHubError(`The app can't open ${name}. Check that it exists and that your sign-in or token includes it, then refresh.`, 409);
    throw e;
  });
  if (!info.private) throw new GitHubError(`${name} is public, so anyone could see your project list. Make it private in its GitHub settings, then refresh.`, 409);
  const found = await call(token, 'GET', path).catch((e) => e.http === 404 ? null : refused(name)(e));
  // Without a file the map starts empty, and the first save creates it.
  return found ? { path, sha: found.sha, data: parse(Buffer.from(found.content, 'base64').toString('utf8'), name) } : { path, data: complete({ projects: [] }) };
}
const save = async ({ token, home }, { path, sha, data }, message) =>
  (await call(token, 'PUT', path, { message, content: Buffer.from(toText(data)).toString('base64'), ...(sha && { sha }) }).catch(refused(home))).content.sha;

// Work runs one at a time, so two quick edits can't overwrite each other.
const inTurn = (me, fn) => { const my = mine(me), run = my.queue.then(() => fn(my)); my.queue = run.catch(() => {}); return run; };
const list = ({ file }) => file.data.projects.map(toProject);

export const readMap = (me) => inTurn(me, async (my) => { my.file = await load(me); return { projects: list(my), settings: settingsOf(my.file.data) }; });
export const knownProjects = (me) => inTurn(me, async (my) => { my.file ??= await load(me); return list(my); });
// Checks that a repo can hold the map, before it's chosen. from: copy that map there, unless the repo has one already.
export async function tryHome(me, from) {
  const there = await load(me);
  if (!from || there.sha) return;
  const { data } = await load(from);
  await save(me, { ...there, data }, `Copy the map from ${from.home}`);
}

// fn changes the data and returns [commit message, answer]. If the file was changed elsewhere
// in the meantime, GitHub refuses the save, and the same change is made to the new version.
const edit = (me, fn) => inTurn(me, async (my) => {
  for (let tries = 1; ; tries++) {
    const file = my.file ??= await load(me), data = structuredClone(file.data), [message, answer] = fn(data);
    tidyGroups(data);
    if (toText(data) === toText(file.data)) return answer;
    try {
      my.file = { ...file, data, sha: await save(me, { ...file, data }, message) };
      return answer;
    } catch (e) {
      const changed = e.http === 409 || (e.http === 422 && !file.sha);
      if (!changed) throw e;
      my.file = null;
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
  if (f.idea === false) return `Turn the idea ${name} into a project`;
  if (f.repo) return `Attach ${f.repo} to ${name}`;
  if (f.name !== undefined) return `Rename ${name} to ${f.name}`;
  if (f.area !== undefined) return `Move ${name} to the group ${f.area}`;
  if (f.status !== undefined) return `Set ${name} to ${f.status}`;
  if (f.next !== undefined) return `Choose the next issue for ${name}`;
  if (f.order !== undefined) return `Change the order of the issues in ${name}`;
  if (f.kinds !== undefined) return `Set the categories of ${name} to ${f.kinds.join(', ')}`;
  return f.note !== undefined ? `Change the description of ${name}` : `Change ${name}`;
}

// at: where it sits in its group, if it was put down by hand.
export const addProject = (me, project, at, pins) => edit(me, (data) => {
  checkRepo(data.projects, project.repo);
  const p = put({ id: nextId(data) }, { ...project, area: groupName(data.projects, project.area) });
  data.projects.push(p);
  if (at) { p.position = at; pin(data, pins); }
  return [`Add ${project.idea ? 'the idea ' : ''}${project.name}`, toProject(p)];
});
// at: where the project sits in its new group, if it was placed by hand. Otherwise it gives up its place.
export const changeProject = (me, id, fields, at, pins) => edit(me, (data) => {
  const p = pick(data, id), others = data.projects.filter((x) => x !== p), before = toProject(p).name;
  checkRepo(others, fields.repo);
  const change = fields.area ? { ...fields, area: groupName(others, fields.area) } : fields;
  put(p, change);
  if (fields.area) { delete p.position; if (at) p.position = at; if (pins) pin(data, pins, id); }
  return [describeChange(before, change), toProject(p)];
});
export const removeProject = (me, id, pins) => edit(me, (data) => {
  if (pins) pin(data, pins);
  const p = pick(data, id), { name, idea, repo } = toProject(p);
  data.lastId = nextId(data) - 1;
  data.projects.splice(data.projects.indexOf(p), 1);
  return [idea ? `Delete the idea ${name}` : repo ? `Remove ${name}` : `Delete the project ${name}`];
});
export const renameGroup = (me, from, to) => edit(me, (data) => {
  const inside = data.projects.filter((p) => groupOf(p) === from), others = data.projects.filter((p) => groupOf(p) !== from);
  if (!inside.length) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  const name = groupName(others, to), group = data.groups.find((g) => g.name === from);
  const joins = others.some((p) => groupOf(p) === name);
  for (const p of inside) { p.group = name; if (joins) delete p.position; }
  if (group && !data.groups.some((g) => g !== group && g.name === name)) group.name = name;
  return [`Rename the group ${from} to ${name}`, name];
});
// A super group is only a name on the groups in it, so it exists while it has groups.
const superName = (groups, name) => groups.map(superOf).find((s) => s && same(s, name)) || name;
const GONE = "isn't on the map any more. Refresh to see the current ones.";
export const putInSuperGroup = (me, group, to) => edit(me, (data) => {
  tidyGroups(data);
  const g = data.groups.find((x) => x.name === group);
  if (!g) throw new GitHubError(`That group ${GONE}`, 400);
  const from = superOf(g), name = to && superName(data.groups.filter((x) => x !== g), to);
  if (name) g.superGroup = name; else delete g.superGroup;
  return [name ? `Put ${group} in the super group ${name}` : `Take ${group} out of the super group ${from}`, name];
});
// Without a new name, the super group is removed and its groups stay.
export const renameSuperGroup = (me, from, to) => edit(me, (data) => {
  const inside = data.groups.filter((g) => superOf(g) === from);
  if (!from || !inside.length) throw new GitHubError(`That super group ${GONE}`, 400);
  const name = to && superName(data.groups.filter((g) => !inside.includes(g)), to);
  const joins = data.groups.some((g) => !inside.includes(g) && superOf(g) === name), own = colored(data.superGroups).find((s) => s.name === from);
  if (own && name && !joins) own.name = name; // joining another one gives up the color
  for (const g of inside) if (name) g.superGroup = name; else delete g.superGroup;
  return [name ? `Rename the super group ${from} to ${name}` : `Remove the super group ${from}`, name];
});
export const colorSuperGroup = (me, name, color) => edit(me, (data) => {
  if (!name || !data.groups.some((g) => superOf(g) === name)) throw new GitHubError(`That super group ${GONE}`, 400);
  const others = Array.isArray(data.superGroups) ? data.superGroups : [], own = others.find((s) => isObject(s) && s.name === name);
  if (own) own.color = color; else data.superGroups = [...others, { name, color }];
  return [`Change the color of the super group ${name}`];
});
export const moveSuperGroup = (me, name, [dx, dy], pins) => edit(me, (data) => {
  pin(data, pins);
  const inside = data.groups.filter((g) => superOf(g) === name && isPosition(g.position));
  if (!name || !inside.length) throw new GitHubError(`That super group ${GONE}`, 400);
  for (const g of inside) g.position = [g.position[0] + dx, g.position[1] + dy];
  return [`Move the super group ${name}`];
});
// Gives everything that has no position yet the one it has on screen, so moving one thing never shifts the others.
// but: a project that is moving to another group, so its old place doesn't count.
function pin(data, { groups, projects }, but) {
  tidyGroups(data);
  for (const g of data.groups) if (!isPosition(g.position) && Object.hasOwn(groups, g.name)) g.position = groups[g.name];
  for (const p of data.projects) if (p.id !== but && !isPosition(p.position) && Object.hasOwn(projects, p.id)) p.position = projects[p.id];
}
export const moveOnMap = (me, { group, project, at, pins }) => edit(me, (data) => {
  tidyGroups(data);
  const moved = project ? pick(data, project) : data.groups.find((g) => g.name === group);
  if (!moved) throw new GitHubError("That group isn't on the map any more. Refresh to see the current ones.", 400);
  moved.position = at;
  pin(data, pins);
  return [project ? `Move ${toProject(moved).name}` : `Move the group ${group}`];
});
export const placeAutomatically = (me) => edit(me, (data) => {
  for (const x of [...data.groups, ...data.projects]) delete x.position;
  return ['Place everything automatically'];
});
export const changeSettings = (me, fields) => edit(me, (data) => {
  Object.assign(data.settings, fields);
  return [`Turn ${fields.snap ? 'on' : 'off'} snapping to the grid`];
});
