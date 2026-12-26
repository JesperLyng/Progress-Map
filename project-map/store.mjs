// What stays on this computer, or on the server: the token or sign-ins, and which repo each person's map is in.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const DIR = process.env.MAP_DATA || path.join(import.meta.dirname, 'data');
const TOKEN = path.join(DIR, 'token'), SESSIONS = path.join(DIR, 'sessions'), HOMES = path.join(DIR, 'homes.json');
// Written beside the old file and then swapped in, so a crash can't leave half a file.
async function write(file, text) {
  await mkdir(DIR, { recursive: true });
  await writeFile(file + '.new', text, { mode: 0o600 });
  await rename(file + '.new', file);
}
const missing = (e) => { if (e.code !== 'ENOENT') throw e; return null; };

// On Windows the token file is encrypted for this Windows user (DPAPI).
function dpapi(action, input) {
  const [read, write] = action === 'Protect'
    ? ['[Text.Encoding]::UTF8.GetBytes($in)', '[Convert]::ToBase64String($out)']
    : ['[Convert]::FromBase64String($in)', '[Text.Encoding]::UTF8.GetString($out)'];
  const script = `$ErrorActionPreference='Stop'; [void][Reflection.Assembly]::LoadWithPartialName('System.Security'); $in=[Console]::In.ReadToEnd().Trim(); $out=[Security.Cryptography.ProtectedData]::${action}(${read},$null,'CurrentUser'); [Console]::Out.Write(${write})`;
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', (code) => code === 0 && out ? resolve(out) : reject(new Error("Windows couldn't protect or read the saved token.")));
    p.stdin.end(input);
  });
}
const windows = process.platform === 'win32';

export async function loadToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  const saved = await readFile(TOKEN, 'utf8').catch(missing);
  if (!saved) return null;
  return windows ? dpapi('Unprotect', saved).catch(() => null) : saved;
}
export async function saveToken(token) {
  await write(TOKEN, windows ? await dpapi('Protect', token) : token);
}
export const forgetToken = () => rm(TOKEN, { force: true });

export const loadSessions = () => readFile(SESSIONS, 'utf8').catch(missing); // encrypted by auth.mjs
export const saveSessions = (text) => write(SESSIONS, text);

// { login: 'owner/repo' }
let homes = null, writing = Promise.resolve();
const allHomes = async () => homes ??= JSON.parse(await readFile(HOMES, 'utf8').catch(missing) || '{}');
export const homeOf = async (login) => { const all = await allHomes(); return Object.hasOwn(all, login) ? all[login] : null; };
export async function saveHome(login, repo) {
  Object.assign(await allHomes(), { [login]: repo });
  await (writing = writing.catch(() => {}).then(() => write(HOMES, JSON.stringify(homes, null, 2))));
}
