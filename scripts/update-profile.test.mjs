import test from 'node:test';
import assert from 'node:assert/strict';
import { collectContributions, renderProfile, replaceSection } from './update-profile.mjs';

const pr = (id, repo = 'upstream/tool') => ({ html_url: `https://github.com/${repo}/pull/${id}`, title: 'fix: [edge] | <input>', pull_request: { merged_at: '2026-11-19T16:09:19Z' } });
const source = 'Manual introduction\n<!-- PROFILE-STATS:START -->\nold\n<!-- PROFILE-STATS:END -->\nManual selection\n<!-- RECENT-PRS:START -->\nold\n<!-- RECENT-PRS:END -->';

test('collects every search page and excludes self-owned and fork repositories', async () => {
  const calls = [];
  const result = await collectContributions('wToTw123', async endpoint => {
    calls.push(endpoint);
    if (endpoint.startsWith('/search')) return { total_count: 101, incomplete_results: false, items: endpoint.endsWith('page=1') ? Array.from({ length: 100 }, (_, i) => pr(i + 1)) : [pr(101, 'upstream/fork')] };
    return { fork: endpoint.endsWith('/fork'), owner: { login: 'upstream' } };
  });
  assert.equal(result.length, 100);
  assert.equal(calls.filter(call => call.startsWith('/search')).length, 2);
  const self = await collectContributions('wToTw123', async endpoint => endpoint.startsWith('/search') ? { total_count: 1, incomplete_results: false, items: [pr(1)] } : { fork: false, owner: { login: 'WTOTW123' } });
  assert.deepEqual(self, []);
});

test('rejects incomplete searches and duplicate pages instead of publishing low totals', async () => {
  await assert.rejects(collectContributions('wToTw123', async () => ({ incomplete_results: true, total_count: 8, items: [] })), /incomplete/);
  await assert.rejects(collectContributions('wToTw123', async () => ({ incomplete_results: false, total_count: 2, items: [pr(1), pr(1)] })), /mismatch/);
});

test('preserves editorial content, escapes remote titles and uses UTC+8 dates', () => {
  const result = renderProfile(source, [{ repository: 'upstream/tool', number: 1, title: 'fix: [edge] | <input>', url: 'https://github.com/upstream/tool/pull/1', mergedAt: '2026-11-19T16:09:19Z' }], '2026-12-01T00:00:00+08:00');
  assert.match(result, /^Manual introduction/);
  assert.match(result, /Manual selection/);
  assert.match(result, /Nov 20, 2026/);
  assert.match(result, /&#91;edge&#93; &#124; &lt;input&gt;/);
  assert.match(result, /\*\*1\*\* merged PRs/);
});

test('refuses malformed marker pairs before updating a document', () => {
  assert.throws(() => replaceSection(source + '\n<!-- PROFILE-STATS:START -->', 'PROFILE-STATS', 'new'), /markers/);
  assert.throws(() => replaceSection('<!-- PROFILE-STATS:END --><!-- PROFILE-STATS:START -->', 'PROFILE-STATS', 'new'), /markers/);
});
