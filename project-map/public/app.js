import { createChanges } from './changes.js';

const KIND = { code: ['Code', '#2447b5', '#cdd6f0'], electronics: ['Electronics', '#ee8a2e', '#fbe0c8'], build: ['Build', '#a8437f', '#ecd2e1'] };
const STATUS = { moving: 'Moving', waiting: 'Waiting', resting: 'Resting' };
const LISTED = 8;
const $ = (id) => document.getElementById(id);
const state = { loaded: false, connected: null, problem: '', login: '', kind: '', session: false, savedToken: false, signIn: false, hosted: false, home: null, access: null, homes: null, useToken: false, projects: [], at: null, sel: null, last: null, none: false, part: null, group: null, superGroup: null, positions: {}, offsets: {}, supers: {}, colors: {}, trying: null, over: null, renaming: null, expanded: {}, moving: null, filter: 'all', adding: false, changing: false, choosing: false, settings: false, edit: null, serious: null, busy: '', error: '', snap: true, repos: null, attach: '', draft: '', draftKind: '', form: blank() };
const CLOSED = { group: null, superGroup: null, adding: false, changing: false, choosing: false, settings: false }; // what the panel can show instead of the selected project
const changes = createChanges(() => soon());
const view = { k: 1, x: 0, y: 0, W: 0, H: 0, auto: true, ready: false };
function blank() { return { repo: '', name: '', description: '', area: '', kinds: ['code'], idea: false }; }

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
// The same for SVG shapes.
const make = (tag, attrs, ...kids) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };

