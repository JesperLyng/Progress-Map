// Who is using the app: someone signed in with GitHub, or a token.
// On your own computer a saved token is the backup when nobody is signed in. On a server it never is:
// there, pasting a token is just another way to sign in, for that browser only.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { ALLOWED, BASE, HOSTED, SIGN_IN } from './config.mjs';
import { authorizeUrl, cancelToken, exchange, GitHubError, whoAmI } from './github.mjs';
import { forgetToken, loadSessions, loadToken, saveSessions, saveToken } from './store.mjs';

const DAYS = 30, EARLY = 5 * 60e3; // renew a little before GitHub's access runs out
const PREFIX = HOSTED ? '__Host-' : ''; // browsers only accept that prefix on secure cookies for this exact site
const SESSION = PREFIX + 'progress-map', FLOW = PREFIX + 'progress-map-signin', CALLBACK = BASE + '/auth/callback';
const random = () => randomBytes(32).toString('base64url');
const hash = (text) => createHash('sha256').update(text).digest('base64url');
const equal = (a, b) => timingSafeEqual(Buffer.from(hash(String(a))), Buffer.from(hash(String(b))));
const allowed = (login) => !ALLOWED.length || ALLOWED.includes(login.toLowerCase());

export const cookie = (name, value, seconds) => `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${HOSTED ? '; Secure' : ''}`;
const read = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(name + '='))?.slice(name.length + 1) || '';

// Sessions: hash of the cookie -> { login, kind, token, refresh, expires, ends }. The file is encrypted with a key
// made from the app's client secret, so the file alone is useless, and a new secret signs everyone out.
const key = SIGN_IN && Buffer.from(hkdfSync('sha256', SIGN_IN.secret, '', 'progress-map sessions', 32));
function lock(text) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), out = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), out]).toString('base64');
}
function unlock(text) {
  const all = Buffer.from(text, 'base64'), d = createDecipheriv('aes-256-gcm', key, all.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(all.subarray(12, 28));
  return Buffer.concat([d.update(all.subarray(28)), d.final()]).toString('utf8');
}
const sessions = new Map(), renewing = new Map();
if (key) {
  const saved = await loadSessions();
  if (saved) try { for (const [k, s] of JSON.parse(unlock(saved))) sessions.set(k, s); } catch { console.warn("Saved sign-ins couldn't be read, so everyone has to sign in again."); }
}
let writing = Promise.resolve();
function persist() {
  for (const [k, s] of sessions) if (s.ends < Date.now()) sessions.delete(k);
  writing = writing.then(() => saveSessions(lock(JSON.stringify([...sessions])))).catch((e) => console.error("Sign-ins couldn't be saved:", e.message));
  return writing;
}
async function begin(ctx, session) {
  await end(ctx);
  const id = random();
  sessions.set(hash(id), { ...session, ends: Date.now() + DAYS * 864e5 });
  ctx.cookies.push(cookie(SESSION, id, DAYS * 86400));
  await persist();
}
async function end(ctx) {
  const k = hash(read(ctx.req, SESSION)), s = sessions.get(k);
  if (!s) return;
  sessions.delete(k);
  await persist();
  if (s.kind === 'github') await cancelToken(SIGN_IN, s.token).catch(() => {}); // it runs out by itself anyway
}
// Renewing cancels the old access, so requests that arrive together share one renewal.
function renew(k, s) {
  if (!renewing.has(k)) renewing.set(k, exchange(SIGN_IN, { grant_type: 'refresh_token', refresh_token: s.refresh }).then(
    async (grant) => { Object.assign(s, grant); await persist(); return s; },
    async (e) => { if (!e.refused) throw e; sessions.delete(k); await persist(); return null; },
  ).finally(() => renewing.delete(k)));
  return renewing.get(k);
}

let saved = HOSTED ? null : await loadToken(), savedLogin = null;
export const hasSavedToken = () => !!saved;

// { token, login, kind, session } or null.
export async function identify(req) {
  const id = SIGN_IN && read(req, SESSION), k = id && hash(id);
  let s = k && sessions.get(k);
  if (s && (s.ends < Date.now() || !allowed(s.login))) { sessions.delete(k); await persist(); s = null; }
  if (s?.expires && s.expires - EARLY < Date.now()) s = await renew(k, s);
  if (s) return { token: s.token, login: s.login, kind: s.kind, session: true };
  if (!saved) return null;
  return { token: saved, login: savedLogin ??= await whoAmI(saved), kind: 'token', session: false };
}

export function startSignIn(ctx) {
  const state = random(), verifier = random();
  ctx.cookies.push(cookie(FLOW, `${state}.${verifier}`, 600));
  return authorizeUrl(SIGN_IN, { redirect_uri: CALLBACK, state, code_challenge: hash(verifier), code_challenge_method: 'S256' });
}
// Returns what went wrong, or nothing.
export async function finishSignIn(ctx, params) {
  const [state, verifier] = read(ctx.req, FLOW).split('.');
  ctx.cookies.push(cookie(FLOW, '', 0));
  // The answer must belong to a sign-in that this browser started.
  if (!state || !verifier || !equal(params.get('state'), state)) return 'expired';
  if (params.get('error')) return 'denied';
  if (!params.get('code')) return 'failed';
  let grant, login;
  try {
    grant = await exchange(SIGN_IN, { code: params.get('code'), redirect_uri: CALLBACK, code_verifier: verifier });
    login = await whoAmI(grant.token);
  } catch (e) { console.error('Signing in failed:', e.message); return 'failed'; }
  if (!allowed(login)) { await cancelToken(SIGN_IN, grant.token).catch(() => {}); return 'not-allowed'; }
  await begin(ctx, { login, kind: 'github', ...grant });
}

let tries = [];
export async function useToken(ctx, candidate) {
  if (HOSTED) {
    tries = tries.filter((t) => t > Date.now() - 6e5);
    if (tries.length >= 30) throw new GitHubError('Too many tokens were tried. Wait ten minutes, or sign in with GitHub.', 429);
    tries.push(Date.now());
  }
  const login = await whoAmI(candidate);
  if (!HOSTED) { await saveToken(candidate); saved = candidate; savedLogin = login; return login; }
  if (!allowed(login)) throw new GitHubError("That GitHub account isn't allowed to use this map.", 403);
  await begin(ctx, { login, kind: 'token', token: candidate });
  return login;
}
export async function signOut(ctx) { await end(ctx); ctx.cookies.push(cookie(SESSION, '', 0)); }
export async function dropSavedToken() { if (HOSTED) return; await forgetToken(); saved = savedLogin = null; }
