import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ScoresheetsClient } from '../src/client.js';

const [url, credentialsFile] = process.argv.slice(2);
assert(url && credentialsFile, 'Usage: npm run verify -- <local-origin> <owner-credentials-file>');
assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname), 'Run this check against a disposable local backend');
const { username, code } = JSON.parse(await readFile(credentialsFile, 'utf8'));

const suffix = randomUUID().slice(0, 8);
const owner = new ScoresheetsClient({ url, username, code });
const group = await owner.request('groups', { method: 'POST', body: { name: `MCP ${suffix}` } });
const post = (resource, body) => owner.request(`groups/${group.id}/${resource}`, { method: 'POST', body });
await post('members', { username: `ann-${suffix}`, name: 'Ann' });
await post('members', { username: `bob-${suffix}`, name: 'Bob' });
await post('games', {
  name: 'Farm', scoring: { engineId: 'final-total', ranking: 'highest' }, playMode: 'competitive',
  scoreCategories: ['Animals', 'Crops'], categoryScoring: 'final-total',
});

const mcp = new Client({ name: 'scoresheets-verify', version: '1.0.0' });
await mcp.connect(new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
  env: { SCORESHEETS_URL: url, SCORESHEETS_USERNAME: username, SCORESHEETS_CODE: code },
}));
const call = async (name, input = {}) => {
  const { content, isError } = await mcp.callTool({ name, arguments: { ...(name !== 'list_groups' && { group: group.name }), ...input } });
  return isError ? { error: content[0].text } : JSON.parse(content[0].text);
};
const players = [{ name: 'Ann' }, { name: 'Bob' }];

try {
  assert((await mcp.listTools()).tools.length === 9);
  assert((await call('list_groups')).groups.some(({ id }) => id === group.id));
  assert((await call('get_group')).games.some(({ name, scoreField }) => name === 'Farm' && scoreField === 'scores'));

  const take5 = await call('record_session', { game: 'Take 5!', players: [...players, { name: 'Gus', guest: true }], rounds: [{ Ann: '5+3', Bob: 2, Gus: 0 }] });
  assert.deepEqual(take5.players.map(({ total }) => total), [8, 2, 0]);
  const appended = await call('update_session', { sessionId: take5.id, mode: 'append', rounds: [{ Ann: 0, Bob: 1, Gus: 20 }] });
  assert.deepEqual(appended.players.map(({ total }) => total), [8, 3, 20]);
  assert.equal(appended.revision, 2);
  const replaced = await call('update_session', { sessionId: take5.id, mode: 'replace', rounds: [{ Ann: 1, Bob: 2, Gus: 3 }] });
  assert.equal(replaced.rounds.length, 1);

  const farm = await call('record_session', { game: 'farm', players, scores: { Ann: { Animals: 4, Crops: 1 }, Bob: { Animals: 2, Crops: 2 } } });
  assert.deepEqual(farm.players.map(({ total }) => total), [5, 4]);
  const pig = await call('record_session', { game: 'Dirty Pig', players, winners: ['Bob'], playedAt: '2026-01-02T20:00:00+01:00' });
  assert.equal(pig.playedAt, '2026-01-02T19:00:00.000Z');
  const kart = await call('record_session', { game: 'Mario Kart 8', players, races: [{ track: 'Big Blue', placements: { Ann: 1, Bob: 3 } }] });
  assert.deepEqual(kart.players.map(({ total }) => total), [15, 10]);
  const [leader] = (await call('get_elo')).standings;
  assert.deepEqual([leader.name, leader.rating], ['Ann', 1516]);

  assert.equal((await call('list_sessions', { game: 'take 5!' })).matching, 1);
  assert.equal((await call('list_sessions', { player: 'gus' })).matching, 1);
  const page = await call('list_sessions', { details: true, limit: 3 });
  assert.deepEqual([page.matching, page.nextOffset, page.sessions.length], [4, 3, 3]);
  assert(page.sessions.some(({ races }) => races?.[0].track === 'Big Blue'));
  assert.equal((await call('list_sessions', { offset: page.nextOffset })).nextOffset, undefined);
  const context = await call('get_group');
  assert.deepEqual(context.knownGuests, ['Gus']);
  assert(context.members.some(({ name }) => name === 'Ann') && context.marioKart.tracks.includes('Big Blue'));
  const statistics = await call('get_statistics', { compare: ['Ann', 'Bob'] });
  assert.deepEqual(statistics.headToHead.wins, { Ann: 2, Bob: 1 });
  assert.deepEqual(statistics.headToHead.marioKartRacesFinishedAhead, { Ann: 1, Bob: 0 });

  assert.match((await call('record_session', { game: 'Take 5!', players: [{ name: 'Ann' }, { name: 'Bbo' }], rounds: [{ Ann: 1, Bbo: 2 }] })).error, /Unknown member "Bbo"/);
  assert.match((await call('record_session', { game: 'Take 5!', players, rounds: [{ Ann: 'x', Bob: 2 }] })).error, /valid arithmetic formula/);

  for (const { id } of [take5, farm, pig, kart]) assert.equal((await call('delete_session', { sessionId: id })).deleted.id, id);
  assert.equal((await call('list_sessions')).matching, 0);
} finally {
  await mcp.close();
}
console.log('MCP checks passed.');
