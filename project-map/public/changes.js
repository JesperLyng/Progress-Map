// Shows edits at once and saves them in the background.
// "saved" is what GitHub has confirmed. The visible list is that plus every edit still on its way,
// so undoing a failed edit is just dropping it.
const SHOW_SAVED = 3000;

export function createChanges(changed) {
  let saved = [], waiting = [], failures = [], barrier = Promise.resolve();
  const last = new Map(); // the latest save per repo, so edits to one project go out in order
  const recent = new Map(); // repos whose save just finished

  // A change is { repos, what, apply(projects), send(), settle?(projects, answer), failed?(error), all? }.
  function run(change) {
    waiting.push(change);
    for (const r of change.repos) recent.delete(r);
    const before = change.all ? Promise.all([barrier, ...last.values()]) : Promise.all(change.repos.map((r) => last.get(r) || barrier));
    const save = before.then(() => change.send()).then((answer) => {
      saved = (change.settle || change.apply)(saved, answer);
      waiting = waiting.filter((c) => c !== change);
      const mark = {};
      for (const r of change.repos) recent.set(r, mark);
      setTimeout(() => { for (const r of change.repos) if (recent.get(r) === mark) recent.delete(r); changed(); }, SHOW_SAVED);
    }, (error) => {
      waiting = waiting.filter((c) => c !== change);
      failures.push({ change, message: error.message });
      change.failed?.(error);
    }).then(changed);
    if (change.all) { last.clear(); barrier = save; } else for (const r of change.repos) last.set(r, save);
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
    projects: () => waiting.reduce((list, c) => c.apply(list), saved),
    pending: () => waiting.length,
    status: (repo) => waiting.some((c) => c.repos.includes(repo)) ? 'saving' : failures.some((f) => f.change.repos.includes(repo)) ? 'failed' : recent.has(repo) ? 'saved' : '',
    overall: () => waiting.length ? 'saving' : failures.length ? 'failed' : recent.size ? 'saved' : '',
    failures: () => failures,
    dismiss: (f) => { failures = failures.filter((x) => x !== f); changed(); },
    retry: (f) => { failures = failures.filter((x) => x !== f); return run(f.change); },
  };
}
