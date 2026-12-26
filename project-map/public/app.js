import { createChanges } from './changes.js';

const KIND = { code: ['Code', '#2447b5', '#cdd6f0'], electronics: ['Electronics', '#ee8a2e', '#fbe0c8'], build: ['Build', '#a8437f', '#ecd2e1'] };
const STATUS = { moving: 'Moving', waiting: 'Waiting', resting: 'Resting' };
const LISTED = 8;
const $ = (id) => document.getElementById(id);
const state = { loaded: false, connected: null, problem: '', login: '', projects: [], at: null, sel: null, last: null, none: false, part: null, group: null, positions: {}, offsets: {}, moving: null, filter: 'all', adding: false, changing: false, edit: null, busy: '', error: '', instead: null, descriptions: 'repo', repos: null, attach: '', draft: '', draftKind: '', form: blank() };
const changes = createChanges(() => soon());
const view = { k: 1, x: 0, y: 0, W: 0, H: 0, auto: true, ready: false };
function blank() { return { repo: '', name: '', description: '', area: '', kinds: ['code'] }; }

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

// Data
async function api(method, path, data) {
  let res;
  try {
    res = await fetch('/api/' + path, { method, headers: data && { 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) });
  } catch { throw new Error("The app isn't running. Start it again, then refresh."); }
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status, code: out.code });
  return out;
}
async function doing(what, fn) {
  if (state.busy) return;
  state.busy = what; if (what !== 'refresh') state.error = '', state.instead = null; render();
  try { await changes.alone(fn); } catch (e) { state.error = e.message; }
  state.busy = ''; render();
}
const refresh = () => doing('refresh', async () => {
  try {
    const r = await api('GET', 'map');
    state.error = ''; state.instead = null; state.descriptions = r.settings?.descriptions || 'repo';
    Object.assign(state, { connected: r.connected, problem: r.problem || '', login: r.login, at: r.fetchedAt && new Date(r.fetchedAt) });
    changes.reset([...(r.projects || []), { id: MAP, positions: r.settings?.positions || {}, offsets: r.settings?.offsets || {} }]);
  } catch (e) { if (e.status === 401) state.connected = false; throw e; } finally { state.loaded = true; }
});
const current = () => state.projects.find((p) => p.id === state.sel);

