// A stand-in for GitHub, so tests and demos never touch real repos.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
const sha = (text) => createHash('sha1').update(text).digest('hex');
export function fakeGitHub(port = 0) {
  const issue = (number, title, label, done) => ({ number, title, labels: label ? [{ name: label }] : [], state: done ? 'closed' : 'open', html_url: `https://github.com/you/demo/issues/${number}`, updatedAt: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z' });
  const repos = {
    'you/greenhouse-monitor': [issue(1, 'Read the humidity sensor', null, true), issue(2, 'Alert on frost'), issue(3, 'Solder the second board', 'electronics'), issue(4, 'Test on a breadboard', 'electronics', true), issue(5, 'Print the case', 'build')],
    'you/recipe-box': [issue(1, 'Search by ingredient', null, true), issue(2, 'Import from a link')],
    'you/garden-shed': [issue(1, 'Lay the base', null, true), issue(2, 'Fit the roof <b>in dry weather</b>')],
  };
  Object.assign(repos, { 'you/ProgressMapData': [], 'you/other-notes': [], 'friend/their-map': [], 'friend/their-code': [] });
  // Tokens and the people they belong to. Signing in hands out more. person: who is signed in on GitHub's own site.
  const tokens = { github_pat_fake: 'you', github_pat_friend: 'friend', github_pat_stranger: 'stranger' }, codes = {}, renewals = {}, APP = { id: 'fake-app', secret: 'fake-secret' };
  const labels = {}, log = [], about = { 'you/recipe-box': 'All our recipes' }, files = {}, hidden = { noContents: false, public: false, delay: 0, fail: false, noIssues: 0, person: 'you', lasts: 28800, denies: false };
  const node = (i) => ({ number: i.number, title: i.title, url: i.html_url, updatedAt: i.updatedAt, labels: { nodes: i.labels } });
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const web = req.url.startsWith('/login/'), b = web ? Object.fromEntries(new URLSearchParams(raw)) : raw ? JSON.parse(raw) : {}, send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.url.startsWith('/_set?')) { for (const [k, v] of new URL(req.url, 'http://x').searchParams) hidden[k] = JSON.parse(v); return send(200, hidden); }
    if (hidden.delay) await new Promise((r) => setTimeout(r, hidden.delay));
    const { pathname: url, searchParams: q } = new URL(req.url, 'http://x');
    if (url === '/login/oauth/authorize') {
      const code = randomUUID(); codes[code] = { login: hidden.person, challenge: q.get('code_challenge'), to: q.get('redirect_uri') };
      const answer = hidden.denies ? { error: 'access_denied' } : { code };
      res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ ...answer, state: q.get('state') })}` }); return res.end();
    }
    if (url === '/login/oauth/access_token') {
      if (b.client_id !== APP.id || b.client_secret !== APP.secret) return send(200, { error: 'incorrect_client_credentials' });
      const old = renewals[b.refresh_token], found = codes[b.code];
      if (b.grant_type === 'refresh_token' ? !old : !found || found.to !== b.redirect_uri || found.challenge !== createHash('sha256').update(b.code_verifier || '').digest('base64url')) return send(200, { error: old || b.grant_type ? 'bad_refresh_token' : 'bad_verification_code' });
      const login = (old || found).login; delete codes[b.code]; delete renewals[b.refresh_token]; if (old) delete tokens[old.token];
      const token = 'ghu_' + randomUUID(), again = 'ghr_' + randomUUID(); tokens[token] = login; renewals[again] = { login, token };
      log.push(['SIGN IN', b.grant_type || 'code']);
      return send(200, { access_token: token, refresh_token: again, expires_in: hidden.lasts, refresh_token_expires_in: 15897600, token_type: 'bearer', scope: '' });
    }
    if (url === `/applications/${APP.id}/token`) { if (req.headers.authorization !== `Basic ${Buffer.from(`${APP.id}:${APP.secret}`).toString('base64')}`) return send(401, {}); delete tokens[b.access_token]; res.writeHead(204); return res.end(); }
    const token = req.headers.authorization?.replace('Bearer ', ''), login = Object.hasOwn(tokens, token) ? tokens[token] : null;
    if (!login) return send(401, { message: 'Bad credentials' });
    const sees = (name) => name?.startsWith(login + '/');
    if (hidden.failReads && url === '/graphql') return send(500, { message: 'Read failed' });
    if (hidden.fail && req.method !== 'GET' && url !== '/graphql') return send(500, { message: 'Server Error' });
    if (req.method !== 'GET' && url !== '/graphql') log.push([req.method, url, b]);
    if (url === '/user') return send(200, { login });
    const all = () => Object.keys(repos).filter(sees).map((full_name) => ({ full_name, archived: false, has_issues: true, private: !/recipe-box/.test(full_name), permissions: { push: true } }));
    if (url === '/user/repos') return token.startsWith('ghu_') ? send(500, {}) : send(200, all());
    if (url === '/user/installations') return send(200, { total_count: 1, installations: [{ id: 7 }] });
    if (url === '/user/installations/7/repositories') return send(200, { total_count: all().length, repositories: all() });
    if (url === '/graphql') {
      const data = {};
      for (let i = 0; b.variables[`o${i}`]; i++) {
        const full = `${b.variables[`o${i}`]}/${b.variables[`n${i}`]}`, list = sees(full) && repos[full];
        const pick = (state, label) => list.filter((x) => x.state === state && (!label || x.labels.some((l) => l.name === label)));
        const conn = (l) => ({ totalCount: l.length, nodes: l.map(node) });
        data[`r${i}`] = list ? { url: 'https://github.com/you/demo', description: about[`${b.variables[`o${i}`]}/${b.variables[`n${i}`]}`] || null, isPrivate: i > 0, pushedAt: '2026-12-21T10:00:00Z', hasIssuesEnabled: true, open: conn(pick('open')), closed: conn(pick('closed')),
          ...Object.fromEntries(['code', 'electronics', 'build'].flatMap((k) => [[`${k}Open`, conn(pick('open', k))], [`${k}Closed`, conn(pick('closed', k))]])) } : null;
      }
      return send(200, { data });
    }
    const named = url.match(/^\/repos\/([^/]+\/[^/]+)$/)?.[1];
    if (named) return repos[named] && sees(named) ? send(200, { private: !hidden.public, has_issues: true }) : send(404, { message: 'Not Found' });
    const [, holder, name] = url.match(/^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/) || [];
    if (name) {
      if (!sees(holder)) return send(404, { message: 'Not Found' });
      if (hidden.noContents) return send(403, { message: 'Resource not accessible by personal access token' });
      const key = `${holder}/${name}`, now = files[key];
      if (req.method === 'GET') return now === undefined ? send(404, { message: 'Not Found' }) : send(200, { sha: sha(now), content: Buffer.from(now).toString('base64').replace(/.{60}/g, '$&\n') });
      if (now !== undefined && !b.sha) return send(422, { message: '"sha" wasn\'t supplied.' });
      if (now !== undefined && b.sha !== sha(now)) return send(409, { message: `${name} does not match` });
      files[key] = Buffer.from(b.content, 'base64').toString(); return send(200, { content: { sha: sha(files[key]) } });
    }
    const [, repo, what, number] = url.match(/^\/repos\/([^/]+\/[^/]+)\/(labels|issues)(?:\/([^/]+))?$/) || [];
    if (!repos[repo] || !sees(repo)) return send(404, { message: 'Not Found' });
    if (hidden.noIssues && repo === 'you/ProgressMapData') return send(hidden.noIssues, { message: 'No issues here' });
    if (what === 'labels' && req.method === 'PATCH') {
      const old = decodeURIComponent(number); if (!labels[repo + old]) return send(404, { message: 'Not Found' });
      delete labels[repo + old]; labels[repo + b.new_name] = true;
      for (const i of repos[repo]) for (const l of i.labels) if (l.name === old) l.name = b.new_name;
      return send(200, {});
    }
    if (what === 'labels') { const key = repo + b.name; if (labels[key]) return send(422, { message: 'Validation Failed' }); labels[key] = true; return send(201, {}); }
    if (req.method === 'GET') return send(200, q.get('page') > 1 ? [] : repos[repo].filter((i) => q.get('state') === 'all' || i.state === 'open'));
    if (req.method === 'POST') { const made = issue(repos[repo].length + 1, b.title); made.body = b.body; made.labels = b.labels.map((name) => ({ name })); repos[repo].push(made); return send(201, made); }
    const found = repos[repo].find((i) => i.number === Number(number)); Object.assign(found, b, b.labels && { labels: b.labels.map((name) => ({ name })) }); send(200, found);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, log, repos, files, about, hidden, tokens, APP, close: () => server.close() })));
}
if (process.argv[1] === import.meta.filename) console.log('Fake GitHub:', (await fakeGitHub(4790)).url);
