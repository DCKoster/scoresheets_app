import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { BUILTIN_GAMES } from '../web_app/src/data/games.js';
import { MARIO_KART_CC_OPTIONS, MARIO_KART_ITEMS, MARIO_KART_ITEM_PRESETS } from '../web_app/src/data/mario-kart.js';
import { replayMarioKartElo } from '../web_app/src/scoring/elo.js';
import { calculateCompetitionInsights, calculateMarioKartStatistics, filterStatisticsSessions, winnerPlayerKeys } from '../web_app/src/ui/statistics.js';
import { groupPlayerKey } from '../web_app/src/utils/seats.js';
import { groupsForUser, listTemplates, requireMember, roster } from './groups.js';
import { sessionRecord, sessionRecords } from './matches.js';
import { HttpError } from './http.js';

const id = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/).refine((value) => !['constructor', 'prototype'].includes(value));
const groupId = id.describe('Private group ID returned by list_groups.');
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const playerKeys = z.array(z.string().trim().min(1).max(250)).max(30).optional()
  .describe('Competitor keys from list_players or session participants. Includes member, guest and pair keys.');
const filters = {
  from: date.optional().describe('Inclusive start date (UTC) or ISO timestamp.'),
  to: date.optional().describe('Inclusive end date (UTC) or ISO timestamp.'),
  playerKeys,
  sharedOnly: z.boolean().optional().describe('Require all selected competitors to have participated together.'),
};
const gameId = id.optional().describe('Game ID from list_games or historical sessions.');
const cursorSchema = z.strictObject({ after: z.iso.datetime(), id });

function dateBound(value, end = false) {
  if (!value) return undefined;
  if (value.length === 10) return value + (end ? 'T23:59:59.999Z' : 'T00:00:00.000Z');
  return new Date(value).toISOString();
}

function queryFilters(input) {
  const from = dateBound(input.from);
  const to = dateBound(input.to, true);
  if (from && to && from > to) throw new HttpError(400, 'The start date must be on or before the end date.');
  return { ...input, from, to };
}

function sessionCursor(session) {
  return { after: session.createdAt, id: session.id };
}

function withPlayerKeys(session) {
  return { ...session, participants: session.participants.map((participant) => ({ ...participant, playerKey: groupPlayerKey(participant) })), winnerKeys: [...winnerPlayerKeys(session)] };
}

function sessionSummary(session) {
  const { entries, categoryTotals, ...summary } = withPlayerKeys(session);
  return summary;
}

async function listSessions(db, input) {
  const { groupId, limit, cursor, ...selection } = queryFilters(input);
  const results = [];
  const pageSize = selection.playerKeys?.length ? 50 : limit + 1;
  let after = cursor && { after: new Date(cursor.after).toISOString(), id: cursor.id };
  while (results.length <= limit) {
    const page = await sessionRecords(db, groupId, { ...selection, cursor: after, limit: pageSize, summaryOnly: true });
    const matching = filterStatisticsSessions(page, selection);
    results.push(...matching.slice(0, limit + 1 - results.length));
    if (page.length < pageSize || results.length > limit) break;
    after = sessionCursor(page.at(-1));
  }
  const sessions = results.slice(0, limit);
  return { sessions: sessions.map(sessionSummary), next: results.length > limit ? sessionCursor(sessions.at(-1)) : null };
}