// Edits. Each one shows right away and is undone if GitHub doesn't accept it (see changes.js).
const MAP = 'map'; // the entry for the map itself, next to the projects: { id, positions, offsets }
const one = (id, fn) => (list) => list.map((p) => p.id === id ? fn(p) : p);
function change(p, fields, what) {
  changes.run({
    keys: [p.id], what, fields, apply: one(p.id, (x) => ({ ...x, ...fields })),
    send: () => api('PATCH', 'projects', { id: p.id, ...fields }),
    settle: (list, r) => one(p.id, (x) => ({ ...x, ...r.fields }))(list),
  });
}
// Issues of a removed category stay on GitHub and count under the project's first category.
function withKinds(x, kinds) {
  const kept = x.parts.filter((y) => kinds.includes(y.kind)), parts = [...kept, ...kinds.filter((k) => !kept.some((y) => y.kind === k)).map((kind) => ({ kind, open: 0, closed: 0 }))];
  for (const y of x.parts) if (!kinds.includes(y.kind)) parts[0] = { ...parts[0], open: parts[0].open + y.open, closed: parts[0].closed + y.closed };
  return { ...x, kinds: parts.map((y) => y.kind), parts, issues: x.issues.map((i) => kinds.includes(i.kind) ? i : { ...i, kind: parts[0].kind }) };
}
// Returns false if the user changed their mind.
function changeKinds(p, kinds) {
  const gone = p.parts.filter((x) => !kinds.includes(x.kind)), names = (list) => list.map((k) => KIND[k][0]).join(' and '), added = kinds.filter((k) => !p.kinds.includes(k));
  if (!gone.length && !added.length) return true;
  const n = gone.reduce((sum, x) => sum + total(x), 0), after = withKinds(p, kinds);
  if (n && !confirm(`Remove ${names(gone.map((x) => x.kind))} from ${p.name}?\n\n${n === 1 ? 'Its issue stays' : `Its ${n} issues stay`} on GitHub, and will count as ${KIND[after.kinds[0]][0]} on the map.`)) return false;
  changes.run({
    keys: [p.id], what: `${gone.length ? `remove ${names(gone.map((x) => x.kind))} from` : `add ${names(added)} to`} ${p.name}`, apply: one(p.id, (x) => withKinds(x, kinds)),
    send: () => api('PATCH', 'projects', { id: p.id, kinds }), settle: (list, r) => one(p.id, (x) => r.project || { ...withKinds(x, kinds), ...r.fields })(list),
  });
  return true;
}
// When the token can't change repo descriptions, the map can keep them instead, from then on.
const REFUSED = 'descriptions-refused', ASK = ' Keep descriptions in the map from now on instead?';
function keepInMap() {
  for (const f of changes.failures().filter((x) => x.code === REFUSED)) {
    const { change: c } = f;
    c.send = async () => { const r = await api('PATCH', 'projects', { id: c.keys[0], ...c.fields, keepInMap: true }); state.descriptions = 'map'; return r; };
    changes.retry(f);
  }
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
  const to = typed.replace(/[,\s]+/g, ' ').trim();
  if (!to || to === from) return;
  const other = state.projects.find((p) => p.area !== from && p.area.toLowerCase() === to.toLowerCase())?.area, name = other || to;
  const inside = state.projects.filter((p) => p.area === from).map((p) => p.id);
  const joins = !!other;
  const move = (area) => (list) => list.map((p) => {
    if (p.id !== MAP) return inside.includes(p.id) ? { ...p, area } : p;
    const { [from]: at, ...others } = p.positions;
    return { ...p, positions: at ? { ...others, [area]: others[area] || at } : others, offsets: joins ? forget(p.offsets, inside) : p.offsets };
  });
  state.group = name;
  changes.run({
    keys: inside, all: true, what: `rename the group ${from} to ${name}`, apply: move(name),
    send: () => api('PATCH', 'groups', { group: from, name }), settle: (list, r) => move(r.name)(list),
    failed: () => { if (state.group === name) state.group = from; refresh(); }, // some projects may already have moved
  });
}
// Places on the map: { groups: { name: [x, y] }, projects: { id: [x, y] } }. A project's place is counted from its group.
// Only the thing that was moved changes. pins hold everything else where it is on screen, unless it has a place already.
const pinned = (m, pins) => ({ ...m, positions: { ...pins.groups, ...m.positions }, offsets: { ...pins.projects, ...m.offsets } });
function moveOnMap({ group, project }, at, pins) {
  const name = group ?? state.projects.find((p) => p.id === project)?.name;
  const apply = one(MAP, (m) => { const n = pinned(m, pins); if (group) n.positions[group] = at; else n.offsets[project] = at; return n; });
  changes.run({ keys: [MAP, group ? 'area ' + group : project], what: `move ${group ? 'the group ' : ''}${name}`, apply, send: () => api('PATCH', 'positions', { group, project, at, pins }) });
}
function placeAutomatically() {
  changes.run({ keys: [MAP], what: 'place everything automatically', apply: one(MAP, (m) => ({ ...m, positions: {}, offsets: {} })), send: () => api('DELETE', 'positions', {}) });
}
const forget = (offsets, ids) => Object.fromEntries(Object.entries(offsets).filter(([id]) => !ids.includes(Number(id))));
function moveProject(p, typed) {
  const to = typed.replace(/[,\s]+/g, ' ').trim();
  if (!to || to === p.area) return render();
  const area = state.projects.find((x) => x.id !== p.id && x.area.toLowerCase() === to.toLowerCase())?.area || to;
  // A project placed by hand stays where it is, and only its line changes. Others join the new group's stack.
  const n = L.nodes.find((x) => x.p.id === p.id), target = L.areas.find((a) => a.name === area);
  const at = state.offsets[p.id] && n && target ? [Math.round(n.x - target.x), Math.round(n.cy - target.cy)] : undefined, pins = at && places([area]);
  const apply = (area) => (list) => list.map((x) => {
    if (x.id === p.id) return { ...x, area };
    if (x.id !== MAP) return x;
    const m = { ...x, offsets: forget(x.offsets, [p.id]) };
    return at ? pinned({ ...m, offsets: { ...m.offsets, [p.id]: at } }, pins) : m;
  });
  changes.run({ keys: [p.id, MAP], what: `move ${p.name} to ${area}`, apply: apply(area), send: () => api('PATCH', 'projects', { id: p.id, area, at, pins }), settle: (list, r) => apply(r.fields.area)(list) });
}
function removeProject(p) {
  changes.run({ keys: [p.id], what: `remove ${p.name} from the map`, apply: (list) => list.filter((x) => x.id !== p.id).map((x) => x.id === MAP ? { ...x, offsets: forget(x.offsets, [p.id]) } : x), send: () => api('DELETE', 'projects', { id: p.id }) });
}
const SAVING = { saving: 'Saving…', saved: 'Saved', failed: 'Not saved' };
const badge = (status) => status && h('span', { className: 'badge ' + status }, SAVING[status]);