// Asks before something is removed or lost. Resolves to true only for the button that names the action;
// Cancel, Esc and clicking outside all mean no.
const asking = () => !!document.querySelector('dialog[open]');
function ask({ title, text, yes, danger = false }) {
  if (asking()) return Promise.resolve(false);
  return new Promise((resolve) => {
    const was = document.activeElement, key = was?.dataset?.k;
    // Doesn't wait for the browser's close event, which can come late.
    const done = (sure) => {
      if (!el.isConnected) return;
      el.close(); el.remove();
      // The page may have been drawn again in the meantime.
      (was?.isConnected ? was : key && [...document.querySelectorAll('[data-k]')].find((x) => x.dataset.k === key))?.focus?.({ preventScroll: true });
      resolve(sure);
    };
    const go = h('button', { type: 'button', className: danger ? 'danger' : 'main', onclick: () => done(true) }, yes);
    const el = h('dialog', { oncancel: (e) => { e.preventDefault(); done(false); }, onclose: () => done(false) }, h('h2', { id: 'ask-title' }, title), text && h('p', { id: 'ask-text' }, text),
      h('div', { className: 'group' }, h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'), go));
    el.setAttribute('aria-labelledby', 'ask-title'); if (text) el.setAttribute('aria-describedby', 'ask-text');
    // Only a press that starts outside closes it, not selecting text and letting go out there.
    el.addEventListener('pointerdown', (e) => { const b = el.getBoundingClientRect(); if (e.target === el && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)) { e.preventDefault(); done(false); } });
    document.body.append(el); el.showModal(); go.focus();
  });
}

// Data
async function api(method, path, data) {
  let res;
  try {
    res = await fetch('/api/' + path, { method, headers: data && { 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) });
  } catch { throw new Error("The app isn't running. Start it again, then refresh."); }
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
async function doing(what, fn) {
  if (state.busy) return;
  state.busy = what; if (what !== 'refresh') state.error = ''; render();
  try { await changes.alone(fn); } catch (e) { state.error = e.message; }
  state.busy = ''; render();
}
const refresh = () => doing('refresh', async () => {
  try {
    const r = await api('GET', 'map');
    state.error = r.message || '';
    const { connected, login = '', kind = '', session = false, savedToken = false, signIn, hosted, home = null, access = null } = r;
    Object.assign(state, { connected, login, kind, session, savedToken, signIn, hosted, home, access, problem: r.problem || '', at: r.fetchedAt && new Date(r.fetchedAt) });
    changes.reset(asList(r));
  } catch (e) { if (e.status === 401) state.connected = false; throw e; } finally { state.loaded = true; }
}).then(() => { if (state.connected && !state.home) loadHomes(); });
const current = () => state.projects.find((p) => p.id === state.sel);

// Edits. Each one shows right away and is undone if GitHub doesn't accept it (see changes.js).
const MAP = 'map'; // the entry for the map itself, next to the projects: { id, positions, offsets, supers, colors, snap }
const NO_MAP = { id: MAP, positions: {}, offsets: {}, supers: {}, colors: {}, snap: true };
const asList = (r) => [...(r.projects || []), { ...NO_MAP, ...r.settings }];
const one = (id, fn) => (list) => list.map((p) => p.id === id ? fn(p) : p);
function change(p, fields, what) {
  changes.run({
    keys: [p.id], what, fields, apply: one(p.id, (x) => ({ ...x, ...fields })),
    send: () => api('PATCH', 'projects', { id: p.id, ...fields }),
    settle: (list, r) => one(p.id, (x) => ({ ...x, ...r.fields }))(list),
  });
}
// An idea put down on the map. It has a temporary number below zero until it's saved.
let captured = 0;
function captureIdea(name, area, at, pins) {
  const add = (p) => (list) => [...list.map((x) => x.id === MAP ? pinned({ ...x, offsets: { ...x.offsets, [p.id]: at } }, pins) : x), p];
  const id = --captured, idea = { id, idea: true, unsaved: true, repo: null, url: null, error: null, name, area, description: '', status: 'moving', next: null, touched: null, kinds: ['code'], parts: [{ kind: 'code', open: 0, closed: 0 }], issues: [] };
  if (state.filter !== 'idea') state.filter = 'all';
  view.auto = false;
  changes.run({ keys: [id, MAP], what: `save the idea “${name}”`, apply: add(idea), send: () => api('POST', 'projects', { idea: true, name, area, at, pins: savedOnly(pins) }), settle: (list, r) => add(r.project)(list) });
}
// The idea keeps its name, note, group and place.
function becomeProject(p, kinds) {
  const apply = (fields) => one(p.id, (x) => ({ ...withKinds(x, kinds), ...fields, idea: false }));
  changes.run({ keys: [p.id], what: `turn ${p.name} into a project`, apply: apply({ status: 'moving' }), send: () => api('PATCH', 'projects', { id: p.id, idea: false, kinds }), settle: (list, r) => apply(r.fields)(list) });
  loadRepos();
}
// Issues of a removed category stay on GitHub and count under the project's first category.
function withKinds(x, kinds) {
  const kept = x.parts.filter((y) => kinds.includes(y.kind)), parts = [...kept, ...kinds.filter((k) => !kept.some((y) => y.kind === k)).map((kind) => ({ kind, open: 0, closed: 0 }))];
  for (const y of x.parts) if (!kinds.includes(y.kind)) parts[0] = { ...parts[0], open: parts[0].open + y.open, closed: parts[0].closed + y.closed };
  return { ...x, kinds: parts.map((y) => y.kind), parts, issues: x.issues.map((i) => kinds.includes(i.kind) ? i : { ...i, kind: parts[0].kind }) };
}
// Gives false if the user changed their mind.
async function changeKinds(p, kinds) {
  const gone = p.parts.filter((x) => !kinds.includes(x.kind)), names = (list) => list.map((k) => KIND[k][0]).join(' and '), added = kinds.filter((k) => !p.kinds.includes(k));
  if (!gone.length && !added.length) return true;
  const n = gone.reduce((sum, x) => sum + total(x), 0), after = withKinds(p, kinds);
  if (n && !await ask({ title: `Remove ${names(gone.map((x) => x.kind))} from ${p.name}?`, text: `${n === 1 ? 'Its issue stays' : `Its ${n} issues stay`} on GitHub, and will count as ${KIND[after.kinds[0]][0]} on the map.`, yes: `Remove ${names(gone.map((x) => x.kind))}` })) return false;
  changes.run({
    keys: [p.id], what: `${gone.length ? `remove ${names(gone.map((x) => x.kind))} from` : `add ${names(added)} to`} ${p.name}`, apply: one(p.id, (x) => withKinds(x, kinds)),
    send: () => api('PATCH', 'projects', { id: p.id, kinds }), settle: (list, r) => one(p.id, (x) => r.project || { ...withKinds(x, kinds), ...r.fields })(list),
  });
  return true;
}
function setSnap(snap) {
  changes.run({ keys: [MAP], what: `turn ${snap ? 'on' : 'off'} snapping to the grid`, apply: one(MAP, (m) => ({ ...m, snap })), send: () => api('PATCH', 'settings', { snap }) });
}
const count = (parts, kind, open, closed) => parts.map((x) => x.kind === kind ? { ...x, open: x.open + open, closed: x.closed + closed } : x);
function tick(p, issue, done) {
  const apply = one(p.id, (x) => x.issues.some((i) => i.number === issue.number && i.done !== done)
    ? { ...x, issues: x.issues.map((i) => i.number === issue.number ? { ...i, done } : i), parts: count(x.parts, issue.kind, done ? -1 : 1, done ? 1 : -1) } : x);
  changes.run({
    keys: [p.id], issue: issue.number, what: `${done ? 'close' : 'reopen'} “${issue.title}”`, apply,
    send: () => api('PATCH', 'issues', { id: p.id, number: issue.number, done }),
    settle: (list, r) => r.project ? one(p.id, () => r.project)(list) : apply(list),
  });
}
function renameIssue(p, issue, title) {
  const apply = one(p.id, (x) => ({ ...x, issues: x.issues.map((i) => i.number === issue.number ? { ...i, title } : i) }));
  changes.run({
    keys: [p.id], what: `rename “${issue.title}” to “${title}”`, apply,
    send: () => api('PATCH', 'issues', { id: p.id, number: issue.number, title }),
    settle: (list, r) => r.project ? one(p.id, () => r.project)(list) : apply(list),
  });
}
// Puts an issue where another one is now. The order is kept in the map, because GitHub has none for issues.
function moveIssue(p, number, target) {
  const order = open(p).filter((i) => !i.unsaved).map((i) => i.number), to = order.indexOf(target), from = order.indexOf(number);
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1); order.splice(to, 0, number);
  change(p, { order }, `change the order of the issues in ${p.name}`);
}
let made = 0;
function create(p, title, kind) {
  const add = (issue) => one(p.id, (x) => {
    const parts = x.parts.some((y) => y.kind === kind) ? x.parts : [...x.parts, { kind, open: 0, closed: 0 }];
    return { ...x, kinds: parts.map((y) => y.kind), parts: count(parts, kind, 1, 0), issues: [...x.issues, issue] };
  });
  const temporary = { number: `new${++made}`, title, kind, done: false, unsaved: true };
  changes.run({
    keys: [p.id], what: `create “${title}”`, apply: add(temporary),
    send: () => api('POST', 'issues', { id: p.id, title, kind }),
    settle: (list, r) => r.project ? one(p.id, () => r.project)(list) : add(r.issue)(list),
  });
}
function renameGroup(from, typed) {
  const to = tidyName(typed);
  if (!to || to === from) return;
  const other = state.projects.find((p) => p.area !== from && p.area.toLowerCase() === to.toLowerCase())?.area, name = other || to;
  const inside = state.projects.filter((p) => p.area === from).map((p) => p.id);
  const joins = !!other;
  const move = (area) => (list) => list.map((p) => {
    if (p.id !== MAP) return inside.includes(p.id) ? { ...p, area } : p;
    const { [from]: at, ...others } = p.positions, { [from]: within, ...rest } = p.supers;
    return { ...p, supers: within && !joins ? { ...rest, [area]: within } : rest, positions: at ? { ...others, [area]: others[area] || at } : others, offsets: joins ? forget(p.offsets, inside) : p.offsets };
  });
  state.group = name;
  changes.run({
    keys: inside, all: true, what: `rename the group ${from} to ${name}`, apply: move(name),
    send: () => api('PATCH', 'groups', { group: from, name }), settle: (list, r) => move(r.name)(list),
    failed: () => { if (state.group === name) state.group = from; refresh(); }, // some projects may already have moved
  });
}
// A super group is a name on each of its groups: supers = { group: super group }. colors has the chosen colors: { super group: color }.
const tidyName = (typed) => typed.replace(/[,\s]+/g, ' ').trim();
const superNamed = (name, but) => Object.values(state.supers).find((s) => s !== but && s.toLowerCase() === name.toLowerCase()) || name;
const within = (group, name) => one(MAP, (m) => { const { [group]: _, ...supers } = m.supers; return tidyColors({ ...m, supers: name ? { ...supers, [group]: name } : supers }); });
const tidyColors = (m) => ({ ...m, colors: Object.fromEntries(Object.entries(m.colors).filter(([s]) => Object.values(m.supers).includes(s))) });
function putInSuper(group, typed) {
  const to = tidyName(typed), name = to && superNamed(to, Object.values(state.supers).filter((s) => s === state.supers[group]).length === 1 ? state.supers[group] : null);
  if (name === (state.supers[group] || '')) return render();
  changes.run({ keys: [MAP, 'area ' + group], what: name ? `put ${group} in ${name}` : `take ${group} out of ${state.supers[group]}`, apply: within(group, name), send: () => api('PATCH', 'groups', { group, superGroup: name }), settle: (list, r) => within(group, r.superGroup)(list) });
}
// Without a name, the super group is removed and its groups stay.
function renameSuper(from, typed) {
  const to = tidyName(typed), name = to && superNamed(to, from);
  if (name === from) return;
  const apply = (name) => one(MAP, (m) => {
    const { [from]: color, ...colors } = m.colors, joins = Object.values(m.supers).includes(name);
    return { ...m, colors: color && name && !joins ? { ...colors, [name]: color } : colors, supers: Object.fromEntries(Object.entries(m.supers).map(([g, s]) => [g, s === from ? name : s]).filter(([, s]) => s)) };
  });
  state.superGroup = name || null;
  changes.run({
    keys: [MAP, 'super ' + (name || from)], what: name ? `rename the super group ${from} to ${name}` : `remove the super group ${from}`, apply: apply(name),
    send: () => name ? api('PATCH', 'supergroups', { superGroup: from, name }) : api('DELETE', 'supergroups', { superGroup: from }), settle: (list, r) => apply(r.name)(list),
    failed: () => { if (name && state.superGroup === name) state.superGroup = from; },
  });
}
function colorSuper(name, color) {
  if (color === state.colors[name]) return render();
  changes.run({ keys: [MAP, 'super ' + name], what: `change the color of ${name}`, apply: one(MAP, (m) => ({ ...m, colors: { ...m.colors, [name]: color } })), send: () => api('PATCH', 'supergroups', { superGroup: name, color }) });
}
function moveSuper(name, groups, by, pins) {
  const apply = one(MAP, (m) => { const n = pinned(m, pins); for (const g of groups) if (n.positions[g]) n.positions[g] = n.positions[g].map((v, i) => v + by[i]); return n; });
  changes.run({ keys: [MAP, 'super ' + name], what: `move the super group ${name}`, apply, send: () => api('PATCH', 'positions', { superGroup: name, by, pins: savedOnly(pins) }) });
}
// Places on the map: { groups: { name: [x, y] }, projects: { id: [x, y] } }. A project's place is counted from its group.
// Only the thing that was moved changes. pins hold everything else where it is on screen, unless it has a place already.
const pinned = (m, pins) => ({ ...m, positions: { ...pins.groups, ...m.positions }, offsets: { ...pins.projects, ...m.offsets } });
// For when a group may disappear: without this, the app could move what it placed itself into the free space.
// The projects in these groups are held too, so a stack doesn't close up or make room.
const placesNow = (groups) => Object.keys(state.positions).length ? places(groups) : undefined;
const savedOnly = (pins) => pins && { ...pins, projects: Object.fromEntries(Object.entries(pins.projects).filter(([id]) => id > 0)) }; // ideas still being saved have no number yet
function moveOnMap({ group, project }, at, pins) {
  const name = group ?? state.projects.find((p) => p.id === project)?.name;
  const apply = one(MAP, (m) => { const n = pinned(m, pins); if (group) n.positions[group] = at; else n.offsets[project] = at; return n; });
  changes.run({ keys: [MAP, group ? 'area ' + group : project], what: `move ${group ? 'the group ' : ''}${name}`, apply, send: () => api('PATCH', 'positions', { group, project, at, pins: savedOnly(pins) }) });
}
function placeAutomatically() {
  changes.run({ keys: [MAP], what: 'place everything automatically', apply: one(MAP, (m) => ({ ...m, positions: {}, offsets: {} })), send: () => api('DELETE', 'positions', {}) });
}
const forget = (offsets, ids) => Object.fromEntries(Object.entries(offsets).filter(([id]) => !ids.includes(Number(id))));
function moveProject(p, typed) {
  const to = tidyName(typed);
  if (!to || to === p.area) return render();
  const area = state.projects.find((x) => x.id !== p.id && x.area.toLowerCase() === to.toLowerCase())?.area || to;
  // A project placed by hand stays where it is, and only its line changes. Others join the new group's stack.
  const n = L.nodes.find((x) => x.p.id === p.id), target = L.areas.find((a) => a.name === area);
  const at = state.offsets[p.id] && n && target ? [Math.round(n.x - target.x), Math.round(n.cy - target.cy)] : undefined, pins = at ? places([area, p.area]) : placesNow([area, p.area]);
  if (pins && !at) delete pins.projects[p.id]; // it gives up its old place
  const apply = (area) => (list) => list.map((x) => {
    if (x.id === p.id) return { ...x, area };
    if (x.id !== MAP) return x;
    const m = { ...x, offsets: forget(x.offsets, [p.id]) };
    return pins ? pinned(at ? { ...m, offsets: { ...m.offsets, [p.id]: at } } : m, pins) : m;
  });
  changes.run({ keys: [p.id, MAP], what: `move ${p.name} to ${area}`, apply: apply(area), send: () => api('PATCH', 'projects', { id: p.id, area, at, pins: savedOnly(pins) }), settle: (list, r) => apply(r.fields.area)(list) });
}
const issueCount = (p) => p.parts.reduce((n, x) => n + total(x), 0), issuesStay = (p) => issueCount(p) === 1 ? 'Its issue stays' : `Its ${issueCount(p)} issues stay`;
// Without its own repo it's called deleting.
const removal = (p) => p.idea ? { label: 'Delete idea', title: `Delete the idea ${p.name}?`, text: p.description && 'Its note goes too.', danger: true, what: `delete the idea ${p.name}` }
  : p.repo ? { label: 'Remove from map', title: `Remove ${p.name} from the map?`, text: 'Its repo and issues stay on GitHub.', what: `remove ${p.name} from the map` }
    : { label: 'Delete project', title: `Delete the project ${p.name}?`, text: issueCount(p) ? `${issuesStay(p)} in ${state.home} on GitHub.` : 'It has no issues, so nothing of it is left on GitHub.', danger: true, what: `delete the project ${p.name}` };
async function askToRemove(p) {
  if (!await ask({ ...removal(p), yes: removal(p).label })) return;
  Object.assign(state, { edit: null, sel: null, part: null, none: true }); // selecting the next one would make it easy to delete that too
  removeProject(p);
}
function removeProject(p) {
  const pins = placesNow([p.area]);
  changes.run({ keys: [p.id], what: removal(p).what, apply: (list) => list.filter((x) => x.id !== p.id).map((x) => x.id === MAP ? { ...(pins ? pinned(x, pins) : x), offsets: forget((pins ? pinned(x, pins) : x).offsets, [p.id]) } : x), send: () => api('DELETE', 'projects', { id: p.id, pins: savedOnly(pins) }) });
}
const SAVING = { saving: 'Saving…', saved: 'Saved', failed: 'Not saved' };
const badge = (status) => status && h('span', { className: 'badge ' + status }, SAVING[status]);

const total = (part) => part.open + part.closed;
const share = (part) => total(part) ? part.closed / total(part) : 0;
const overall = (p) => Math.round(100 * p.parts.reduce((n, x) => n + share(x), 0) / p.parts.length);
// Open issues in the order they were put in. New ones come last.
const open = (p) => {
  const at = new Map((p.order || []).map((n, i) => [n, i])), place = (i) => at.get(i.number) ?? Infinity;
  return p.issues.filter((i) => !i.done).sort((a, b) => place(a) === place(b) ? 0 : place(a) - place(b));
};
const next = (p) => open(p).find((i) => i.number === p.next) || open(p)[0];
// Under the project's name: its status if it isn't moving, then its description.
function about(p) {
  if (p.idea) return p.description ? [[p.description, '']] : [];
  if (p.error && p.repo) return [["Can't read issues", 'wait']];
  const text = p.description;
  return [p.status !== 'moving' && [STATUS[p.status], p.status === 'waiting' ? 'wait' : ''], text && [text, p.status === 'moving' ? '' : 'one']].filter(Boolean);
}
// In a part's box: the project's next issue if it belongs to that part, otherwise how many are open.
function partNote(p, part) {
  if (p.error) return '';
  const n = next(p);
  if (n?.kind === part.kind) return (p.status === 'waiting' ? 'Waiting for: ' : 'Next: ') + n.title;
  return part.open ? `${part.open} open` : part.closed ? 'All issues closed' : 'No issues yet';
}
function ago(iso) {
  if (!iso) return '';
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 864e5));
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  return 'Last activity ' + (days < 14 ? f.format(-days, 'day') : days < 60 ? f.format(-Math.round(days / 7), 'week') : days < 730 ? f.format(-Math.round(days / 30), 'month') : f.format(-Math.round(days / 365), 'year'));
}

