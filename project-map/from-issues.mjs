// Reads the project list the way it was kept before map.json: one open issue per project, and one
// called "Map settings". Only used once, to create map.json. It never changes the issues.
import { call } from './github.mjs';

const labelled = (labels, prefix) => labels.find((l) => l.toLowerCase().startsWith(prefix + ':'))?.slice(prefix.length + 1).trim();
const line = (body, key) => body.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'im'))?.[1];

export async function readOldIssues(token, name) {
  const issues = [];
  for (let page = 1; ; page++) {
    const batch = await call(token, 'GET', `/repos/${name}/issues?state=open&sort=created&direction=asc&per_page=100&page=${page}`);
    issues.push(...batch.filter((i) => !i.pull_request).map((i) => ({ ...i, body: i.body || '', labels: i.labels.map((l) => l.name ?? l) })));
    if (batch.length < 100) break;
  }
  const projects = [];
  for (const { number, title, body, labels } of issues) {
    if (line(body, 'Repo') === undefined) continue; // not a project
    const repo = line(body, 'Repo').match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1] || null;
    if (repo && projects.some((p) => p.repo?.toLowerCase() === repo.toLowerCase())) continue;
    const parts = [...new Set((line(body, 'Parts') || '').toLowerCase().split(/[\s,]+/))].filter((k) => ['code', 'electronics', 'build'].includes(k));
    const status = labelled(labels, 'status')?.toLowerCase(), description = line(body, 'Description');
    projects.push({
      id: number, name: title, ...(description !== undefined && { description }), group: labelled(labels, 'group') || 'Other', status: ['waiting', 'resting'].includes(status) ? status : 'moving',
      repo, parts: parts.length ? parts : ['code'], nextIssue: Number(line(body, 'Next step')?.match(/(?:#|\/issues\/)(\d+)$/)?.[1]) || null,
    });
  }
  const settings = issues.find((i) => line(i.body, 'Repo') === undefined && line(i.body, 'Descriptions') !== undefined)?.body;
  if (!projects.length && !settings) return null;
  const places = [...(settings || '').matchAll(/^Position of (.+): (-?\d{1,5}), (-?\d{1,5})[ \t]*\r?$/gim)];
  return {
    settings: { descriptions: settings && line(settings, 'Descriptions').toLowerCase() === 'map' ? 'map' : 'repo' },
    groups: places.map(([, group, x, y]) => ({ name: group, position: [Number(x), Number(y)] })), projects,
  };
}