const total = (part) => part.open + part.closed;
const share = (part) => total(part) ? part.closed / total(part) : 0;
const overall = (p) => Math.round(100 * p.parts.reduce((n, x) => n + share(x), 0) / p.parts.length);
const open = (p) => p.issues.filter((i) => !i.done);
const next = (p) => open(p).find((i) => i.number === p.next) || open(p)[0];
// Under the project's name: its status if it isn't moving, then its description.
function about(p) {
  if (p.error) return [["Can't read issues", 'wait']];
  const text = p.description || (p.repo ? '' : 'No repo yet');
  return [p.status !== 'moving' && [STATUS[p.status], p.status === 'waiting' ? 'wait' : ''], text && [text, p.status === 'moving' ? '' : 'one']].filter(Boolean);
}
// In a part's box: the project's next issue if it belongs to that part, otherwise how many are open.
function partNote(p, part) {
  if (p.error || !p.repo) return '';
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
// From the point on the center circle nearest the group, to the group's nearest edge.
function spoke(x, y) {
  const side = x < 0 ? -1 : 1, v = y < 0 ? -1 : 1, over = Math.abs(x) < 122; // straight above or below the circle
  const ex = over ? x : x - side * 64, ey = over ? y - v * 26 : y;
  const far = Math.hypot(ex, ey), ux = ex / far, uy = ey / far, bend = (far - 58) * 0.45;
  if (far < 60) return '';
  const [bx, by] = over ? [ex, ey - v * bend] : [ex - side * Math.max(40, (Math.abs(ex) - 58) * 0.45), ey];
  return `M${ux * 56} ${uy * 56}C${ux * (58 + bend)} ${uy * (58 + bend)} ${bx} ${by} ${ex} ${ey}`;
}

// Where everything goes. Groups and projects are placed by their middle. Until a project has been dragged,
// a group's projects are stacked beside it, away from the center.
const GRID = 40, ROOM = 92, TWIG = 92, GAP = 36, NEAR = 178, BESIDE = 223;
const HUB = [-58, -58, 58, 58];
const areaBox = (x, y) => [x - 64, y - 26, x + 64, y + 26], nodeBox = (x, y) => [x - 116, y - 46, x + 116, y + 46];
const overlap = (a, b, dx = 0, dy = 0) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + dx) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + dy);
const outward = (x) => x < 0 ? -1 : 1;
function layout() {
  const placed = state.moving || { groups: state.positions, projects: state.offsets };
  const groups = [...Map.groupBy(state.projects, (p) => p.area)].map(([name, items]) => ({ name, items, byHand: items.some((p) => placed.projects[p.id]) }));
  const boxes = [HUB], nodes = [];
  // Projects with a place, or the whole stack if nobody touched it.
  const spots = (g, x, y) => g.items.flatMap((p, i) => {
    const at = g.byHand ? placed.projects[p.id] : [outward(x) * BESIDE, (i - (g.items.length - 1) / 2) * ROOM];
    return at ? [{ p, g, x: x + at[0], cy: y + at[1] }] : [];
  });
  const put = (g, x, y) => { Object.assign(g, { x, y }); const own = spots(g, x, y); nodes.push(...own); boxes.push(areaBox(x, y), ...own.map((n) => nodeBox(n.x, n.cy))); };

  const fixed = groups.filter((g) => placed.groups[g.name]), rest = groups.filter((g) => !fixed.includes(g));
  for (const g of fixed) put(g, ...placed.groups[g.name]);
  if (!fixed.length) { spread(rest); for (const g of rest) put(g, g.x, g.y); }
  // Newcomers go to the nearest free spot, so nothing else has to move.
  else for (const g of rest) {
    const free = (x, y) => [areaBox(x, y), ...spots(g, x, y).map((n) => nodeBox(n.x, n.cy))].every((a) => boxes.every((b) => !overlap(a, b, 10, GAP)));
    put(g, ...nearest([NEAR, -NEAR], free));
  }
  for (const g of groups) if (g.byHand) for (const p of g.items) if (!placed.projects[p.id]) {
    const [x, y] = nearest([outward(g.x) * BESIDE], (dx, dy) => boxes.every((b) => !overlap(nodeBox(g.x + dx, g.y + dy), b, 10)));
    nodes.push({ p, g, x: g.x + x, cy: g.y + y }); boxes.push(nodeBox(g.x + x, g.y + y));
  }

  const edge = (i, pick) => pick(...boxes.map((b) => b[i]));
  const out = { areas: groups.map((g) => ({ name: g.name, x: g.x, cy: g.y })), nodes, twigs: [], left: edge(0, Math.min), top: Math.min(-60, edge(1, Math.min)), right: edge(2, Math.max), bottom: Math.max(60, edge(3, Math.max)) };
  // The parts sit beside the project, so they never push anything. Near the top or bottom they shift to stay inside the map.
  const on = nodes.find((n) => n.p.id === state.sel);
  if (on) {
    const { parts } = on.p, half = parts.length * TWIG / 2, low = out.top + half, high = out.bottom - half;
    const mid = low > high ? on.cy : Math.min(high, Math.max(low, on.cy));
    // Away from the group, unless that covers more than the other side does.
    const away = Math.abs(on.x - on.g.x) > 64 ? outward(on.x - on.g.x) : outward(on.x);
    const covers = (side) => { const x = on.x + side * 251; return boxes.reduce((n, b) => n + overlap([x - 95, mid - half, x + 95, mid + half], b), 0); };
    on.side = covers(-away) < covers(away) ? -away : away;
    parts.forEach((part, i) => out.twigs.push({ part, side: on.side, x: on.x, from: on.cy, cy: mid + (i - (parts.length - 1) / 2) * TWIG }));
  }
  return out;
}
// Until something has been dragged, the groups are stacked evenly on both sides.
function spread(groups) {
  const sides = { '-1': [], 1: [] }, load = { '-1': 0, 1: 0 };
  for (const g of groups) { const s = load[1] < load[-1] ? 1 : -1; sides[s].push(g); load[s] += g.items.length; }
  for (const side of [-1, 1]) {
    let y = -(load[side] * ROOM + GAP * Math.max(0, sides[side].length - 1)) / 2;
    for (const g of sides[side]) { const tall = g.items.length * ROOM; g.x = side * NEAR; g.y = y + tall / 2; y += tall + GAP; }
  }
}
function nearest(xs, free) {
  for (let y = 0; ; y += GRID / 2) for (const at of [y, -y]) for (const x of xs) if (free(x, at)) return [x, at];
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
const PARTS = 230; // room for the parts beside a project
function fit() {
  const W = $('map').clientWidth, H = $('map').clientHeight;
  const x0 = L.left - (L.left < -58 ? PARTS : 0), x1 = L.right + (L.right > 58 ? PARTS : 0);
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
  const ends = [n.x - n.side * 116, n.x + n.side * 346].sort((a, b) => a - b), ys = [n.cy - 46, n.cy + 46, ...L.twigs.flatMap((t) => [t.cy - 40, t.cy + 40])];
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
  // The grid belongs to the map: a line crosses the middle of the center circle, and it moves and zooms along.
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
  const shown = (p) => state.filter === 'all' || p.status === state.filter;
  for (const a of L.areas) line[a.name === sel?.area ? 'hot' : 'plain'] += spoke(a.x, a.cy);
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
  $('world').replaceChildren(svg, h('div', { className: 'hub' }, 'My projects'),
    ...L.areas.map((a) => h('button', {
      type: 'button', className: 'area', 'data-k': 'area ' + a.name, 'aria-pressed': String(state.group === a.name), 'aria-label': `Edit group ${a.name}`, title: 'Click to edit, drag to move', style: { left: px(a.x - 64), top: px(a.cy - 26) },
      onclick: () => { Object.assign(state, { group: a.name, adding: false, changing: false }); render(); $('panel').querySelector('input').select(); },
    }, a.name)),
    ...L.areas.map((a) => [a, changes.status('area ' + a.name)]).filter(([, s]) => s).map(([a, s]) => h('div', { className: 'badge ' + s, style: { left: px(a.x + 8), top: px(a.cy - 38) } }, SAVING[s])),
    ...L.nodes.map(({ p, x, cy }) => h('button', {
      type: 'button', className: `node ${p.status}${shown(p) || p === sel ? '' : ' dim'}`, 'data-k': 'node ' + p.id, 'aria-pressed': String(p === sel), title: 'Click to open, drag to move',
      'aria-label': `${p.name}, ${p.repo ? overall(p) + ' percent, ' : ''}${about(p).map(([t]) => t).join(', ')}`, style: { left: px(x - 116), top: px(cy - 36) },
      onclick: () => { Object.assign(state, { sel: p.id, group: null, adding: false, changing: false, part: null }, p.id !== state.last && { edit: null, attach: '', draft: '', draftKind: '' }); render(); reveal(); place(); if (!p.repo) loadRepos(); },
    }, h('span', { className: 'ring', style: { background: ring(p) } }, h('b', null, p.repo ? overall(p) : '–')),
      h('span', { className: 'words' }, h('b', null, p.name), about(p).map(([text, className]) => h('span', { className }, text))), badge(changes.status(p.id)))),
    ...L.twigs.map((t) => h('button', { type: 'button', className: 'twig', 'data-k': 'part ' + t.part.kind, 'aria-pressed': String(!state.group && !state.adding && state.part === t.part.kind), title: sel.repo ? `Add an issue to ${KIND[t.part.kind][0]}` : 'Attach a repo to add issues', onclick: () => startIssue(t.part.kind), style: { left: px(t.x + (t.side > 0 ? 156 : -346)), top: px(t.cy - 40) } },
      h('span', null, h('span', null, KIND[t.part.kind][0]), h('span', null, sel.repo ? Math.round(share(t.part) * 100) + '%' : '–')), h('div', { className: `note${sel.status === 'waiting' && next(sel)?.kind === t.part.kind ? ' wait' : ''}` }, partNote(sel, t.part)), h('div', { className: 'bar', style: { background: bar(t.part) } }))));
  place();
}

// Header and panel
const submit = (fn) => (e) => { e.preventDefault(); fn(); };
function drawTop() {
  const tab = (id, label, n) => h('button', { type: 'button', 'data-k': 'filter ' + id, 'aria-pressed': String(state.filter === id), onclick: () => { state.filter = id; render(); } }, `${label} ${n}`);
  $('top').replaceChildren(h('h1', null, 'Progress Map'), ...(state.connected ? [
    h('div', { className: 'group', role: 'group', 'aria-label': 'Show projects by status' }, tab('all', 'All', state.projects.length),
      Object.entries(STATUS).map(([id, label]) => tab(id, label, state.projects.filter((p) => p.status === id).length))),
    h('div', { className: 'end' },
      h('span', { className: 'soft small', role: 'status' }, state.busy === 'refresh' ? 'Reading GitHub…' : SAVING[changes.overall()] || (state.at ? 'Updated ' + state.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')),
      h('button', { type: 'button', 'data-k': 'refresh', disabled: !!state.busy, onclick: () => refresh() }, 'Refresh'),
      h('button', { type: 'button', 'data-k': 'change token', onclick: () => { Object.assign(state, { changing: true, group: null, adding: false }); render(); $('panel').querySelector('input').focus(); } }, 'Change token'),
      h('button', { type: 'button', 'data-k': 'add', className: 'add', onclick: () => startAdding() }, 'Add project')),
  ] : []));
  const message = (text, ...buttons) => h('div', null, h('span', null, text), h('div', { className: 'group' }, buttons.filter(Boolean)));
  const asks = (f) => f.code === REFUSED && state.descriptions !== 'map';
  const notices = [
    ...(state.error ? [message(state.error + (state.instead ? ASK : ''), state.instead && h('button', { type: 'button', className: 'main', onclick: state.instead }, 'Keep in the map'), h('button', { type: 'button', onclick: () => { state.error = ''; state.instead = null; render(); } }, state.instead ? 'Not now' : 'Dismiss'))] : []),
    ...changes.failures().map((f) => message(`Couldn't ${f.change.what}, so the change was undone. ${f.message}${asks(f) ? ASK : ''}`,
      asks(f) && h('button', { type: 'button', className: 'main', onclick: keepInMap }, 'Keep in the map'),
      h('button', { type: 'button', onclick: () => changes.retry(f) }, 'Try again'), h('button', { type: 'button', onclick: () => changes.dismiss(f) }, asks(f) ? 'Not now' : 'Dismiss'))),
  ];
  // Only touch it when it differs, so screen readers don't repeat it.
  if ($('notice').textContent !== notices.map((n) => n.textContent).join('') || !notices.length) $('notice').replaceChildren(...notices);
}
// From a part on the map: its issue form, or the repo field if there's nowhere to put issues yet.
function startIssue(kind) {
  Object.assign(state, { group: null, adding: false, changing: false, part: kind }); render();
  $('panel').querySelector('[data-k=draft], [data-k=attach]')?.focus();
}
// From a group, the project starts in that group, and Cancel goes back to it.
let suggested = '';
function startAdding(group = '') {
  if (group || state.form.area === suggested) state.form.area = group;
  suggested = group;
  Object.assign(state, { adding: true, group: group || null, changing: false }); render();
  $('panel').querySelector('input').focus();
  loadRepos();
}
async function loadRepos() {
  state.repos = null;
  try { state.repos = (await api('GET', 'repos')).repos; } catch (e) { state.repos = []; state.error = e.message; }
  soon();
}
function connectForm() {
  let input;
  return h('form', { className: 'stack', onsubmit: submit(() => { const token = input.value; let ok = false; doing('connect', async () => { await api('POST', 'token', { token }); ok = true; Object.assign(state, { connected: true, changing: false }); }).then(() => ok && refresh()); }) },
    h('h2', null, state.changing ? 'Change token' : 'Connect to GitHub'),
    state.changing && h('div', null, `Connected as ${state.login}. The current token stays in use until GitHub accepts the new one. Your map is kept.`),
    h('ol', null,
      h('li', null, h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noreferrer' }, 'Create a fine-grained token'), ' on GitHub.'),
      h('li', null, 'Under Repository access, choose the repos you want on the map, or all of them.'),
      h('li', null, 'Under Permissions, add Issues and Contents, both with Read and write.'),
      h('li', null, 'Paste the token here.')),
    h('label', { className: 'field' }, 'Token', input = h('input', { type: 'password', required: true, autocomplete: 'off', 'data-k': 'token' })),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy }, state.busy === 'connect' ? 'Checking…' : state.changing ? 'Use this token' : 'Connect'),
      state.changing && h('button', { type: 'button', onclick: () => { state.changing = false; render(); } }, 'Cancel')),
    h('div', { className: 'soft small' }, 'The token is saved on this computer and only sent to GitHub.'));
}
const repoField = (label, hint, input) => h('div', { className: 'part' },
  h('label', { className: 'field' }, label, h('span', { className: 'soft small' }, hint, ' ', state.repos ? `${state.repos.length} ${state.repos.length === 1 ? 'repo' : 'repos'} to choose from.` : 'Loading your repos…'), input),
  h('datalist', { id: 'repos' }, (state.repos || []).map((r) => h('option', { value: r }))),
  h('a', { className: 'small', href: 'https://github.com/new', target: '_blank', rel: 'noreferrer' }, 'Create a repo on GitHub'));
function attachForm(p) {
  return h('form', { className: 'part', onsubmit: submit(() => doing('attach', async () => {
    const { project, warning, code } = await api('POST', 'projects/repo', { id: p.id, repo: state.attach });
    changes.replace(project); state.attach = ''; state.error = warning || '';
    if (code === REFUSED) state.instead = () => doing('settings', async () => { await api('PATCH', 'settings', { descriptions: 'map' }); state.descriptions = 'map'; });
  })) },
    repoField('Attach a GitHub repo', 'Then you can add issues and see progress.', h('input', { required: true, placeholder: 'owner/name', list: 'repos', autocomplete: 'off', value: state.attach, 'data-k': 'attach', oninput: (e) => { state.attach = e.target.value; } })),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy }, state.busy === 'attach' ? 'Attaching…' : 'Attach repo')));
}
function addProject(f, extra) {
  return doing('add', async () => {
    let project;
    try { ({ project } = await api('POST', 'projects', { ...f, ...extra })); } catch (e) {
      if (e.code === REFUSED) state.instead = () => addProject(f, { keepInMap: true });
      throw e;
    }
    if (extra?.keepInMap) state.descriptions = 'map';
    changes.add(project);
    Object.assign(state, { sel: project.id, part: null, group: null, adding: false, filter: 'all', form: blank(), draft: '', draftKind: '' });
    render(); reveal(); place();
    if (!project.repo) loadRepos();
  });
}
function addForm() {
  const f = state.form, areas = [...new Set(state.projects.map((p) => p.area))];
  const text = (key, props) => h('input', { value: f[key], 'data-k': 'form ' + key, oninput: (e) => { f[key] = e.target.value; }, ...props });
  const main = Object.keys(KIND).find((k) => f.kinds.includes(k));
  const name = text('name', { placeholder: f.repo.trim() ? 'Same as the repo' : '', required: !f.repo.trim(), maxLength: 80 });
  return h('form', { className: 'stack', onsubmit: submit(() => addProject(f)) },
    h('h2', null, 'Add project'),
    repoField('GitHub repo', 'Optional. You can attach one later.', text('repo', { placeholder: 'owner/name', list: 'repos', autocomplete: 'off', oninput: (e) => { f.repo = e.target.value; name.required = !f.repo.trim(); name.placeholder = f.repo.trim() ? 'Same as the repo' : ''; } })),
    h('label', { className: 'field' }, 'Name', name),
    descriptionField(state.descriptions === 'map' ? "Kept in the map. Leave it empty to show the repo's own." : "If you choose a repo, this becomes its description on GitHub. Leave it empty to keep the repo's own.", f.description, (e) => { f.description = e.target.value; }),
    h('label', { className: 'field' }, 'Group on the map', text('area', { required: true, placeholder: 'Such as House or Workshop', list: 'areas', autocomplete: 'off', maxLength: 40 })),
    h('datalist', { id: 'areas' }, areas.map((a) => h('option', { value: a }))),
    kindChoice(f, main ? `Issues without a category label count as ${KIND[main][0]}.` : 'Choose at least one.'),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !!state.busy || !main }, state.busy === 'add' ? 'Adding…' : 'Add to map'),
      h('button', { type: 'button', onclick: () => { state.adding = false; render(); } }, 'Cancel')));
}
function groupForm(name) {
  let input;
  const inside = state.projects.filter((p) => p.area === name);
  const close = () => { state.group = null; render(); };
  return h('div', { className: 'stack' },
    h('form', { className: 'stack', onsubmit: submit(() => renameGroup(name, input.value)) },
      h('h2', null, 'Edit group'),
      h('label', { className: 'field' }, 'Name', input = h('input', { required: true, maxLength: 40, value: name, autocomplete: 'off', 'data-k': 'group name' })),
      h('div', { className: 'group' }, h('button', { className: 'main' }, 'Rename'), h('button', { type: 'button', onclick: close }, 'Close'))),
    h('div', { className: 'group' }, h('button', { type: 'button', 'data-k': 'add here', onclick: () => startAdding(name) }, 'Add project to this group')),
    h('div', { className: 'part' }, h('h3', null, 'Projects in this group'), h('div', { className: 'soft small' }, 'To move one, type another group. A new name makes a new group.')),
    inside.map((p) => h('label', { className: 'field' }, p.name, h('input', { value: p.area, list: 'groups', maxLength: 40, autocomplete: 'off', 'data-k': 'move ' + p.id, 
      onblur: (e) => { if (!drawing) moveProject(p, e.target.value); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } }))),
    h('div', { className: 'part' }, h('h3', null, 'Place on the map'), h('div', { className: 'soft small' }, 'Drag the group to move it with its projects, or drag a single project. They snap to the grid, unless you hold Shift.'),
      Object.keys(state.positions).length > 0 && h('div', { className: 'group' }, h('button', { type: 'button', onclick: () => {
        if (!confirm('Let the app place all groups and projects again? The places you chose are lost.')) return;
        placeAutomatically(); render(); fit(); place();
      } }, 'Place everything automatically'))),
    h('datalist', { id: 'groups' }, [...new Set(state.projects.map((p) => p.area))].map((a) => h('option', { value: a }))));
}
const describeHint = (repo, isPrivate) => state.descriptions === 'map' ? 'Kept in the map, not on the repo.' : repo ? `Saved as the repo's description on GitHub.${isPrivate === false ? ' This repo is public, so anyone can read it.' : ''}` : 'Moves to the repo when you attach one.';
const descriptionField = (hint, value, oninput) => h('label', { className: 'field' }, 'Description', h('span', { className: 'soft small' }, 'Optional. ' + hint),
  h('textarea', { rows: 3, maxLength: 350, value, 'data-k': 'description', oninput }));
