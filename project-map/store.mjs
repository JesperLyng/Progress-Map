// What stays on this computer: the token.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const DIR = process.env.MAP_DATA || path.join(import.meta.dirname, 'data');
const PROJECTS = path.join(DIR, 'projects.json'), TOKEN = path.join(DIR, 'token');
const missing = (e) => { if (e.code !== 'ENOENT') throw e; return null; };

// Earlier versions kept the project list here. It now lives on GitHub (see cards.mjs).
export async function oldProjects() {
  const text = await readFile(PROJECTS, 'utf8').catch(missing);
  return text ? JSON.parse(text) : null;
}
export const retireOldProjects = () => rename(PROJECTS, path.join(DIR, 'projects.before-github.json'));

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
  await mkdir(DIR, { recursive: true });
  await writeFile(TOKEN, windows ? await dpapi('Protect', token) : token, { mode: 0o600 });
}
export const forgetToken = () => rm(TOKEN, { force: true });