// Map
const bar = (x) => { const [, on, off] = KIND[x.kind], v = Math.round(share(x) * 100); return `linear-gradient(90deg, ${on} ${v}%, ${off} ${v}%)`; };
function ring(p) {
  const n = p.parts.length, gap = n > 1 ? 8 : 0, size = 360 / n;
  return `conic-gradient(${p.parts.map((x, i) => {
    const [, on, off] = KIND[x.kind], a = i * size, b = a + size - gap, m = a + (b - a) * share(x);
    return `${on} ${a}deg ${m}deg, ${off} ${m}deg ${b}deg` + (gap ? `, #fff ${b}deg ${a + size}deg` : '');
  }).join(', ')})`;
}
const curve = (x1, y1, x2, y2) => { const m = (x1 + x2) / 2; return `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}`; };
// Where everything goes. Groups and projects are placed by their middle. Until a project has been dragged,
// a group's projects are stacked beside it, away from the middle of the map (0, 0), which itself isn't shown.
const GRID = 40, ROOM = 92, TWIG = 92, GAP = 36, NEAR = 120, BESIDE = 223;
const areaBox = (x, y) => [x - 64, y - 26, x + 64, y + 26], nodeBox = (x, y) => [x - 116, y - 46, x + 116, y + 46];
const overlap = (a, b, dx = 0, dy = 0) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + dx) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + dy);
const outward = (x) => x < 0 ? -1 : 1;
function layout() {
  const placed = state.moving || { groups: state.positions, projects: state.offsets };
  const groups = [...Map.groupBy(state.projects, (p) => p.area)].map(([name, items]) => ({ name, items, byHand: items.some((p) => placed.projects[p.id]) }));
  const boxes = [], nodes = [];
  // Projects with a place, or the whole stack if nobody touched it.
  const spots = (g, x, y) => g.items.flatMap((p, i) => {
    const at = g.byHand ? placed.projects[p.id] : [outward(x) * BESIDE, (i - (g.items.length - 1) / 2) * ROOM];
    return at ? [{ p, g, x: x + at[0], cy: y + at[1] }] : [];
  });
  const put = (g, x, y) => { Object.assign(g, { x, y }); const own = spots(g, x, y); nodes.push(...own); boxes.push(areaBox(x, y), ...own.map((n) => nodeBox(n.x, n.cy))); };

  const fixed = groups.filter((g) => placed.groups[g.name]), rest = groups.filter((g) => !fixed.includes(g));
  for (const g of fixed) put(g, ...placed.groups[g.name]);
  if (!fixed.length) { spread(rest); for (const g of rest) put(g, g.x, g.y); }
  // Newcomers go to the free spot nearest the middle, so nothing else has to move.
  else for (const g of rest) {
    const free = (x, y) => [areaBox(x, y), ...spots(g, x, y).map((n) => nodeBox(n.x, n.cy))].every((a) => boxes.every((b) => !overlap(a, b, GAP, GAP)));
    put(g, ...around(free));
  }
  for (const g of groups) if (g.byHand) for (const p of g.items) if (!placed.projects[p.id]) {
    const [x, y] = nearest([outward(g.x) * BESIDE], (dx, dy) => boxes.every((b) => !overlap(nodeBox(g.x + dx, g.y + dy), b, 10)));
    nodes.push({ p, g, x: g.x + x, cy: g.y + y }); boxes.push(nodeBox(g.x + x, g.y + y));
  }

  const edge = (i, pick) => boxes.length ? pick(...boxes.map((b) => b[i])) : 0;
  const out = { areas: groups.map((g) => ({ name: g.name, x: g.x, cy: g.y })), nodes, twigs: [], left: edge(0, Math.min), top: edge(1, Math.min), right: edge(2, Math.max), bottom: edge(3, Math.max) };
  // The parts sit beside the project, so they never push anything. Near the top or bottom they shift to stay inside the map.
  const on = nodes.find((n) => n.p.id === state.sel);
  if (on) {
    const parts = on.p.idea ? [] : on.p.parts, half = parts.length * TWIG / 2, low = out.top + half, high = out.bottom - half;
    const mid = low > high ? on.cy : Math.min(high, Math.max(low, on.cy));
    // Away from the group, unless that covers more than the other side does.
    const away = Math.abs(on.x - on.g.x) > 64 ? outward(on.x - on.g.x) : outward(on.x);
    const covers = (side) => { const x = on.x + side * 251; return boxes.reduce((n, b) => n + overlap([x - 95, mid - half, x + 95, mid + half], b), 0); };
    on.side = covers(-away) < covers(away) ? -away : away;
    parts.forEach((part, i) => out.twigs.push({ part, side: on.side, x: on.x, from: on.cy, cy: mid + (i - (parts.length - 1) / 2) * TWIG }));
  }
  out.supers = [...Map.groupBy(groups.filter((g) => state.supers[g.name]), (g) => state.supers[g.name])].map(([name, inside], i) => ({
    name, groups: inside.map((g) => g.name), color: (state.trying?.name === name && state.trying.color) || state.colors[name] || TINTS[i % TINTS.length][0],
    ...oval([...inside.map((g) => areaBox(g.x, g.y)), ...nodes.filter((n) => inside.includes(n.g)).map((n) => nodeBox(n.x, n.cy))]),
  }));
  // The name sits on the edge of the oval, at the first spot where it covers nothing. It stays there during a drag.
  for (const o of out.supers) {
    const half = Math.min(300, o.name.length * 10 + 40) / 2, at = (turn) => [o.x + Math.sin(turn) * (o.rx - 6), o.y - Math.cos(turn) * (o.ry - 6)];
    const covers = (turn) => { const [x, y] = at(turn); return boxes.reduce((n, b) => n + overlap([x - half, y - 20, x + half, y + 20], b, 6, 6), 0); };
    if (!state.moving || !turns.has(o.name)) turns.set(o.name, TURNS.reduce((best, t) => covers(t) < covers(best) ? t : best));
    o.label = at(turns.get(o.name));
  }
  for (const o of out.supers) Object.assign(out, { left: Math.min(out.left, o.x - o.rx), right: Math.max(out.right, o.x + o.rx), top: Math.min(out.top, o.y - o.ry - 22), bottom: Math.max(out.bottom, o.y + o.ry + 22) });
  return out;
}
// The smallest upright oval around some boxes, with a little room.
const TURNS = [0, -0.35, 0.35, -0.7, 0.7, Math.PI, -1.05, 1.05, Math.PI - 0.5, Math.PI + 0.5], turns = new Map(); // around the oval from the top, best first
// Without a chosen color, super groups get these in turn.
const TINTS = [['#ffe08a', 'Yellow'], ['#8fd3ff', 'Blue'], ['#cbb2ff', 'Purple'], ['#a4f0b8', 'Green'], ['#ffab99', 'Coral'], ['#8ff0e6', 'Turquoise'], ['#ffa8d5', 'Pink'], ['#e6ebe8', 'White']];
// Dark or white text, whichever is easier to read on a color.
function textOn(color) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? '#17211e' : '#fff';
}
function oval(boxes) {
  const edge = (i, pick) => pick(...boxes.map((b) => b[i])), l = edge(0, Math.min), t = edge(1, Math.min), r = edge(2, Math.max), b = edge(3, Math.max), x = (l + r) / 2, y = (t + b) / 2;
  let best;
  for (let n = -8; n <= 8; n++) {
    const wide = (r - l) / (b - t) * 1.15 ** n, ry = Math.max(...boxes.flatMap((c) => [c[0], c[2]].flatMap((p) => [c[1], c[3]].map((q) => Math.hypot((p - x) / wide, q - y)))));
    if (!best || ry * ry * wide < best.ry * best.rx) best = { x, y, rx: ry * wide, ry };
  }
  return { x, y, rx: best.rx + 28, ry: best.ry + 28 };
}
// Until something has been dragged, the groups are stacked evenly on both sides.
function spread(groups) {
  const sides = { '-1': [], 1: [] }, load = { '-1': 0, 1: 0 };
  // Groups in the same super group stay together, with room for its oval.
  for (const [unit, inside] of Map.groupBy(groups, (g) => state.supers[g.name] ? 'super ' + state.supers[g.name] : g)) {
    const s = load[1] < load[-1] ? 1 : -1;
    for (const g of inside) { g.unit = unit; sides[s].push(g); load[s] += g.items.length; }
  }
  const near = groups.some((g) => state.supers[g.name]) ? NEAR + 80 : NEAR;
  const gap = (g, before) => !before ? 0 : g.unit !== before.unit && (typeof g.unit === 'string' || typeof before.unit === 'string') ? GAP + 160 : GAP;
  for (const side of [-1, 1]) {
    const gaps = sides[side].map((g, i, all) => gap(g, all[i - 1]));
    let y = -(load[side] * ROOM + gaps.reduce((a, b) => a + b, 0)) / 2;
    sides[side].forEach((g, i) => { const tall = g.items.length * ROOM; y += gaps[i]; g.x = side * near; g.y = y + tall / 2; y += tall; });
  }
}
function nearest(xs, free) {
  for (let y = 0; ; y += GRID / 2) for (const at of [y, -y]) for (const x of xs) if (free(x, at)) return [x, at];
}
// The same in all directions, square by square outward.
function around(free) {
  for (let r = 0; ; r += GRID) {
    const spots = [];
    for (let n = -r; n <= r; n += GRID) spots.push([n, -r], [n, r], [-r, n], [r, n]);
    const spot = spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b)).find(([x, y]) => free(x, y));
    if (spot) return spot;
  }
}
// Every group's place, and those of the projects in groups that are arranged by hand, or are about to be.
function places(arranged = []) {
  const byHand = new Set([...arranged, ...L.nodes.filter((n) => state.offsets[n.p.id]).map((n) => n.g.name)]);
  return {
    groups: Object.fromEntries(L.areas.map((a) => [a.name, [Math.round(a.x), Math.round(a.cy)]])),
    projects: Object.fromEntries(L.nodes.filter((n) => byHand.has(n.g.name)).map((n) => [n.p.id, [Math.round(n.x) - Math.round(n.g.x), Math.round(n.cy) - Math.round(n.g.y)]])),
  };
}
let L = layout();
const px = (n) => n + 'px';

// The view only changes when the user moves it, or to bring a selected project on screen.
let capture = null; // the field for a new idea on the map: { follow(), done(save) }
const PARTS = 230; // room for the parts beside a project
function fit() {
  const W = $('map').clientWidth, H = $('map').clientHeight;
  const x0 = L.left - PARTS, x1 = L.right + PARTS;
  const k = Math.max(0.72, Math.min(1.1, (W - 48) / (x1 - x0), (H - 150) / (L.bottom - L.top)));
  Object.assign(view, { k, x: W / 2 - (x0 + x1) / 2 * k, y: H / 2 - (L.top + L.bottom) / 2 * k, W, H, auto: true });
  reveal();
}
function reveal() {
  const n = L.nodes.find((x) => x.p.id === state.sel);
  if (!n) return;
  const shift = (from, to, at, size) => {
    const a = from * view.k + at, b = to * view.k + at;
    return b - a > size - 48 ? size / 2 - (a + b) / 2 : a < 24 ? 24 - a : b > size - 24 ? size - 24 - b : 0;
  };
  const ends = [n.x - n.side * 116, n.x + n.side * (L.twigs.length ? 346 : 116)].sort((a, b) => a - b), ys = [n.cy - 46, n.cy + 46, ...L.twigs.flatMap((t) => [t.cy - 40, t.cy + 40])];
  view.x += shift(...ends, view.x, $('map').clientWidth); view.y += shift(Math.min(...ys), Math.max(...ys), view.y, $('map').clientHeight);
}
// The point (cx, cy) stays where it is on screen: the middle for the buttons, the fingers for a pinch.
function zoom(by, cx = view.W / 2, cy = view.H / 2) {
  const k = Math.min(2.2, Math.max(0.3, view.k * by));
  Object.assign(view, { x: cx - (cx - view.x) * k / view.k, y: cy - (cy - view.y) * k / view.k, k, auto: false }); place();
}
function resized() {
  const W = $('map').clientWidth, H = $('map').clientHeight;
  if (view.auto) fit(); else Object.assign(view, { x: view.x + (W - view.W) / 2, y: view.y + (H - view.H) / 2, W, H });
  place();
}
function place() {
  const { x, y, k } = view;
  $('world').style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  // The grid belongs to the map: a line crosses its middle, and it moves and zooms along.
  capture?.follow();
  $('map').style.backgroundPosition = `${x}px ${y}px`; $('map').style.backgroundSize = `${GRID * k}px ${GRID * k}px`;
}
// From a group to a project: side to side if there's room between them, otherwise top to bottom.
function branch(a, n) {
  const h = outward(n.x - a.x), v = n.cy < a.cy ? -1 : 1, x1 = a.x + h * 64, x2 = n.x - h * 116, y1 = a.cy + v * 26, y2 = n.cy - v * 36;
  if ((x2 - x1) * h >= 20) return curve(x1, a.cy, x2, n.cy);
  if ((y2 - y1) * v <= 0) return '';
  const m = (y1 + y2) / 2;
  return `M${a.x} ${y1}C${a.x} ${m} ${n.x} ${m} ${n.x} ${y2}`;
}
function drawMap() {
  L = layout();
  const sel = current(), line = { dim: '', plain: '', hot: '' };
  const shown = (p) => state.filter === 'all' || filed(p) === state.filter;
  for (const n of L.nodes) {
    const a = L.areas.find((x) => x.name === n.p.area);
    line[n.p === sel ? 'hot' : shown(n.p) ? 'plain' : 'dim'] += branch(a, n);
  }
  for (const t of L.twigs) line.hot += curve(t.x + t.side * 116, t.from, t.x + t.side * 156, t.cy);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('width', 1); svg.setAttribute('height', 1);
  for (const [d, color, w] of [[line.dim, '#50786f', 2], [line.plain, '#b9d3cb', 3], [line.hot, '#ffc933', 4]]) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d); path.setAttribute('stroke', color); path.setAttribute('stroke-width', w); svg.append(path);
  }
  // Behind everything: a soft oval around each super group, the largest at the back.
  const back = svg.cloneNode();
  [...L.supers].sort((a, b) => b.rx * b.ry - a.rx * a.ry).forEach((o, i) => back.append(
    make('radialGradient', { id: 'oval' + i }, ...[[0, 0.07], [0.7, 0.17], [0.93, 0.34], [1, 0]].map(([offset, opacity]) => make('stop', { offset, 'stop-color': o.color, 'stop-opacity': o.name === state.over ? Math.min(1, opacity * 2.2) : opacity }))),
    make('ellipse', { cx: o.x, cy: o.y, rx: o.rx, ry: o.ry, fill: `url(#oval${i})` })));
  $('world').replaceChildren(back, svg,
    ...L.areas.map((a) => h('button', {
      type: 'button', className: 'area', 'data-k': 'area ' + a.name, 'aria-pressed': String(state.group === a.name), 'aria-label': `Edit group ${a.name}`, title: 'Click to edit, drag to move', style: { left: px(a.x - 64), top: px(a.cy - 26) },
      onclick: () => { Object.assign(state, CLOSED, { group: a.name, sel: null, part: null, none: true }); render(); $('panel').querySelector('input').select(); },
    }, a.name)),
    ...L.areas.map((a) => [a, changes.status('area ' + a.name)]).filter(([, s]) => s).map(([a, s]) => h('div', { className: 'badge ' + s, style: { left: px(a.x + 8), top: px(a.cy - 38) } }, SAVING[s])),
    ...L.nodes.map(({ p, x, cy }) => h('button', {
      type: 'button', className: `node ${filed(p)}${shown(p) || p === sel ? '' : ' dim'}`, 'data-k': 'node ' + p.id, 'aria-pressed': String(p === sel), title: 'Click to open, drag to move',
      'aria-label': `${p.idea ? 'Idea: ' : ''}${p.name}, ${p.idea ? '' : overall(p) + ' percent, '}${about(p).map(([t]) => t).join(', ')}`, style: { left: px(x - 116), top: px(cy - 36) },
      onclick: () => { if (p.unsaved) return; Object.assign(state, CLOSED, { sel: p.id, part: null }, p.id !== state.last && { edit: null, attach: '', draft: '', draftKind: '' }); render(); reveal(); place(); if (!p.repo && !p.idea) loadRepos(); },
    }, !p.idea && h('span', { className: 'ring', style: { background: ring(p) } }, h('b', null, overall(p))),
      h('span', { className: 'words' }, h('b', null, p.name), about(p).map(([text, className]) => h('span', { className }, text))), badge(changes.status(p.id)))),
    ...L.twigs.map((t) => h('button', { type: 'button', className: 'twig', 'data-k': 'part ' + t.part.kind, 'aria-pressed': String(!state.group && !state.adding && !state.settings && state.part === t.part.kind), title: `Add an issue to ${KIND[t.part.kind][0]}`, onclick: () => startIssue(t.part.kind), style: { left: px(t.x + (t.side > 0 ? 156 : -346)), top: px(t.cy - 40) } },
      h('span', null, h('span', null, KIND[t.part.kind][0]), h('span', null, Math.round(share(t.part) * 100) + '%')), h('div', { className: `note${sel.status === 'waiting' && next(sel)?.kind === t.part.kind ? ' wait' : ''}` }, partNote(sel, t.part)), h('div', { className: 'bar', style: { background: bar(t.part) } }))),
    ...L.supers.map((o) => h('button', {
      type: 'button', className: `super${o.name === state.over ? ' over' : ''}`, 'data-k': 'super ' + o.name, 'aria-pressed': String(state.superGroup === o.name), 'aria-label': `Edit super group ${o.name}`, title: 'Click to edit, drag to move all its groups', style: { left: px(o.label[0]), top: px(o.label[1]), background: o.color, color: textOn(o.color) },
      onclick: () => { Object.assign(state, CLOSED, { superGroup: o.name, sel: null, part: null, none: true }); render(); $('panel').querySelector('input').select(); },
    }, o.name, badge(changes.status('super ' + o.name)))));
  place();
}