const kindChoice = (form, hint) => h('fieldset', null, h('legend', null, 'What does it involve?'), Object.entries(KIND).map(([id, [label, color]]) => h('label', { className: 'check' },
  h('input', { type: 'checkbox', 'data-k': 'kind ' + id, checked: form.kinds.includes(id), style: { accentColor: color }, onchange: () => { form.kinds = form.kinds.includes(id) ? form.kinds.filter((k) => k !== id) : [...form.kinds, id]; render(); } }), label)),
  hint && h('div', { className: 'soft small' }, hint));
function projectName(p) {
  const edit = state.edit?.id === p.id ? state.edit : null;
  if (!edit) return h('div', { className: 'title' }, h('h2', null, p.name),
    h('button', { type: 'button', 'data-k': 'edit', 'aria-label': `Edit ${p.name}`, onclick: () => { state.edit = { id: p.id, name: p.name, description: p.description, kinds: p.kinds }; render(); $('panel').querySelector('input').select(); } }, 'Edit'));
  const close = () => { state.edit = null; render(); $('panel').querySelector('[data-k=edit]')?.focus(); };
  return h('form', { className: 'stack', onkeydown: (e) => { if (e.key === 'Escape') close(); }, onsubmit: submit(() => {
    if (!changeKinds(p, edit.kinds)) return;
    // Separate changes, so one can fail without undoing the others.
    const name = edit.name.trim(), description = edit.description.replace(/\s+/g, ' ').trim();
    if (name && name !== p.name) change(p, { name }, `rename ${p.name} to ${name}`);
    if (description !== p.description) change(p, { description }, `save the description of ${name || p.name}`);
    close();
  }) },
    h('label', { className: 'field' }, 'Project name', h('input', { required: true, maxLength: 80, value: edit.name, autocomplete: 'off', 'data-k': 'project name', oninput: (e) => { edit.name = e.target.value; } })),
    descriptionField(describeHint(p.repo, p.isPrivate), edit.description, (e) => { edit.description = e.target.value; }),
    kindChoice(edit, edit.kinds.length ? '' : 'Choose at least one.'),
    h('div', { className: 'group' }, h('button', { className: 'main', disabled: !edit.kinds.length }, 'Save'), h('button', { type: 'button', onclick: close }, 'Cancel')),
    h('div', { className: 'small' }, h('button', { type: 'button', className: 'plain', 'data-k': 'remove project', onclick: () => {
      if (confirm(`Remove ${p.name} from the map?${p.repo ? ' Its repo and issues stay on GitHub.' : ''}`)) { state.edit = null; removeProject(p); }
    } }, 'Remove from map')));
}
function details(p) {
  const n = next(p), kind = state.part || state.draftKind || p.parts[0].kind;
  const row = (i) => h('div', { className: 'check' },
    h('input', { type: 'checkbox', id: 'i' + i.number, 'data-k': 'issue ' + i.number, checked: i.done, disabled: !!i.unsaved, style: { accentColor: KIND[i.kind][1] },
      onchange: (e) => tick(p, i, e.target.checked) }),
    h('span', null, h('label', { htmlFor: 'i' + i.number }, i.title), ' ', i.unsaved ? h('span', { className: 'soft' }, 'Saving…') : h('a', { href: i.url, target: '_blank', rel: 'noreferrer' }, '#' + i.number)));
  return h('div', { className: 'stack' },
    h('div', null, projectName(p), p.url ? h('a', { href: p.url, target: '_blank', rel: 'noreferrer' }, p.repo) : p.repo || 'No repo yet', h('div', { className: 'soft' }, ago(p.touched), ' ', badge(changes.status(p.id)))),
    p.description && state.edit?.id !== p.id && h('div', { className: 'about' }, p.description),
    p.error && h('div', { className: 'words' }, h('span', { className: 'wait', style: { display: 'block' } }, p.error)),
    h('div', { className: 'group', role: 'group', 'aria-label': 'Status' }, Object.entries(STATUS).map(([id, label]) => h('button', { type: 'button', 'data-k': 'status ' + id, 'aria-pressed': String(p.status === id), onclick: () => { if (p.status !== id) change(p, { status: id }, `set ${p.name} to ${label}`); } }, label))),
    n && !n.unsaved && h('label', { className: 'field' }, p.status === 'waiting' ? 'Waiting for' : 'Next step',
      h('select', { 'data-k': 'next', onchange: (e) => change(p, { next: Number(e.target.value) }, `change the next step for ${p.name}`) }, open(p).filter((i) => !i.unsaved).map((i) => h('option', { value: i.number, selected: i === n }, i.title)))),
    !p.repo && attachForm(p),
    p.repo && p.parts.map((part) => {
      const mine = p.issues.filter((i) => i.kind === part.kind), todo = mine.filter((i) => !i.done).slice(0, LISTED), done = mine.filter((i) => i.done).sort((a, b) => b.number - a.number).slice(0, 3);
      const more = part.open - todo.length;
      return h('section', { className: 'part' }, h('h3', null, h('span', null, KIND[part.kind][0]), h('span', null, total(part) ? `${part.closed} of ${total(part)} closed` : 'No issues yet')),
        h('div', { className: 'bar', style: { background: bar(part) } }), h('div', null, todo.map(row), done.map(row)),
        more > 0 && h('a', { href: p.url + '/issues', target: '_blank', rel: 'noreferrer' }, `${more} more open on GitHub`));
    }),
    p.url && h('form', { className: 'new', onsubmit: submit(() => { const title = state.draft.trim(); if (title) { state.draft = ''; create(p, title, state.part || state.draftKind || p.parts[0].kind); } }) },
      h('input', { 'aria-label': `New issue in ${KIND[kind][0]}`, placeholder: `New issue in ${KIND[kind][0]}`, maxLength: 256, value: state.draft, 'data-k': 'draft', oninput: (e) => { state.draft = e.target.value; } }),
      !state.part && h('select', { 'aria-label': 'Part for the new issue', 'data-k': 'draftKind', onchange: (e) => { state.draftKind = e.target.value; render(); } }, Object.entries(KIND).map(([id, [label]]) => h('option', { value: id, selected: id === kind }, label))),
      h('button', null, state.part ? `Create in ${KIND[kind][0]}` : 'Create on GitHub')),
    h('div', { className: 'foot small' }, state.part && p.kinds.length > 1 && h('button', { type: 'button', className: 'plain', 'data-k': 'remove part', onclick: () => {
      if (changeKinds(p, p.kinds.filter((k) => k !== state.part))) { state.part = null; render(); }
    } }, `Remove ${KIND[state.part][0]} from this project`), disconnect()));
}
const disconnect = () => h('button', { type: 'button', className: 'plain', onclick: () => {
  if (confirm('Disconnect from GitHub? The saved token is deleted from this computer. Your map is kept.')) doing('disconnect', async () => { await api('DELETE', 'token', {}); changes.reset([]); Object.assign(state, { connected: false, sel: null, adding: false, changing: false }); });
} }, `Disconnect ${state.login}`);
function drawPanel() {
  const p = current();
  $('panel').replaceChildren(
    !state.loaded ? h('p', { className: 'soft' }, 'Reading GitHub…')
      : state.connected === false || state.changing ? connectForm()
        : state.connected === null || state.problem ? h('div', { className: 'stack' }, h('h2', null, "Can't load the map"), h('div', null, state.problem || 'The message at the top says why.'),
          h('button', { type: 'button', className: 'main', disabled: !!state.busy, onclick: () => refresh() }, 'Try again'))
        : state.adding ? addForm()
          : state.projects.some((x) => x.area === state.group) ? groupForm(state.group)
          : p ? details(p)
            : state.projects.length ? h('div', { className: 'stack' }, h('h2', null, 'Nothing selected'), h('div', null, 'Click a project or a group on the map to see it here.'), h('div', { className: 'foot small' }, disconnect()))
            : h('div', { className: 'stack' }, h('h2', null, 'Start your map'), h('div', null, 'Add a project to see its issues and progress here.'), h('button', { type: 'button', className: 'main', onclick: () => startAdding() }, 'Add project'), h('div', { className: 'foot small' }, disconnect())));
}
// Saves finish at any moment, so hold the redraw while someone is mid-click or has a menu open.
let pressed = false, drawing = false, held = 0;
addEventListener('pointerdown', () => { pressed = true; }, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => setTimeout(() => { pressed = false; }), true);
const menuOpen = () => { try { return document.querySelector('select:open'); } catch { return null; } };
function soon() {
  clearTimeout(held);
  if (pressed || menuOpen()) held = setTimeout(soon, 100); else render();
}
addEventListener('beforeunload', (e) => { if (changes.pending()) e.preventDefault(); });
function render() {
  const all = changes.projects();
  state.projects = all.filter((p) => p.id !== MAP);
  ({ positions: state.positions, offsets: state.offsets } = all.find((p) => p.id === MAP) || { positions: {}, offsets: {} });
  // Start with the first project, unless the user chose to have none selected.
  if (!current()) state.sel = state.none ? null : state.projects[0]?.id ?? null;
  if (current()) { state.last = state.sel; state.none = false; }
  const was = document.activeElement, key = was?.dataset?.k, range = was?.type === 'text' || was?.type === 'textarea' ? [was.selectionStart, was.selectionEnd] : null, typed = key === 'token' || key === 'group name' || key?.startsWith('move ') ? was.value : null;
  drawing = true;
  try { drawTop(); drawMap(); if (!view.ready) { fit(); place(); view.ready = state.projects.length > 0; } drawPanel(); } finally { drawing = false; }
  const el = key && [...document.querySelectorAll('[data-k]')].find((x) => x.dataset.k === key);
  if (el) { el.focus({ preventScroll: true }); if (typed) el.value = typed; if (range) el.setSelectionRange(...range); }
}

