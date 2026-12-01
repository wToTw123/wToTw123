import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const API = 'https://api.github.com';
const DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'short', day: 'numeric' });

export function escapeMarkdown(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\/g, '&#92;').replace(/\|/g, '&#124;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;').replace(/`/g, '&#96;').replace(/\*/g, '&#42;').replace(/_/g, '&#95;');
}

export function replaceSection(readme, name, content) {
  const start = `<!-- ${name}:START -->`;
  const end = `<!-- ${name}:END -->`;
  if (readme.split(start).length !== 2 || readme.split(end).length !== 2 || readme.indexOf(start) > readme.indexOf(end)) {
    throw new Error(`Missing, repeated, or reversed markers: ${name}`);
  }
  const from = readme.indexOf(start) + start.length;
  return readme.slice(0, from) + '\n' + content + '\n' + readme.slice(readme.indexOf(end));
}

export async function api(endpoint) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(`${API}${endpoint}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'wToTw123-profile',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
        },
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      continue;
    }
    if (response.ok) return response.json();
    if ((response.status >= 500 || response.status === 429) && attempt < 2) {
      await new Promise(resolve => setTimeout(resolve, 2000 * (attempt + 1)));
      continue;
    }
    throw new Error(`GitHub API returned ${response.status} for ${endpoint.split('?')[0]}`);
  }
}

export async function collectContributions(username, request = api) {
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(username)) throw new Error('Invalid profile username');
  const query = encodeURIComponent(`is:public is:pr is:merged author:${username} -user:${username}`);
  const items = [];
  let expected = 0;
  for (let page = 1; page <= 10; page++) {
    const result = await request(`/search/issues?q=${query}&per_page=100&sort=updated&order=desc&page=${page}`);
    if (result.incomplete_results || result.total_count > 1000) throw new Error('Search is incomplete; refusing to publish partial totals');
    if (page === 1) expected = result.total_count;
    if (result.total_count !== expected) throw new Error('Search changed during pagination; retry later');
    if (!Array.isArray(result.items)) throw new Error('Invalid GitHub search response');
    items.push(...result.items);
    if (items.length >= expected) break;
  }
  const unique = [...new Map(items.map(item => [item.html_url, item])).values()];
  if (unique.length !== expected) throw new Error('Search page count mismatch; refusing to publish partial totals');
  const candidates = unique.map(item => {
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(item.html_url);
    if (!match || !item.pull_request?.merged_at || !Number.isFinite(Date.parse(item.pull_request.merged_at))) throw new Error('Unexpected PR data');
    return { repository: match[1], number: Number(match[2]), title: String(item.title), url: item.html_url, mergedAt: item.pull_request.merged_at };
  });
  const repositories = new Map();
  for (const repository of new Set(candidates.map(pr => pr.repository))) {
    const meta = await request(`/repos/${repository}`);
    if (typeof meta.fork !== 'boolean' || typeof meta.owner?.login !== 'string') throw new Error('Invalid repository metadata');
    repositories.set(repository, !meta.fork && meta.owner.login.toLowerCase() !== username.toLowerCase());
  }
  return candidates.filter(pr => repositories.get(pr.repository)).sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt) || b.url.localeCompare(a.url));
}

export function renderProfile(readme, pullRequests, checkedAt) {
  const repoCount = new Set(pullRequests.map(pr => pr.repository.toLowerCase())).size;
  const stats = `**${pullRequests.length}** merged PRs · **${repoCount}** upstream repositories\n\n<sub>Public upstream contributions · Checked ${DATE.format(new Date(checkedAt))} · Excludes self-owned repositories and forks.</sub>`;
  const recent = pullRequests.slice(0, 5).map(pr => `| [${escapeMarkdown(pr.repository)}](https://github.com/${pr.repository}) | [#${pr.number} · ${escapeMarkdown(pr.title)}](${pr.url}) | ${DATE.format(new Date(pr.mergedAt))} |`);
  const table = recent.length ? ['| Project | Contribution | Merged |', '| :--- | :--- | :--- |', ...recent].join('\n') : 'No merged public upstream PRs yet.';
  return replaceSection(replaceSection(readme, 'PROFILE-STATS', stats), 'RECENT-PRS', table);
}

export async function updateProfile() {
  const username = process.env.PROFILE_USERNAME || 'wToTw123';
  const pullRequests = await collectContributions(username);
  const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const parts = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  const checkedAt = `${parts.year}-${parts.month}-${parts.day}T00:00:00+08:00`;
  const file = path.join(ROOT, 'README.md');
  const previous = await readFile(file, 'utf8');
  const next = renderProfile(previous, pullRequests, checkedAt);
  const snapshot = { username, checkedAt, mergedPullRequests: pullRequests.length, upstreamRepositories: new Set(pullRequests.map(pr => pr.repository.toLowerCase())).size, pullRequests };
  // All remote data and both marker pairs are validated before any local write.
  await writeFile(file, next);
  await writeFile(path.join(ROOT, 'assets/contributions.json'), JSON.stringify(snapshot, null, 2) + '\n');
  console.log(`Updated ${username}: ${pullRequests.length} merged PRs across ${snapshot.upstreamRepositories} upstream repositories.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await updateProfile();