// Header and panel
const filed = (p) => p.idea ? 'idea' : p.status;
const submit = (fn) => (e) => { e.preventDefault(); fn(); };
function drawTop() {
  const ideas = state.projects.filter((p) => p.idea).length;
  if (!ideas && state.filter === 'idea') state.filter = 'all';
  const tab = (id, label, n) => h('button', { type: 'button', 'data-k': 'filter ' + id, 'aria-pressed': String(state.filter === id), onclick: () => { state.filter = id; render(); } }, `${label} ${n}`);
  $('top').replaceChildren(h('h1', null, 'Progress Map'), ...(state.connected && state.home ? [
    h('div', { className: 'group', role: 'group', 'aria-label': 'Show by status' }, tab('all', 'All', state.projects.length),
      Object.entries(STATUS).map(([id, label]) => tab(id, label, state.projects.filter((p) => filed(p) === id).length)), ideas > 0 && tab('idea', 'Ideas', ideas)),
    h('div', { className: 'end' },
      h('span', { className: 'soft small', role: 'status' }, state.busy === 'refresh' ? 'Reading GitHub…' : SAVING[changes.overall()] || (state.at ? 'Updated ' + state.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')),
      h('button', { type: 'button', 'data-k': 'refresh', disabled: !!state.busy, onclick: () => refresh() }, 'Refresh'),
      h('button', { type: 'button', 'data-k': 'settings', 'aria-pressed': String(state.settings), onclick: () => { const settings = !state.settings; Object.assign(state, CLOSED, { settings }); render(); if (settings) $('panel').querySelector('input:checked, button').focus(); } }, 'Settings'),
      h('button', { type: 'button', 'data-k': 'add', className: 'add', onclick: () => startAdding() }, 'Add')),
  ] : []));
  const message = (text, ...buttons) => h('div', null, h('span', null, text), h('div', { className: 'group' }, buttons));
  const notices = [
    ...(state.error ? [message(state.error, h('button', { type: 'button', onclick: () => { state.error = ''; render(); } }, 'Dismiss'))] : []),
    ...changes.failures().map((f) => message(`Couldn't ${f.change.what}, so the change was undone. ${f.message}`,
      h('button', { type: 'button', onclick: () => changes.retry(f) }, 'Try again'), h('button', { type: 'button', onclick: () => changes.dismiss(f) }, 'Dismiss'))),
  ];
  // Only touch it when it differs, so screen readers don't repeat it.
  if ($('notice').textContent !== notices.map((n) => n.textContent).join('') || !notices.length) $('notice').replaceChildren(...notices);
}
// From a part on the map: its issue form.
function startIssue(kind) {
  Object.assign(state, CLOSED, { part: kind, edit: null }); render();
  $('panel').querySelector('[data-k=draft]')?.focus();
}
// From a group, the project starts in that group, and Cancel goes back to it.
let suggested = '';
function startAdding(group = '') {
  if (group || state.form.area === suggested) state.form.area = group;
  suggested = group;
  Object.assign(state, CLOSED, { adding: true, group: group || null }); render();
  $('panel').querySelector('input').focus();
  loadRepos();
}
async function loadRepos() {
  state.repos = null;
  try { state.repos = (await api('GET', 'repos')).repos; } catch (e) { state.repos = []; state.error = e.message; }
  soon();
}
// Why GitHub sent someone back without signing them in. The server puts the reason after the #.
const SIGN_IN_FAILED = { denied: 'You cancelled signing in on GitHub.', expired: 'That sign-in took too long or was started in another browser. Try again.', failed: "GitHub didn't complete the sign-in. Try again in a moment.", 'not-allowed': "That GitHub account isn't allowed to use this map." };
const plain = (label, key, onclick) => h('button', { type: 'button', className: 'plain small', 'data-k': key, onclick }, label);
function connectForm() {
  const token = state.changing || !state.signIn || state.useToken;
  return h('div', { className: 'stack' },
    h('h2', null, !state.changing ? 'Connect to GitHub' : state.kind === 'token' || state.savedToken ? 'Change token' : 'Add a backup token'),
    !state.changing && state.signIn && h('div', null, 'Your projects and progress come from GitHub. The map can only use the repos you give it.'),
    !state.changing && state.signIn && h('div', { className: 'group' }, h('a', { className: 'button main', href: '/auth/github', 'data-k': 'sign in' }, 'Sign in with GitHub')),
    !state.changing && state.signIn && !token && h('div', null, plain('Use a token instead', 'use token', () => { state.useToken = true; render(); $('panel').querySelector('input').focus(); })),
    token && tokenForm());
}
function tokenForm() {
  let input;
  const kept = state.session && !state.hosted ? "It's used when you're not signed in." : 'The current token stays in use until GitHub accepts the new one.';
  return h('form', { className: 'stack', onsubmit: submit(() => { const token = input.value; let ok = false; doing('connect', async () => { await api('POST', 'token', { token }); ok = true; Object.assign(state, { changing: false, useToken: false }); }).then(() => ok && refresh()); }) },
    state.changing ? h('div', null, kept + ' Your map is kept.') : state.signIn && h('h3', null, 'Use a token instead'),
    h('ol', null,
      h('li', null, h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noreferrer' }, 'Create a fine-grained token'), ' on GitHub.'),
      h('li', null, 'Under Repository access, choose the repos you want on the map, and a private one to keep the map in.'),
      h('li', null, 'Under Permissions, add Issues and Contents, both with Read and write.'),
      h('li', null, 'Paste the token here.')),
    h('label', { className: 'field' }, 'Token', input = h('input', { type: 'password', required: true, autocomplete: 'off', 'data-k': 'token' })),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy }, state.busy === 'connect' ? 'Checking…' : state.changing ? 'Use this token' : 'Connect'),
      (state.changing || state.signIn) && h('button', { type: 'button', onclick: () => { state.changing = state.useToken = false; render(); } }, 'Cancel')),
    h('div', { className: 'soft small' }, state.hosted ? 'The token is encrypted on the server, used only for this browser, and only sent to GitHub.' : 'The token is saved on this computer and only sent to GitHub.'));
}
async function loadHomes() {
  state.homes = null; render();
  try { state.homes = (await api('GET', 'homes')).repos; } catch (e) { state.homes = []; state.error = e.message; }
  soon();
}
const giveAccess = () => state.access && h('a', { className: 'small', href: state.access, target: '_blank', rel: 'noreferrer' }, 'Choose which repos the app can use');
// Which private repo the map is kept in: the first thing to choose, and in the settings after that.
let picked = '', copy = true;
function homeForm() {
  const repos = (state.homes || []).filter((r) => r !== state.home), first = !state.home;
  if (!repos.includes(picked)) picked = '';
  return h('form', { className: 'stack', onsubmit: submit(() => { let ok = false; doing('home', async () => { await api('PUT', 'home', { repo: picked, copy: !first && copy }); ok = true; Object.assign(state, CLOSED, { sel: null, none: false }); view.ready = false; }).then(() => ok && refresh()); }) },
    h('h2', null, first ? 'Where should your map be kept?' : 'Keep the map in another repo'),
    h('div', null, 'The map is one file, map.json, in a private repo of yours. Every change is a commit there. If the repo already has a map, that one is opened.'),
    !state.homes ? h('div', { className: 'soft' }, 'Loading your private repos…')
      : repos.length ? h('label', { className: 'field' }, 'Private repo', h('select', { required: true, 'data-k': 'home', onchange: (e) => { picked = e.target.value; render(); } }, h('option', { value: '', selected: !picked }, 'Choose a repo'), repos.map((r) => h('option', { value: r, selected: r === picked }, r))))
        : h('div', null, `The app can't use any ${first ? '' : 'other '}private repos yet. Create one, and give the app access to it.`),
    !first && h('label', { className: 'check' }, h('input', { type: 'checkbox', 'data-k': 'copy', checked: copy, style: { accentColor: 'var(--mat)' }, onchange: (e) => { copy = e.target.checked; } }), h('span', null, 'Copy this map there', h('span', { className: 'soft small hint' }, `Unless the repo already has one. The file in ${state.home} is left as it is.${state.projects.some((p) => !p.repo && !p.idea && issueCount(p)) ? " Issues of projects without their own repo stay there too, so you won't see them in the new map." : ''}`))),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy || !picked }, state.busy === 'home' ? 'Opening…' : 'Use this repo'),
      !first && h('button', { type: 'button', onclick: () => { state.choosing = false; render(); } }, 'Cancel')),
    h('div', { className: 'part' }, h('a', { className: 'small', href: 'https://github.com/new?visibility=private', target: '_blank', rel: 'noreferrer' }, 'Create a private repo on GitHub'), giveAccess(),
      h('div', null, plain('Look for repos again', 'homes again', () => loadHomes())), first && h('div', null, plain(leaving().label, 'leave', leave))));
}
const repoField = (label, hint, input) => h('div', { className: 'part' },
  h('label', { className: 'field' }, label, h('span', { className: 'soft small' }, hint, ' ', state.repos ? `${state.repos.length} ${state.repos.length === 1 ? 'repo' : 'repos'} to choose from.` : 'Loading your repos…'), input),
  h('datalist', { id: 'repos' }, (state.repos || []).map((r) => h('option', { value: r }))),
  h('a', { className: 'small', href: 'https://github.com/new', target: '_blank', rel: 'noreferrer' }, 'Create a repo on GitHub'), giveAccess());
