import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { calculateCompetitionInsights, calculateMarioKartStatistics } from '../web_app/src/ui/statistics.js';
import { replayMarioKartElo } from '../web_app/src/scoring/elo.js';
import { groupPlayerKey } from '../web_app/src/utils/seats.js';
import { readRecoveryKey } from './recover-owner.js';

const [url, envFile, fixtureFile] = process.argv.slice(2);
assert(url && envFile && fixtureFile, 'Usage: npm run verify:mcp -- <local-origin> <test-env-file> <cloud-fixture-file>');
const origin = new URL(url).origin;
assert(['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname), 'Use a disposable local Worker.');
const env = Object.fromEntries((await readFile(envFile, 'utf8')).split(/\r?\n/).filter((line) => /^MCP_[A-Z_]+=/.test(line)).map((line) => {
  const index = line.indexOf('=');
  return [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}));
assert(env.MCP_CLIENT_ID && env.MCP_CLIENT_SECRET, 'Missing MCP test client credentials.');
const { identities, groupA, groupB, accounts } = JSON.parse(await readFile(fixtureFile, 'utf8'));
const [owner, , member] = identities;
const scope = 'scoresheets:read';
const verifier = randomBytes(32).toString('base64url');
const resource = origin + '/mcp';
const redirectUri = env.MCP_REDIRECT_URI?.split(',')[0].trim() || 'https://chatgpt.com/connector_platform_oauth_redirect';
const params = {
  client_id: env.MCP_CLIENT_ID, redirect_uri: redirectUri, resource, response_type: 'code', scope,
  state: 'test-state', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
};

async function request(path, { status = 200, ...options } = {}) {
  const response = await fetch(new URL(path, origin), { redirect: 'manual', ...options });
  assert((Array.isArray(status) ? status : [status]).includes(response.status), `${options.method ?? 'GET'} ${new URL(path, origin).pathname} returned ${response.status}`);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  return response;
}

const metadata = await (await request('/.well-known/oauth-protected-resource/mcp')).json();
assert.equal(metadata.resource, resource);
assert.deepEqual(metadata.scopes_supported, [scope]);
const oauth = await (await request('/.well-known/oauth-authorization-server')).json();
assert.equal(oauth.issuer, origin);
assert.deepEqual(oauth.code_challenge_methods_supported, ['S256']);
const unauthorized = await request('/mcp', { method: 'POST', status: 401 });
assert.match(unauthorized.headers.get('WWW-Authenticate'), /oauth-protected-resource\/mcp/);
await request('/mcp', { method: 'POST', status: 403, headers: { Origin: 'https://example.test' } });
await request('/mcp', { method: 'POST', status: 401, headers: { Cookie: accounts.owner.cookie } });
for (const rejected of ['https://example.test', 'http://example.test:4567/callback', 'http://localhost/callback', 'http://localhost:4567/other', 'https://localhost:4567/callback']) {
  await request(oauth.authorization_endpoint + '?' + new URLSearchParams({ ...params, redirect_uri: rejected }), { status: 400 });
}
// Claude Code uses a loopback callback on any port.
const loopback = await request(oauth.authorization_endpoint + '?' + new URLSearchParams({ ...params, redirect_uri: 'http://localhost:4567/callback' }));
assert(loopback.headers.get('Content-Security-Policy').includes(`form-action 'self' http://localhost:4567`));
if (!env.MCP_REDIRECT_URI) await request(oauth.authorization_endpoint + '?' + new URLSearchParams({ ...params, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }));
const page = await request(oauth.authorization_endpoint + '?' + new URLSearchParams(params));
assert.match(await page.text(), /Connect Scoresheets/);
assert.match(page.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
assert(page.headers.get('Content-Security-Policy').includes(`form-action 'self' ${new URL(redirectUri).origin}`));

function consent(identity, status = 303, extra = {}, requestOrigin = origin) {
  return request(oauth.authorization_endpoint, { method: 'POST', status, headers: { Origin: requestOrigin }, body: new URLSearchParams({ ...params, username: identity.username, code: identity.code, ...extra }) });
}
await consent(owner, 403, {}, 'https://example.test');
await consent(member, 403);
const denied = new URL((await consent(owner, 303, { deny: '1' })).headers.get('Location'));
assert.equal(denied.searchParams.get('error'), 'access_denied');
assert.equal(denied.searchParams.get('iss'), origin);
const callback = new URL((await consent(owner)).headers.get('Location'));
assert.equal(callback.searchParams.get('state'), params.state);
assert.equal(callback.searchParams.get('iss'), oauth.issuer);
const authorizationCode = callback.searchParams.get('code');
assert.match(authorizationCode, /^[0-9a-f]{64}$/);

const basic = 'Basic ' + Buffer.from(`${encodeURIComponent(env.MCP_CLIENT_ID)}:${encodeURIComponent(env.MCP_CLIENT_SECRET)}`).toString('base64');
function token(fields, status = 200, auth = basic) {
  return request(oauth.token_endpoint, { method: 'POST', status, headers: auth ? { Authorization: auth } : {}, body: new URLSearchParams(fields) });
}
const exchange = { grant_type: 'authorization_code', code: authorizationCode, code_verifier: verifier, redirect_uri: redirectUri, resource };
await token(exchange, 401, 'Basic ZmFrZTpmYWtl');
await token({ ...exchange, redirect_uri: 'http://localhost:4567/callback' }, 400);
await token({ ...exchange, code_verifier: randomBytes(32).toString('base64url') }, 400);
await token({ ...exchange, resource: origin + '/api' }, 400);
const exchanges = await Promise.all([token(exchange, [200, 400]), token(exchange, [200, 400])]);
assert.deepEqual(exchanges.map(({ status }) => status).sort(), [200, 400]);
const tokens = await exchanges.find(({ status }) => status === 200).json();
await token(exchange, 400);
assert.equal(tokens.scope, scope);
assert(tokens.expires_in > 0);
await request('/api/groups', { status: 401, headers: { Authorization: `Bearer ${tokens.access_token}` } });

async function api(path, body) {
  const response = await request(path, { method: body === undefined ? 'GET' : 'POST', headers: {
    Origin: origin, Cookie: accounts.owner.cookie, 'X-Scoresheets-Account': accounts.owner.id, 'Content-Type': 'application/json',
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return response.json();
}
const mk = {
  id: randomUUID(), gameId: 'mario-kart-8', createdAt: new Date().toISOString(),
  participants: [
    { id: 'solo', userId: accounts.owner.id, displayName: 'Owner' },
    { id: 'team', displayName: 'Alice/Bob', sharedSeat: [{ userId: accounts.alice.id, displayName: 'Alice' }, { userId: accounts.bob.id, displayName: 'Bob' }] },
  ],
  entries: { races: [{ id: 'race', track: 'Mario Kart Stadium', cc: '150cc', itemSet: 'normal', itemIds: [], participantIds: ['solo', 'team'], placements: { solo: 1, team: 2 } }] },
};
await api(`/api/groups/${groupA.id}/sync`, { type: 'save', operationId: randomUUID(), expectedRevision: 0, id: mk.id, match: mk });

async function connect(accessToken) {
  const client = new Client({ name: 'scoresheets-verifier', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return client;
}
const client = await connect(tokens.access_token);
const { tools } = await client.listTools();
assert.deepEqual(tools.map(({ name }) => name).sort(), ['get_elo', 'get_mario_kart_statistics', 'get_session', 'get_statistics', 'list_games', 'list_groups', 'list_players', 'list_sessions']);
assert(tools.every(({ annotations }) => annotations.readOnlyHint && annotations.destructiveHint === false));
async function call(name, args, isError = false, transport = client) {
  const result = await transport.callTool({ name, arguments: args });
  assert.equal(Boolean(result.isError), isError, `${name}: ${isError ? 'expected error' : result.content?.[0]?.text ?? 'no content'}`);
  return result.structuredContent;
}
assert.deepEqual((await call('list_groups', {})).groups, (await api('/api/groups')).groups);
const players = (await call('list_players', { groupId: groupA.id })).players;
assert(players.some(({ id }) => id === accounts.owner.id));
assert(players.every((player) => !('email' in player) && !('username' in player)));
assert((await call('list_games', { groupId: groupA.id })).games.some(({ id }) => id === 'mario-kart-8'));
await call('list_players', { groupId: randomUUID() }, true);
await call('create_session', { groupId: groupA.id }, true);
await call('get_session', { groupId: groupB.id, sessionId: mk.id }, true);
await call('list_sessions', { groupId: groupA.id, from: '2022-01-01', to: '2021-01-01' }, true);

const all = [];
let next = null;
do {
  const query = next ? '?' + new URLSearchParams(next) : '';
  const page = await api(`/api/groups/${groupA.id}/matches${query}`);
  all.push(...page.sessions);
  next = page.next;
} while (next);
const listed = [];
do {
  const page = await call('list_sessions', { groupId: groupA.id, limit: 2, ...(next ? { cursor: next } : {}) });
  assert(page.sessions.every((session) => !('entries' in session)));
  listed.push(...page.sessions);
  next = page.next;
} while (next);
assert.deepEqual(listed.map(({ id }) => id), all.map(({ id }) => id));
const savedMario = all.find((session) => session.id === mk.id);
const pairKey = groupPlayerKey(savedMario.participants[1]);
const filtered = await call('list_sessions', { groupId: groupA.id, gameId: 'mario-kart-8', playerKeys: [pairKey], from: mk.createdAt.slice(0, 10), to: mk.createdAt.slice(0, 10) });
assert.deepEqual(filtered.sessions.map(({ id }) => id), [mk.id]);
const { session } = await call('get_session', { groupId: groupA.id, sessionId: mk.id });
assert.deepEqual(session.entries, savedMario.entries);
assert.equal(session.participants[1].playerKey, pairKey);
assert.deepEqual(session.winnerKeys, [`member:${accounts.owner.id}`]);
assert.deepEqual(await call('get_statistics', { groupId: groupA.id }), calculateCompetitionInsights(all));
const mario = await call('get_mario_kart_statistics', { groupId: groupA.id });
const expectedMario = calculateMarioKartStatistics(all);
assert.equal(mario.raceCount, expectedMario.raceCount);
assert.deepEqual(mario.players, JSON.parse(JSON.stringify(expectedMario.players)));
assert(mario.players.some(({ playerKey }) => playerKey === pairKey));
const elo = await call('get_elo', { groupId: groupA.id, sessionId: mk.id });
const expectedElo = replayMarioKartElo(all);
assert.deepEqual(elo.standings, expectedElo.standings.sort((a, b) => b.rating - a.rating || a.key.localeCompare(b.key)));
assert.deepEqual(elo.sessionChanges.net, expectedElo.bySession.get(mk.id).net);
await client.close();

const refreshed = await (await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource })).json();
await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource }, 400);
await request('/mcp', { method: 'POST', status: 401, headers: { Authorization: `Bearer ${tokens.access_token}` } });
const renewed = await connect(refreshed.access_token);
await call('list_groups', {}, false, renewed);
await renewed.close();
await request(oauth.revocation_endpoint, { method: 'POST', headers: { Authorization: basic }, body: new URLSearchParams({ token: refreshed.refresh_token }) });
await request('/mcp', { method: 'POST', status: 401, headers: { Authorization: `Bearer ${refreshed.access_token}` } });

const newCode = new URL((await consent(owner)).headers.get('Location')).searchParams.get('code');
const newTokens = await (await token({ ...exchange, code: newCode, client_id: env.MCP_CLIENT_ID, client_secret: env.MCP_CLIENT_SECRET }, 200, null)).json();
await request('/api/owner/recover', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: await readRecoveryKey(envFile) }) });
await request('/mcp', { method: 'POST', status: 401, headers: { Authorization: `Bearer ${newTokens.access_token}` } });
await token({ grant_type: 'refresh_token', refresh_token: newTokens.refresh_token, resource }, 400);
console.log('MCP verified OAuth, PKCE, refresh and revocation, owner access, group isolation, all eight tools, pagination, shared seats, statistics and Elo.');