function result(value) {
  return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function toolError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function createServer(db, user) {
  const server = new McpServer({ name: 'Scoresheets', version: '1.0.0' }, {
    instructions: 'Read synced private Scoresheets group data. Start with list_groups, then use a group ID for each group tool. Use stable competitor keys from list_players or session participants and game IDs from list_games or history. Normal statistics exclude Mario Kart 8; use get_mario_kart_statistics for races and get_elo for all-time ratings. Follow match history cursors until next is null. Win rates are fractions from zero to one.',
    maxToolInputElements: 100,
  });

  function register(name, title, description, schema, handler) {
    server.registerTool(name, {
      title, description, inputSchema: z.strictObject(schema),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (input) => {
      try {
        if (input.groupId) await requireMember(db, input.groupId, user.id);
        return result(await handler(input));
      } catch (error) {
        if (error instanceof HttpError) return toolError(error.status === 403 ? 'You do not have access to this group.' : error.message);
        console.error('Scoresheets MCP tool failed', name, error.name, error.code ?? '');
        return toolError('Scoresheets could not retrieve the requested data. Try again with a narrower selection.');
      }
    });
  }

  register('list_groups', 'List groups', 'Find private Scoresheets groups accessible to the connected account.', {}, async () => ({ groups: await groupsForUser(db, user.id) }));
  register('list_players', 'List players', 'List current active group members and their stable competitor keys. Find historic players, guests and shared seats in match history.', { groupId }, async (input) => ({
    players: (await roster(db, input.groupId, false)).map(({ id, name }) => ({ id, name, playerKey: groupPlayerKey({ userId: id }) })),
  }));
  register('list_games', 'List games', 'List built-in games and active custom scoring templates. Archived games remain available in match history.', { groupId }, async (input) => ({
    games: [...BUILTIN_GAMES, ...await listTemplates(db, input.groupId)],
  }));
  register('list_sessions', 'List sessions', 'Find saved match summaries with participants, totals, winners and historical game rules. Newest first. Pass next as cursor with the same filters to continue. Use get_session for full entries.', {
    groupId, gameId, ...filters,
    cursor: cursorSchema.optional().describe('Pagination cursor from the preceding response.'),
    limit: z.number().int().min(1).max(25).default(10).describe('Maximum matches per page.'),
  }, (input) => listSessions(db, input));
  register('get_session', 'Get session', 'Read a complete saved scoresheet, including entries, rounds or race placements, score categories, totals and winners.', {
    groupId, sessionId: id.describe('Session ID from list_sessions.'),
  }, async (input) => {
    const session = await sessionRecord(db, input.groupId, input.sessionId);
    if (!session) throw new HttpError(404, 'Session not found in this group.');
    return { session: withPlayerKeys(session) };
  });
  register('get_statistics', 'Get statistics', 'Calculate wins, win rates, scores, game statistics and head-to-head results for non-Mario Kart games. Rates are fractions. Use the same competitor keys for all filters.', {
    groupId, gameId, ...filters,
  }, async (input) => {
    const selection = queryFilters(input);
    const sessions = await sessionRecords(db, input.groupId, { ...selection, summaryOnly: true });
    return calculateCompetitionInsights(sessions, selection);
  });
  register('get_mario_kart_statistics', 'Get Mario Kart statistics', 'Calculate Mario Kart race and session performance, placements, points and results by speed and item rules. Rates are fractions.', {
    groupId, ...filters,
    cc: z.enum(MARIO_KART_CC_OPTIONS).optional(),
    itemSet: z.enum(Object.keys(MARIO_KART_ITEM_PRESETS)).optional(),
    item: z.enum(MARIO_KART_ITEMS).optional(),
  }, async (input) => {
    const selection = queryFilters(input);
    const sessions = await sessionRecords(db, input.groupId, { ...selection, gameId: 'mario-kart-8' });
    const { records, sessionWinRatesByCc, ...statistics } = calculateMarioKartStatistics(sessions, selection);
    return { ...statistics, sessionWinRatesByCc: sessionWinRatesByCc.map(({ cc, players }) => ({ cc, players: [...players.values()] })) };
  });
  register('get_elo', 'Get Mario Kart Elo', 'Read current all-time Mario Kart Elo standings and changes for a saved session, or page through rated race history. Ratings account for the complete confirmed group history.', {
    groupId,
    sessionId: id.optional().describe('Optional Mario Kart session for detailed race and net Elo changes.'),
    historyOffset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0).describe('Skip this many rated races from the latest race.'),
    historyLimit: z.number().int().min(0).max(100).default(25).describe('Number of rated races to return, newest first. Zero returns standings only (and session details when requested).'),
  }, async ({ groupId, sessionId, historyOffset, historyLimit }) => {
    const sessions = await sessionRecords(db, groupId, { gameId: 'mario-kart-8' });
    const elo = replayMarioKartElo(sessions);
    const standings = [...elo.standings].sort((a, b) => b.rating - a.rating || a.key.localeCompare(b.key));
    const history = elo.timeline.slice().reverse().slice(historyOffset, historyOffset + historyLimit);
    let sessionChanges;
    if (sessionId) {
      if (!sessions.some((session) => session.id === sessionId)) throw new HttpError(404, 'Mario Kart session not found in this group.');
      const changes = elo.bySession.get(sessionId);
      sessionChanges = { sessionId, races: changes ? [...changes.byRace].map(([raceId, changes]) => ({ raceId, changes })) : [], net: changes?.net ?? [] };
    }
    const nextOffset = historyLimit && historyOffset + history.length < elo.timeline.length ? historyOffset + history.length : null;
    return { standings, ratedRaceCount: elo.timeline.length, history, nextOffset, ...(sessionChanges ? { sessionChanges } : {}) };
  });
  return server;
}

export async function serveMcp(request, db, user) {
  // Stateless HTTP has no server-initiated stream or session to keep alive.
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const server = createServer(db, user);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 16384 });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