function attachForm(p) {
  return h('form', { className: 'part', onsubmit: submit(async () => {
    if (issueCount(p) && !await ask({ title: `Attach ${state.attach.trim()}?`, text: `${issuesStay(p)} in ${state.home}. The app can't move them yet, so you won't see them on the map any more.`, yes: 'Attach repo' })) return;
    doing('attach', async () => {
      const { project } = await api('POST', 'projects/repo', { id: p.id, repo: state.attach });
      changes.replace(project); state.attach = '';
    });
  }) },
    repoField('Attach a GitHub repo', 'Optional. New issues go there instead.', h('input', { required: true, placeholder: 'owner/name', list: 'repos', autocomplete: 'off', value: state.attach, 'data-k': 'attach', oninput: (e) => { state.attach = e.target.value; } })),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy }, state.busy === 'attach' ? 'Attaching…' : 'Attach repo')));
}
function addProject(f) {
  return doing('add', async () => {
    const { project } = await api('POST', 'projects', f);
    changes.add(project);
    Object.assign(state, { ...CLOSED, sel: project.id, part: null, filter: 'all', form: { ...blank(), idea: f.idea }, draft: '', draftKind: '' });
    render(); reveal(); place();
    if (!project.repo && !project.idea) loadRepos();
  });
}
function addForm() {
  const f = state.form, areas = [...new Set(state.projects.map((p) => p.area))];
  const text = (key, props) => h('input', { value: f[key], 'data-k': 'form ' + key, oninput: (e) => { f[key] = e.target.value; }, ...props });
  const main = Object.keys(KIND).find((k) => f.kinds.includes(k));
  const name = text('name', { placeholder: f.repo.trim() ? 'Same as the repo' : '', required: !f.repo.trim(), maxLength: 80 });
  const kind = (idea, label) => h('button', { type: 'button', 'data-k': 'add ' + label, 'aria-pressed': String(f.idea === idea), onclick: () => { f.idea = idea; render(); $('panel').querySelector('input').focus(); } }, label);
  const top = [h('h2', null, 'Add to the map'), h('div', { className: 'group', role: 'group', 'aria-label': 'What to add' }, kind(false, 'Project'), kind(true, 'Idea'))];
  const groups = h('datalist', { id: 'areas' }, areas.map((a) => h('option', { value: a })));
  const cancel = h('button', { type: 'button', onclick: () => { state.adding = false; render(); } }, 'Cancel');
  if (f.idea) return h('form', { className: 'stack', onsubmit: submit(() => addProject(f)) }, ...top,
    h('label', { className: 'field' }, 'Idea', text('name', { required: true, maxLength: 80, autocomplete: 'off' })),
    noteField(f.description, (e) => { f.description = e.target.value; }),
    h('label', { className: 'field' }, 'Group on the map', text('area', { placeholder: 'Ideas', list: 'areas', autocomplete: 'off', maxLength: 40 })), groups,
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy }, state.busy === 'add' ? 'Adding…' : 'Add idea'), cancel));
  return h('form', { className: 'stack', onsubmit: submit(() => addProject(f)) }, ...top,
    repoField('GitHub repo', `Optional. Without one, its issues are kept in ${state.home}. You can attach one later.`, text('repo', { placeholder: 'owner/name', list: 'repos', autocomplete: 'off', oninput: (e) => { f.repo = e.target.value; name.required = !f.repo.trim(); name.placeholder = f.repo.trim() ? 'Same as the repo' : ''; } })),
    h('label', { className: 'field' }, 'Name', name),
    descriptionField("Leave it empty to show the repo's own.", f.description, (e) => { f.description = e.target.value; }),
    h('label', { className: 'field' }, 'Group on the map', text('area', { required: true, placeholder: 'Such as House or Workshop', list: 'areas', autocomplete: 'off', maxLength: 40 })),
    groups,
    kindChoice(f, main ? `Issues without a category label count as ${KIND[main][0]}.` : 'Choose at least one.'),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy || !main }, state.busy === 'add' ? 'Adding…' : 'Add project'), cancel));
}
const snapHint = () => state.snap ? 'They snap to the grid, unless you hold Shift.' : 'Hold Shift to snap to the grid.';
function settingsForm() {
  const placed = Object.keys(state.positions).length > 0;
  return h('div', { className: 'stack' },
    h('div', { className: 'title' }, h('h2', null, 'Map settings'), h('button', { type: 'button', 'data-k': 'close settings', onclick: () => { state.settings = false; render(); } }, 'Close')),
    // Without a readable map there's nothing to set, but the token can still be the way to fix it.
    !state.problem && [
      h('div', { className: 'part' }, h('h3', null, 'Moving things on the map'),
        h('label', { className: 'check' }, h('input', { type: 'checkbox', 'data-k': 'snap', checked: state.snap, style: { accentColor: 'var(--mat)' }, onchange: (e) => setSnap(e.target.checked) }),
          h('span', null, 'Snap to the grid', h('span', { className: 'soft small hint' }, state.snap ? 'Hold Shift while dragging to place freely.' : 'Hold Shift while dragging to snap.'))),
        placed && h('div', { className: 'group' }, h('button', { type: 'button', 'data-k': 'automatic', onclick: async () => {
          if (!await ask({ title: 'Place everything automatically?', text: 'The app places all groups and projects again, and the places you chose are lost.', yes: 'Place everything', danger: true })) return;
          placeAutomatically(); render(); fit(); place();
        } }, 'Place everything automatically')),
        !placed && h('div', { className: 'soft small' }, "You haven't moved anything yet, so the app places everything."))],
    h('div', { className: 'part' }, h('h3', null, 'Where the map is kept'),
      h('div', null, 'In map.json in your private repo ', h('a', { href: `https://github.com/${state.home}`, target: '_blank', rel: 'noreferrer' }, state.home), '. Issues of projects without their own repo are there too.'),
      h('div', { className: 'group' }, h('button', { type: 'button', 'data-k': 'choose home', onclick: () => { state.choosing = true; loadHomes(); } }, 'Choose another repo'))),
    h('div', { className: 'part' }, h('h3', null, 'GitHub'),
      h('div', null, state.kind === 'github' ? `Signed in as ${state.login}.` : `Connected as ${state.login} with a token.${state.hosted ? '' : " It's saved on this computer only."}`), giveAccess(),
      h('div', { className: 'group' },
        state.kind !== 'github' && state.signIn && h('a', { className: 'button', href: '/auth/github', 'data-k': 'sign in' }, 'Sign in with GitHub'),
        state.kind !== 'github' && changeToken('Change token'), h('button', { type: 'button', 'data-k': 'leave', onclick: leave }, leaving().label))),
    state.kind === 'github' && !state.hosted && h('div', { className: 'part' }, h('h3', null, 'Backup token'),
      h('div', null, state.savedToken ? "Saved on this computer. It's used when you're not signed in." : "None. If you add one, the map still works when you're not signed in."),
      h('div', { className: 'group' }, changeToken(state.savedToken ? 'Change token' : 'Add a token'),
        state.savedToken && h('button', { type: 'button', 'data-k': 'drop token', onclick: async () => { if (await ask({ title: 'Delete the backup token?', text: "It's deleted from this computer, and the map only works when you're signed in.", yes: 'Delete token', danger: true })) doing('drop', async () => { await api('DELETE', 'token', { saved: true }); state.savedToken = false; }); } }, 'Delete token'))));
}
const changeToken = (label) => h('button', { type: 'button', 'data-k': 'change token', onclick: () => { state.changing = true; render(); $('panel').querySelector('input').focus(); } }, label);
const leaving = () => state.session
  ? { label: 'Sign out', title: 'Sign out in this browser?', text: `Your map is kept.${state.savedToken ? ' After this, the app uses the backup token on this computer.' : ''}` }
  : { label: 'Disconnect', title: 'Disconnect from GitHub?', text: 'The saved token is deleted from this computer. Your map is kept.', danger: true };
