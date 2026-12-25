import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChanges } from './public/changes.js';

const later = () => { let done, fail; const promise = new Promise((a, b) => { done = a; fail = b; }); return { promise, done, fail }; };
const tidy = () => new Promise((r) => setImmediate(r));
const setup = () => { const c = createChanges(() => {}); c.reset([{ repo: 'a', n: 0, s: '' }, { repo: 'b', n: 0, s: '' }]); return c; };
const set = (repo, fields, send) => ({ repos: [repo], what: 'x', apply: (l) => l.map((p) => p.repo === repo ? { ...p, ...fields } : p), send });
const a = (c) => c.projects().find((p) => p.repo === 'a');

test('an edit shows at once, then counts as saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = setup(), w = later(), save = c.run(set('a', { n: 1 }, () => w.promise));
  assert.deepEqual([a(c).n, c.status('a'), c.status('b')], [1, 'saving', '']);
  w.done(); await save;
  assert.deepEqual([a(c).n, c.status('a')], [1, 'saved']);
  t.mock.timers.tick(3000);
  assert.equal(c.status('a'), '');
});
test('a failed edit is undone, others stay, and it can be retried', async () => {
  const c = setup(); let ok = false;
  const first = c.run(set('a', { n: 1 }, async () => { if (!ok) throw new Error('no'); }));
  const second = c.run(set('a', { s: 'kept' }, async () => {}));
  await Promise.all([first, second]);
  assert.deepEqual(a(c), { repo: 'a', n: 0, s: 'kept' });
  assert.deepEqual([c.status('a'), c.failures()[0].message], ['failed', 'no']);
  ok = true; await c.retry(c.failures()[0]);
  assert.deepEqual([a(c).n, c.failures().length], [1, 0]);
});
test('edits to one project go in order, other projects do not wait', async () => {
  const c = setup(), w = later(), sent = [];
  c.run(set('a', { n: 1 }, () => { sent.push('a1'); return w.promise; }));
  c.run(set('a', { n: 2 }, async () => { sent.push('a2'); }));
  c.run(set('b', { n: 3 }, async () => { sent.push('b'); }));
  await tidy();
  assert.deepEqual([sent, a(c).n], [['a1', 'b'], 2]);
  w.done(); await tidy();
  assert.deepEqual(sent, ['a1', 'b', 'a2']);
});
test('a refresh waits for saves, and later saves wait for it', async () => {
  const c = setup(), w = later(), log = [];
  c.run(set('a', { n: 1 }, () => w.promise));
  const read = c.alone(async () => { log.push('read'); c.reset([{ repo: 'a', n: 1, s: 'fresh' }]); });
  c.run(set('a', { n: 5 }, async () => { log.push('save'); }));
  await tidy();
  assert.deepEqual([log, a(c).n], [[], 5]);
  w.done(); await read; await tidy();
  assert.deepEqual([log, a(c)], [['read', 'save'], { repo: 'a', n: 5, s: 'fresh' }]);
});