// Moving around the map, and moving groups and projects on it
let drag = null;
const fingers = new Map(); // touch points on the map, by pointer id
const pinch = () => {
  const [[ax, ay], [bx, by]] = [...fingers.values()], box = $('map').getBoundingClientRect();
  return { apart: Math.max(1, Math.hypot(ax - bx, ay - by)), x: (ax + bx) / 2 - box.x, y: (ay + by) / 2 - box.y };
};
$('map').addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 2) { // a second finger turns a drag into a pinch, and puts back what was being dragged
      const moving = !!state.moving;
      drag = state.moving = null; $('map').classList.remove('moving'); $('world').classList.add('held');
      for (const id of fingers.keys()) $('map').setPointerCapture(id);
      if (moving) render();
    }
    if (fingers.size > 1) return;
  }
  if (drag || e.button !== 0) return;
  const key = e.target.closest('.area, .node')?.dataset.k;
  const area = L.areas.find((a) => 'area ' + a.name === key), node = L.nodes.find((n) => 'node ' + n.p.id === key), thing = area || node;
  if (!thing && e.target.closest('button')) return;
  drag = { id: e.pointerId, from: [e.clientX, e.clientY], view: [view.x, view.y], area, node, thing, moved: false, click: !thing && !e.target.closest('.twig, #legend, #zoom') };
  if (!thing) { $('map').setPointerCapture(e.pointerId); $('world').classList.add('held'); }
});
$('map').addEventListener('pointermove', (e) => {
  if (fingers.size > 1 && fingers.has(e.pointerId)) {
    const from = pinch(); fingers.set(e.pointerId, [e.clientX, e.clientY]); const to = pinch();
    if (fingers.size === 2) { view.x += to.x - from.x; view.y += to.y - from.y; zoom(to.apart / from.apart, to.x, to.y); }
    return;
  }
  if (e.pointerId !== drag?.id) return;
  const dx = e.clientX - drag.from[0], dy = e.clientY - drag.from[1], { area, node, thing } = drag;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) <= 4) return;
    drag.moved = true;
    // Everything gets a fixed place at the first move, so the rest stays where it is.
    if (thing) { $('map').setPointerCapture(e.pointerId); $('map').classList.add('moving'); drag.pins = places(node ? [node.g.name] : []); state.moving = structuredClone(drag.pins); }
  }
  if (!thing) { Object.assign(view, { x: drag.view[0] + dx, y: drag.view[1] + dy, auto: false }); return place(); }
  const step = e.shiftKey ? 1 : GRID, snap = (n) => Math.max(-20000, Math.min(20000, Math.round(n / step) * step)) || 0;
  const to = [snap(thing.x + dx / view.k), snap(thing.cy + dy / view.k)];
  if (area) state.moving.groups[area.name] = to;
  else { const [x, y] = drag.pins.groups[node.g.name]; state.moving.projects[node.p.id] = [to[0] - x, to[1] - y]; }
  drawMap();
});
for (const type of ['pointerup', 'pointercancel']) $('map').addEventListener(type, (e) => {
  if (fingers.delete(e.pointerId) && !drag && !fingers.size) $('world').classList.remove('held');
  if (e.pointerId !== drag?.id) return;
  const { area, node, thing, moved, click, pins } = drag, now = state.moving;
  drag = state.moving = null; $('world').classList.remove('held'); $('map').classList.remove('moving');
  if (thing && moved) {
    const place = (from) => area ? from.groups[area.name] : from.projects[node.p.id], at = place(now);
    if (type === 'pointerup' && String(at) !== String(place(pins))) { view.auto = false; moveOnMap(area ? { group: area.name } : { project: node.p.id }, at, pins); } else render();
  } else if (type === 'pointerup' && click && !moved && (state.sel !== null || state.group !== null)) { Object.assign(state, { sel: null, part: null, group: null, none: true }); render(); }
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
refresh().then(() => { if (current() && !current().repo) loadRepos(); setTimeout(() => $("world").classList.remove("held"), 50); }); // no slide-in on load