async function leave() {
  let ok = false;
  if (await ask({ ...leaving(), yes: leaving().label })) doing('leave', async () => { await api('DELETE', 'token', {}); ok = true; changes.reset([]); Object.assign(state, CLOSED, { connected: false, home: null, sel: null, none: false }); view.ready = false; }).then(() => ok && refresh());
}
function groupForm(name) {
  let input;
  const inside = state.projects.filter((p) => p.area === name && !p.unsaved);
  const close = () => { state.group = null; render(); };
  return h('div', { className: 'stack' },
    h('form', { className: 'stack', onsubmit: submit(() => renameGroup(name, input.value)) },
      h('h2', null, 'Edit group'),
      h('label', { className: 'field' }, 'Name', input = h('input', { required: true, maxLength: 40, value: name, autocomplete: 'off', 'data-k': 'group name ' + name })),
      h('div', { className: 'group' }, h('button', { className: 'main' }, 'Rename'), h('button', { type: 'button', onclick: close }, 'Close'))),
    h('label', { className: 'field' }, 'Super group', h('span', { className: 'soft small' }, 'Optional. Draws an oval around related groups. Type a new name to make one.'),
      h('input', { value: state.supers[name] || '', list: 'supers', maxLength: 40, autocomplete: 'off', placeholder: 'None', 'data-k': 'move to super group ' + name,
        onblur: (e) => { if (!drawing) putInSuper(name, e.target.value); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } })),
    h('datalist', { id: 'supers' }, [...new Set(Object.values(state.supers))].map((s) => h('option', { value: s }))),
    h('div', { className: 'group' }, h('button', { type: 'button', 'data-k': 'add here', onclick: () => startAdding(name) }, 'Add to this group')),
    h('div', { className: 'part' }, h('h3', null, 'In this group'), h('div', { className: 'soft small' }, 'To move one, type another group. A new name makes a new group.')),
    inside.map((p) => h('label', { className: 'field' }, p.name, h('input', { value: p.area, list: 'groups', maxLength: 40, autocomplete: 'off', 'data-k': 'move ' + p.id, 
      onblur: (e) => { if (!drawing) moveProject(p, e.target.value); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } }))),
    h('div', { className: 'part' }, h('h3', null, 'Place on the map'), h('div', { className: 'soft small' }, 'Drag the group to move it with its projects, or drag a single project. Drop it on a super group to add it there. ' + snapHint())),
    h('datalist', { id: 'groups' }, [...new Set(state.projects.map((p) => p.area))].map((a) => h('option', { value: a }))));
}
// Ready-made colors, or any other. The map shows another color while it's being picked.
let picking = null;
const RAINBOW = 'conic-gradient(#ff6b6b, #ffd93d, #6bdc8b, #4dc4ff, #a77bff, #ff6b6b)';
function colorChoice(name) {
  const now = L.supers.find((o) => o.name === name).color, own = !TINTS.some(([c]) => c === now);
  return h('div', { className: 'part', role: 'group', 'aria-labelledby': 'color-title' }, h('h3', { id: 'color-title' }, 'Color'), h('div', { className: 'colors' },
    TINTS.map(([color, label]) => h('button', { type: 'button', className: 'swatch', 'data-k': 'color ' + color, 'aria-label': label, title: label, 'aria-pressed': String(color === now), style: { background: color }, onclick: () => colorSuper(name, color) })),
    h('label', { className: `swatch other${own ? ' on' : ''}`, title: 'Another color', style: own ? { backgroundImage: `radial-gradient(circle, ${now} 58%, transparent 61%), ${RAINBOW}` } : { backgroundImage: RAINBOW } },
      h('input', { type: 'color', value: now, 'aria-label': 'Another color', 'data-k': 'color other', onclick: (e) => { picking = e.target; },
        oninput: (e) => { picking = e.target; state.trying = { name, color: e.target.value }; drawMap(); },
        onchange: (e) => { picking = null; colorSuper(name, e.target.value); }, onblur: () => { picking = null; } }))));
}
function superForm(name) {
  let input;
  return h('div', { className: 'stack' },
    h('form', { className: 'stack', onsubmit: submit(() => renameSuper(name, input.value)) },
      h('h2', null, 'Edit super group'),
      h('label', { className: 'field' }, 'Name', input = h('input', { required: true, maxLength: 40, value: name, autocomplete: 'off', 'data-k': 'group name super ' + name })),
      h('div', { className: 'group' }, h('button', { className: 'main' }, 'Rename'), h('button', { type: 'button', onclick: () => { state.superGroup = null; render(); } }, 'Close'))),
    colorChoice(name),
    h('fieldset', null, h('legend', null, 'Groups in it'), L.areas.map((a) => h('label', { className: 'check' },
      h('input', { type: 'checkbox', 'data-k': 'in super ' + a.name, checked: state.supers[a.name] === name, style: { accentColor: 'var(--mat)' }, onchange: (e) => putInSuper(a.name, e.target.checked ? name : '') }),
      h('span', null, a.name, state.supers[a.name] && state.supers[a.name] !== name && h('span', { className: 'soft small' }, ` in ${state.supers[a.name]}`))))),
    h('div', { className: 'part' }, h('h3', null, 'Place on the map'), h('div', { className: 'soft small' }, 'Drag its name to move all its groups together. ' + snapHint())),
    h('div', { className: 'small' }, h('button', { type: 'button', className: 'plain', 'data-k': 'remove super', onclick: async () => {
      if (await ask({ title: `Remove the super group ${name}?`, text: 'Its groups and projects stay where they are.', yes: 'Remove super group' })) renameSuper(name, '');
    } }, 'Remove super group')));
}
const descriptionField = (hint, value, oninput) => h('label', { className: 'field' }, 'Description', h('span', { className: 'soft small' }, 'Optional. ' + hint),
  h('textarea', { rows: 3, maxLength: 2000, value, 'data-k': 'description', oninput }));
const noteField = (value, oninput) => h('label', { className: 'field' }, 'Note', h('span', { className: 'soft small' }, 'Optional.'), h('textarea', { rows: 6, maxLength: 2000, value, 'data-k': 'description', oninput }));
const kindChoice = (form, hint) => h('fieldset', null, h('legend', null, 'What does it involve?'), Object.entries(KIND).map(([id, [label, color]]) => h('label', { className: 'check' },
  h('input', { type: 'checkbox', 'data-k': 'kind ' + id, checked: form.kinds.includes(id), style: { accentColor: color }, onchange: () => { form.kinds = form.kinds.includes(id) ? form.kinds.filter((k) => k !== id) : [...form.kinds, id]; render(); } }), label)),
  hint && h('div', { className: 'soft small' }, hint));
