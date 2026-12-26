// Shows edits at once and saves them in the background.
// "saved" is what GitHub has confirmed. The visible list is that plus every edit still on its way,
// so undoing a failed edit is just dropping it.
const SHOW_SAVED = 3000;

export function createChanges(changed) {
  let saved = [], waiting = [], failures = [], barrier = Promise.resolve();
  const last = new Map(); // the latest save per project, so edits to one project go out in order
  const recent = new Map(); // projects whose save just finished

  // A change is { keys, what, apply(projects), send(), settle?(projects, answer), failed?(error), all? }.
  function run(change) {
    waiting.push(change);
    for (const r of change.keys) recent.delete(r);
    const before = change.all ? Promise.all([barrier, ...last.values()]) : Promise.all(change.keys.map((r) => last.get(r) || barrier));
    const save = before.then(() => change.send()).then((answer) => {
      saved = (change.settle || change.apply)(saved, answer);
      waiting = waiting.filter((c) => c !== change);
      const mark = {};
      for (const r of change.keys) recent.set(r, mark);
      setTimeout(() => { for (const r of change.keys) if (recent.get(r) === mark) recent.delete(r); changed(); }, SHOW_SAVED);
    }, (error) => {
      waiting = waiting.filter((c) => c !== change);
      failures.push({ change, message: error.message, code: error.code });
      change.failed?.(error);
    }).then(changed);
    if (change.all) { last.clear(); barrier = save; } else for (const r of change.keys) last.set(r, save);
    changed();
    return save;
  }
  // Reads and other whole-map work wait for saves in progress, and later saves wait for them.
  function alone(fn) {
    const work = Promise.all([barrier, ...last.values()]).then(fn);
    last.clear(); barrier = work.catch(() => {});
    return work;
  }
  return {
    run, alone,
    reset: (projects) => { saved = projects; },
    add: (project) => { saved = [...saved, project]; },
    replace: (project) => { saved = saved.map((p) => p.id === project.id ? project : p); },
    projects: () => waiting.reduce((list, c) => c.apply(list), saved),
    pending: () => waiting.length,
    status: (key) => waiting.some((c) => c.keys.includes(key)) ? 'saving' : failures.some((f) => f.change.keys.includes(key)) ? 'failed' : recent.has(key) ? 'saved' : '',
    overall: () => waiting.length ? 'saving' : failures.length ? 'failed' : recent.size ? 'saved' : '',
    failures: () => failures,
    dismiss: (f) => { failures = failures.filter((x) => x !== f); changed(); },
    retry: (f) => { failures = failures.filter((x) => x !== f); return run(f.change); },
  };
}
