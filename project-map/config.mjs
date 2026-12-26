// Settings from the environment, or from a .env file next to this one. README.md explains them.
import path from 'node:path';

try { process.loadEnvFile(path.join(import.meta.dirname, '.env')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const env = (name) => (process.env[name] || '').trim();
const stop = (message) => { console.error(message); process.exit(1); };

export const PORT = Number(env('PORT')) || 4780;

// Signing in with GitHub needs a GitHub App.
const app = { id: env('GITHUB_CLIENT_ID'), secret: env('GITHUB_CLIENT_SECRET'), slug: env('GITHUB_APP_SLUG') };
const given = Object.values(app).filter(Boolean).length;
if (given && given < 3) stop('Signing in needs all of GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP_SLUG.');
export const SIGN_IN = given ? app : null;

// With PUBLIC_URL the app runs on a server: everyone has to connect as themselves, and only the people listed get in.
let base = `http://localhost:${PORT}`;
export const HOSTED = !!env('PUBLIC_URL');
if (HOSTED) {
  const url = URL.parse(env('PUBLIC_URL'));
  if (url?.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) stop('PUBLIC_URL must be an https address without a path, such as https://map.example.com.');
  base = url.origin;
}
export const BASE = base;
export const ALLOWED = env('ALLOWED_USERS').toLowerCase().split(/[\s,]+/).filter(Boolean);
if (HOSTED && !ALLOWED.length) stop('Set ALLOWED_USERS to the GitHub usernames that may use the map.');
if (HOSTED && !SIGN_IN) stop('On a server, signing in with GitHub has to be set up. Set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP_SLUG.');
if (HOSTED && env('GITHUB_TOKEN')) console.warn('GITHUB_TOKEN is ignored on a server, because every visitor would be using it.');

export const HOSTS = HOSTED ? [new URL(BASE).host] : [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
export const ORIGINS = HOSTED ? [BASE] : HOSTS.map((h) => `http://${h}`);
export const LISTEN = env('HOST') && HOSTED ? env('HOST') : HOSTED ? '0.0.0.0' : '127.0.0.1'; // on your own computer, never reachable from outside