function projectName(p) {
  const edit = state.edit?.id === p.id ? state.edit : null;
  if (!edit) return h('div', { className: 'title' }, h('h2', null, p.name),
    h('button', { type: 'button', 'data-k': 'edit', 'aria-label': `Edit ${p.name}`, onclick: () => { state.edit = { id: p.id, name: p.name, description: p.description, area: p.area, kinds: p.kinds }; render(); $('panel').querySelector('input').select(); $('panel').scrollTop = 0; } }, 'Edit'));
  const close = () => { state.edit = null; render(); $('panel').querySelector('[data-k=edit]')?.focus(); };
  return h('form', { className: 'stack', onkeydown: (e) => { if (e.key === 'Escape') close(); }, onsubmit: submit(async () => {
    if (!await changeKinds(p, edit.kinds)) return;
    if (!edit.kinds.includes(state.part)) state.part = null;
    // Separate changes, so one can fail without undoing the others.
    const name = edit.name.trim(), description = edit.description.trim();
    if (name && name !== p.name) change(p, { name }, `rename ${p.name} to ${name}`);
    if (description !== p.description) change(p, { description }, `save the ${p.idea ? 'note' : 'description'} of ${name || p.name}`);
    if (tidyName(edit.area) !== p.area) moveProject(p, edit.area);
    close();
  }) },
    h('h2', null, p.idea ? 'Edit idea' : 'Edit project'),
    h('label', { className: 'field' }, p.idea ? 'Idea' : 'Project name', h('input', { required: true, maxLength: 80, value: edit.name, autocomplete: 'off', 'data-k': 'project name', oninput: (e) => { edit.name = e.target.value; } })),
    p.idea ? noteField(edit.description, (e) => { edit.description = e.target.value; }) : descriptionField(p.repo ? "Saved in your map. The repo's own description isn't changed." : '', edit.description, (e) => { edit.description = e.target.value; }),
    h('label', { className: 'field' }, 'Group', h('select', { 'data-k': 'project group', onchange: (e) => {
      edit.fresh = !e.target.value; edit.area = e.target.value; render();
      if (edit.fresh) $('panel').querySelector('[data-k="new group"]').focus();
    } }, [...new Set(state.projects.map((x) => x.area))].sort((a, b) => a.localeCompare(b)).map((a) => h('option', { value: a, selected: !edit.fresh && a === edit.area }, a)), h('option', { value: '', selected: !!edit.fresh }, 'New group…'))),
    edit.fresh && h('label', { className: 'field' }, 'Name of the new group', h('input', { type: 'text', required: true, maxLength: 40, value: edit.area, autocomplete: 'off', 'data-k': 'new group', oninput: (e) => { edit.area = e.target.value; } })),
    !p.idea && kindChoice(edit, edit.kinds.length ? '' : 'Choose at least one.'),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !edit.kinds.length }, 'Save'), h('button', { type: 'button', onclick: close }, 'Cancel')),
    h('div', { className: 'small' }, h('button', { type: 'button', className: 'plain', 'data-k': 'remove project', onclick: () => askToRemove(p) }, removal(p).label)));
}
// An idea has no issues or progress. When it gets serious, it becomes a project in the same place.
function ideaPanel(p) {
  const f = state.serious?.id === p.id ? state.serious : state.serious = { id: p.id, kinds: ['code'] };
  return h('div', { className: 'stack' },
    h('div', null, projectName(p), h('div', { className: 'soft' }, 'Idea ', badge(changes.status(p.id)))),
    p.description ? h('div', { className: 'about' }, p.description) : h('div', { className: 'soft' }, 'No note yet. Use Edit to write one.'),
    h('form', { className: 'stack foot', onsubmit: submit(() => becomeProject(p, f.kinds)) }, h('h3', null, 'Getting serious?'),
      kindChoice(f, f.kinds.length ? 'It keeps its note and its place. You can attach a repo afterwards.' : 'Choose at least one.'),
      h('div', { className: 'group' }, h('button', { className: 'main', disabled: !f.kinds.length }, 'Turn into project'))));
}
// Renaming an issue in its row: Enter or clicking away saves it, Esc cancels.
function issueTitle(p, i) {
  const now = state.renaming, key = 'rename ' + i.number;
  const done = (save, back) => {
    if (state.renaming !== now) return;
    const title = now.title.trim();
    state.renaming = null;
    if (save && title && title !== i.title) renameIssue(p, i, title);
    soon();
    if (back) [...$('panel').querySelectorAll('[data-k]')].find((x) => x.dataset.k === key)?.focus();
  };
  return h('input', { type: 'text', maxLength: 256, value: now.title, autocomplete: 'off', 'aria-label': `New title for “${i.title}”`, 'data-k': 'issue title ' + i.number,
    oninput: (e) => { now.title = e.target.value; }, onblur: () => { if (!drawing && document.hasFocus()) done(true); },
    onkeydown: (e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); done(true, true); } else if (e.key === 'Escape') done(false, true); } });
}
function startRenaming(p, i) {
  state.renaming = { id: p.id, number: i.number, title: i.title }; render();
  const input = [...$('panel').querySelectorAll('input')].find((x) => x.dataset.k === 'issue title ' + i.number);
  input?.focus(); input?.select();
}
// Dragging an issue by its handle. The other rows make room, and nothing is saved until it's dropped.
// Redraws wait while the pointer is down (see soon), so the rows stay the same ones.
function dragIssue(e, p) {
  if (e.button !== 0) return;
  const handle = e.currentTarget, row = handle.closest('.issue'), rows = [...row.parentElement.querySelectorAll('.issue:has(.handle)')], panel = $('panel');
  const boxes = rows.map((r) => r.getBoundingClientRect()), from = rows.indexOf(row), start = e.clientY, scrolled = panel.scrollTop, size = boxes[from].height;
  let to = from;
  handle.setPointerCapture(e.pointerId);
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    const edge = panel.getBoundingClientRect();
    if (m.clientY < edge.top + 40) panel.scrollTop -= 12; else if (m.clientY > edge.bottom - 40) panel.scrollTop += 12;
    const by = Math.max(boxes[0].top - boxes[from].top, Math.min(boxes.at(-1).bottom - boxes[from].bottom, m.clientY - start + panel.scrollTop - scrolled));
    // It takes the place of a row once it covers half of it.
    to = from;
    boxes.forEach((b, i) => { const middle = b.top + b.height / 2; if (i < from && boxes[from].top + by < middle) to = Math.min(to, i); if (i > from && boxes[from].bottom + by > middle) to = i; });
    row.classList.add('lifted'); row.style.transform = `translateY(${by}px)`;
    rows.forEach((r, i) => { if (r !== row) r.style.transform = i > from && i <= to ? `translateY(${-size}px)` : i < from && i >= to ? `translateY(${size}px)` : ''; });
  };
  const end = (m) => {
    if (m.type === 'keydown' ? m.key !== 'Escape' : m.pointerId !== e.pointerId) return;
    handle.removeEventListener('pointermove', move); removeEventListener('keydown', end, true);
    for (const type of ['pointerup', 'pointercancel']) handle.removeEventListener(type, end);
    if (m.type === 'pointerup' && to !== from) return moveIssue(p, Number(row.dataset.number), Number(rows[to].dataset.number));
    row.classList.remove('lifted'); for (const r of rows) r.style.transform = '';
  };
  handle.addEventListener('pointermove', move); addEventListener('keydown', end, true);
  for (const type of ['pointerup', 'pointercancel']) handle.addEventListener(type, end);
}
const shared = (p) => p.url || `https://github.com/${state.home}/issues`; // for a project without its own repo
function details(p) {
  const n = next(p), kind = state.part || state.draftKind || p.parts[0].kind;
  // near: the issues it can be moved between, if any.
  const row = (i, near) => state.renaming?.id === p.id && state.renaming.number === i.number ? h('div', { className: 'check issue' }, issueTitle(p, i)) : h('div', { className: 'check issue', 'data-number': i.number },
    h('input', { type: 'checkbox', id: 'i' + i.number, 'data-k': 'issue ' + i.number, checked: i.done, disabled: !!i.unsaved, style: { accentColor: KIND[i.kind][1] },
      onchange: (e) => tick(p, i, e.target.checked) }),
    h('span', null, h('label', { htmlFor: 'i' + i.number }, i.title), ' ', i.unsaved ? h('span', { className: 'soft' }, 'Saving…') : h('a', { href: i.url, target: '_blank', rel: 'noreferrer' }, '#' + i.number)),
    !i.unsaved && h('button', { type: 'button', className: 'tool', 'data-k': 'rename ' + i.number, title: 'Rename', 'aria-label': `Rename “${i.title}”`, onclick: () => startRenaming(p, i) },
      make('svg', { viewBox: '0 0 20 20', width: 18, height: 18, 'aria-hidden': 'true' }, make('path', { d: 'M3 17l1-4L13.5 3.5l3 3L7 16z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }))),
    !i.unsaved && near?.length > 1 ? h('button', { type: 'button', className: 'tool handle', 'data-k': 'order ' + i.number, title: 'Drag to change the order', 'aria-label': `Move “${i.title}”. Use the up and down arrow keys.`,
      onpointerdown: (e) => dragIssue(e, p),
      onkeydown: (e) => { const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (!by) return; e.preventDefault(); const other = near[near.indexOf(i) + by]; if (other && !e.repeat) moveIssue(p, i.number, other.number); } }) : h('span', { className: 'tool' }));
  return h('div', { className: 'stack' },
    h('div', null, projectName(p), p.url && p.repo ? h('a', { href: p.url, target: '_blank', rel: 'noreferrer' }, p.repo) : p.repo || h('span', { className: 'soft' }, 'Issues are in ', h('a', { href: shared(p), target: '_blank', rel: 'noreferrer' }, state.home)), h('div', { className: 'soft' }, ago(p.touched), ' ', badge(changes.status(p.id)))),
    p.description && h('div', { className: 'about' }, p.description),
    p.error && h('div', { className: 'words' }, h('span', { className: 'wait', style: { display: 'block' } }, p.error)),
    h('div', { className: 'group', role: 'group', 'aria-label': 'Status' }, Object.entries(STATUS).map(([id, label]) => h('button', { type: 'button', 'data-k': 'status ' + id, 'aria-pressed': String(p.status === id), onclick: () => { if (p.status !== id) change(p, { status: id }, `set ${p.name} to ${label}`); } }, label))),
    n && !n.unsaved && h('label', { className: 'field' }, p.status === 'waiting' ? 'Waiting for' : 'Next step',
      h('select', { 'data-k': 'next', onchange: (e) => change(p, { next: Number(e.target.value) }, `change the next step for ${p.name}`) }, open(p).filter((i) => !i.unsaved).map((i) => h('option', { value: i.number, selected: i === n }, i.title)))),
    p.parts.map((part) => {
      const mine = p.issues.filter((i) => i.kind === part.kind), todo = open(p).filter((i) => i.kind === part.kind), key = `${p.id} ${part.kind}`, shown = state.expanded[key] ? todo : todo.slice(0, LISTED), near = shown.filter((i) => !i.unsaved), done = mine.filter((i) => i.done).sort((a, b) => b.number - a.number).slice(0, 3);
      const more = part.open - todo.length;
      return h('section', { className: 'part' }, h('h3', null, h('span', null, KIND[part.kind][0]), h('span', null, total(part) ? `${part.closed} of ${total(part)} closed` : 'No issues yet')),
        h('div', { className: 'bar', style: { background: bar(part) } }), h('div', null, shown.map((i) => row(i, near)), done.map((i) => row(i))),
        todo.length > LISTED && h('div', null, h('button', { type: 'button', className: 'plain', 'data-k': 'expand ' + part.kind, onclick: () => { state.expanded[key] = !state.expanded[key]; render(); } }, state.expanded[key] ? 'Show fewer' : `Show ${todo.length - LISTED} more`)),
        more > 0 && h('a', { href: p.repo ? p.url + '/issues' : shared(p), target: '_blank', rel: 'noreferrer' }, `${more} more open on GitHub`));
    }),
    (p.repo ? p.url : !p.error) && h('form', { className: 'new', onsubmit: submit(() => { const title = state.draft.trim(); if (title) { state.draft = ''; create(p, title, state.part || state.draftKind || p.parts[0].kind); } }) },
      h('input', { 'aria-label': `New issue in ${KIND[kind][0]}`, placeholder: `New issue in ${KIND[kind][0]}`, maxLength: 256, value: state.draft, 'data-k': 'draft', oninput: (e) => { state.draft = e.target.value; } }),
      !state.part && h('select', { 'aria-label': 'Part for the new issue', 'data-k': 'draftKind', onchange: (e) => { state.draftKind = e.target.value; render(); } }, Object.entries(KIND).map(([id, [label]]) => h('option', { value: id, selected: id === kind }, label))),
      h('button', null, state.part ? `Create in ${KIND[kind][0]}` : 'Create on GitHub')),
    !p.repo && h('div', { className: 'foot' }, attachForm(p)));
}
function drawPanel() {
  const p = current();
  $('panel').replaceChildren(
    !state.loaded ? h('p', { className: 'soft' }, 'Reading GitHub…')
      : state.connected === false || state.changing ? connectForm()
        : state.connected && (!state.home || state.choosing) ? homeForm()
        : state.settings && state.connected ? settingsForm()
        : state.connected === null || state.problem ? h('div', { className: 'stack' }, h('h2', null, "Can't load the map"), h('div', null, state.problem || 'The message at the top says why.'),
          h('button', { type: 'button', className: 'main', disabled: !!state.busy, onclick: () => refresh() }, 'Try again'))
        : state.adding ? addForm()
          : state.projects.some((x) => x.area === state.group) ? groupForm(state.group)
          : L.supers.some((o) => o.name === state.superGroup) ? superForm(state.superGroup)
          : p && state.edit?.id === p.id ? projectName(p) // editing takes over the panel
          : p ? (p.idea ? ideaPanel(p) : details(p))
            : state.projects.length ? h('div', { className: 'stack' }, h('h2', null, 'Nothing selected'), h('div', null, 'Click a project or a group on the map to see it here. Double-click an empty spot to write down an idea.'))
            : h('div', { className: 'stack' }, h('h2', null, 'Start your map'), h('div', null, 'Add a project to see its issues and progress, or an idea you want to keep.'), h('button', { type: 'button', className: 'main', onclick: () => startAdding() }, 'Add to the map')));
}
// Saves finish at any moment, so hold the redraw while someone is mid-click or has a menu or the color picker open.
let pressed = false, drawing = false, held = 0;
addEventListener('pointerdown', () => { pressed = true; picking = null; }, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => setTimeout(() => { pressed = false; }), true);
const menuOpen = () => { try { return document.querySelector('select:open'); } catch { return null; } };
function soon() {
  clearTimeout(held);
  if (pressed || menuOpen() || picking?.isConnected) held = setTimeout(soon, 100); else render();
}
addEventListener('beforeunload', (e) => { if (changes.pending()) e.preventDefault(); });
function render() {
  state.trying = null;
  const all = changes.projects();
  state.projects = all.filter((p) => p.id !== MAP);
  const { id, ...settings } = all.find((p) => p.id === MAP) || NO_MAP;
  Object.assign(state, settings);
  // Start with the first project, unless the user chose to have none selected.
  if (!current()) state.sel = state.none ? null : state.projects[0]?.id ?? null;
  if (current()) { state.last = state.sel; state.none = false; }
  const was = document.activeElement, key = was?.dataset?.k, range = was?.type === 'text' || was?.type === 'textarea' ? [was.selectionStart, was.selectionEnd] : null, typed = key === 'token' || key?.startsWith('group name ') || key?.startsWith('move ') ? was.value : null;
  drawing = true;
  try { drawTop(); drawMap(); if (!view.ready) { fit(); place(); view.ready = state.projects.length > 0; } drawPanel(); } finally { drawing = false; }
  const el = key && [...document.querySelectorAll('[data-k]')].find((x) => x.dataset.k === key);
  if (el) { el.focus({ preventScroll: true }); if (typed) el.value = typed; if (range) el.setSelectionRange(...range); }
}

// Double-click an empty spot to write down an idea there.
const APART = 80; // this close to a group or its projects, an idea joins that group
$('map').addEventListener('dblclick', (e) => {
  if (!state.connected || !state.home || state.problem || document.elementFromPoint(e.clientX, e.clientY)?.closest('button, .capture, #legend, #zoom')) return;
  capture?.done(true);
  const box = $('map').getBoundingClientRect(), step = e.shiftKey === state.snap ? 1 : GRID;
  const [x, y] = [(e.clientX - box.x - view.x) / view.k, (e.clientY - box.y - view.y) / view.k].map((n) => Math.max(-20000, Math.min(20000, Math.round(n / step) * step)) || 0);
  const group = groupNear(x, y), input = h('input', { type: 'text', maxLength: 80, autocomplete: 'off', placeholder: 'New idea', 'aria-label': `New idea in ${group}` });
  const el = h('form', { className: 'capture', onsubmit: submit(() => capture?.done(true)) }, input, h('span', null, `Enter saves it in ${group}`));
  const inside = (n, size, room) => Math.max(size / 2 + 8, Math.min(room - size / 2 - 8, n));
  capture = {
    follow: () => { el.style.left = px(inside(x * view.k + view.x, el.offsetWidth, $('map').clientWidth)); el.style.top = px(inside(y * view.k + view.y, el.offsetHeight, $('map').clientHeight)); },
    done: (save) => { const name = input.value.trim(); capture = null; el.remove(); if (save && name) putDown(name, x, y); },
  };
  input.addEventListener('blur', () => { if (document.hasFocus()) capture?.done(true); }); // switching to another window keeps it open
  input.addEventListener('keydown', (k) => { if (k.key === 'Escape') capture?.done(false); });
  $('map').append(el); capture.follow(); input.focus({ preventScroll: true });
});
const boxesNow = () => [...L.areas.map((a) => [areaBox(a.x, a.cy), a.name]), ...L.nodes.map((n) => [nodeBox(n.x, n.cy), n.g.name])];
function groupNear(x, y) {
  const [a, b, c, d] = nodeBox(x, y), gap = ([p, q, r, s]) => Math.hypot(Math.max(0, p - c, a - r), Math.max(0, q - d, b - s));
  const near = boxesNow().map(([box, name]) => [gap(box), name]).sort(([m], [n]) => m - n)[0];
  return near?.[0] <= APART ? near[1] : L.areas.find((g) => g.name.toLowerCase() === 'ideas')?.name || 'Ideas';
}
function putDown(name, x, y) {
  const group = groupNear(x, y), pins = places([group]);
  // The first idea makes the group, which goes to the nearest free spot on the side facing the middle of the map.
  if (!pins.groups[group]) {
    const taken = [nodeBox(x, y), ...boxesNow().map(([b]) => b)];
    const [gx, dy] = nearest([x - outward(x) * BESIDE, x + outward(x) * BESIDE], (gx, dy) => taken.every((b) => !overlap(areaBox(gx, y + dy), b, 10, 10)));
    pins.groups[group] = [Math.round(gx), Math.round(y + dy)];
  }
  captureIdea(name, group, [x - pins.groups[group][0], y - pins.groups[group][1]], pins);
}

// The super group whose oval is under a point. Where ovals overlap, the one whose middle is nearest for its size.
function superAt([x, y]) {
  const far = (o) => Math.hypot((x - o.x) / o.rx, (y - o.y) / o.ry);
  return L.supers.filter((o) => far(o) < 1).sort((a, b) => far(a) - far(b))[0]?.name ?? null;
}
// Moving around the map, and moving groups and projects on it. A group that's dropped on a super group joins it.
let drag = null;
const fingers = new Map(); // touch points on the map, by pointer id
const pinch = () => {
  const [[ax, ay], [bx, by]] = [...fingers.values()], box = $('map').getBoundingClientRect();
  return { apart: Math.max(1, Math.hypot(ax - bx, ay - by)), x: (ax + bx) / 2 - box.x, y: (ay + by) / 2 - box.y };
};
$('map').addEventListener('pointerdown', (e) => {
  if (e.target.closest('.capture')) return;
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 2) { // a second finger turns a drag into a pinch, and puts back what was being dragged
      const moving = !!state.moving;
      drag = state.moving = state.over = null; $('map').classList.remove('moving'); $('world').classList.add('held');
      for (const id of fingers.keys()) $('map').setPointerCapture(id);
      if (moving) render();
    }
    if (fingers.size > 1) return;
  }
  if (drag || e.button !== 0) return;
  const key = e.target.closest('.area, .node, .super')?.dataset.k;
  const area = L.areas.find((a) => 'area ' + a.name === key), node = L.nodes.find((n) => 'node ' + n.p.id === key), sup = L.supers.find((o) => 'super ' + o.name === key), thing = area || node || sup;
  if ((!thing && e.target.closest('button')) || node?.p.unsaved) return;
  drag = { id: e.pointerId, from: [e.clientX, e.clientY], view: [view.x, view.y], area, node, sup, thing, moved: false, click: !thing && !e.target.closest('.twig, #legend, #zoom') };
  if (!thing) { $('map').setPointerCapture(e.pointerId); $('world').classList.add('held'); }
});
$('map').addEventListener('pointermove', (e) => {
  if (fingers.size > 1 && fingers.has(e.pointerId)) {
    const from = pinch(); fingers.set(e.pointerId, [e.clientX, e.clientY]); const to = pinch();
    if (fingers.size === 2) { view.x += to.x - from.x; view.y += to.y - from.y; zoom(to.apart / from.apart, to.x, to.y); }
    return;
  }
  if (e.pointerId !== drag?.id) return;
  const dx = e.clientX - drag.from[0], dy = e.clientY - drag.from[1], { area, node, sup, thing } = drag;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) <= 4) return;
    drag.moved = true;
    // Everything gets a fixed place at the first move, so the rest stays where it is and a group keeps its shape.
    if (thing) { $('map').setPointerCapture(e.pointerId); $('map').classList.add('moving'); drag.pins = places(sup ? sup.groups : [node ? node.g.name : area.name]); state.moving = structuredClone(drag.pins); }
  }
  if (!thing) { Object.assign(view, { x: drag.view[0] + dx, y: drag.view[1] + dy, auto: false }); return place(); }
  const step = e.shiftKey === state.snap ? 1 : GRID, snap = (n) => Math.max(-20000, Math.min(20000, Math.round(n / step) * step)) || 0;
  if (sup) {
    drag.by = [snap(dx / view.k), snap(dy / view.k)];
    for (const g of sup.groups) state.moving.groups[g] = drag.pins.groups[g].map((v, i) => v + drag.by[i]);
    return drawMap();
  }
  const to = [snap(thing.x + dx / view.k), snap(thing.cy + dy / view.k)];
  if (area) { state.moving.groups[area.name] = to; state.over = state.supers[area.name] ? null : superAt(to); }
  else { const [x, y] = drag.pins.groups[node.g.name]; state.moving.projects[node.p.id] = [to[0] - x, to[1] - y]; }
  drawMap();
});
for (const type of ['pointerup', 'pointercancel']) $('map').addEventListener(type, (e) => {
  if (fingers.delete(e.pointerId) && !drag && !fingers.size) $('world').classList.remove('held');
  if (e.pointerId !== drag?.id) return;
  const { area, node, sup, by, thing, moved, click, pins } = drag, now = state.moving, { over } = state;
  drag = state.moving = state.over = null; $('world').classList.remove('held'); $('map').classList.remove('moving');
  if (sup && moved) {
    if (type === 'pointerup' && by?.some(Boolean)) { view.auto = false; moveSuper(sup.name, sup.groups, by, pins); } else render();
  } else if (thing && moved) {
    const place = (from) => area ? from.groups[area.name] : from.projects[node.p.id], at = place(now);
    if (type === 'pointerup' && String(at) !== String(place(pins))) { view.auto = false; moveOnMap(area ? { group: area.name } : { project: node.p.id }, at, pins); if (over) putInSuper(area.name, over); } else render();
  } else if (type === 'pointerup' && click && !moved && (state.sel !== null || state.group !== null || state.superGroup !== null)) { Object.assign(state, { sel: null, part: null, group: null, superGroup: null, none: true }); render(); }
});
// The Delete key works on the selected project or idea, but not while typing or with something else in the panel.
addEventListener('keydown', (e) => {
  const p = current();
  if (e.key !== 'Delete' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.target.closest?.('input, textarea, select, .issue')) return;
  if (!p || drag || asking() || state.part || state.group || state.adding || state.changing || state.choosing || state.settings) return;
  e.preventDefault(); askToRemove(p);
});
// Browsers report a trackpad pinch as a wheel with Ctrl held. Ctrl with a mouse wheel works the same way.
let settle;
$('map').addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault(); // otherwise the browser zooms the whole page
  if (drag || fingers.size) return;
  const box = $('map').getBoundingClientRect(), delta = Math.max(-18, Math.min(18, e.deltaY * (e.deltaMode ? 16 : 1)));
  $('world').classList.add('held'); clearTimeout(settle); settle = setTimeout(() => { if (!drag && !fingers.size) $('world').classList.remove('held'); }, 150);
  zoom(Math.exp(-delta / 100), e.clientX - box.x, e.clientY - box.y);
}, { passive: false });
$('in').onclick = () => zoom(1.2);
$('out').onclick = () => zoom(1 / 1.2);
$('center').onclick = () => { fit(); place(); };
new ResizeObserver(resized).observe($('map'));
const failed = SIGN_IN_FAILED[location.hash.replace('#signin-', '')];
if (failed) history.replaceState(null, '', '/');
refresh().then(() => { if (failed && !state.error) { state.error = failed; render(); } if (current() && !current().repo && !current().idea) loadRepos(); setTimeout(() => $("world").classList.remove("held"), 50); }); // no slide-in on load
