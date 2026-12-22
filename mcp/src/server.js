import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { MARIO_KART_CC_OPTIONS, MARIO_KART_ITEMS, MARIO_KART_ITEM_PRESETS, MARIO_KART_TRACKS } from '../../web_app/src/data/mario-kart.js';
import { createId } from '../../web_app/src/state/repositories.js';
import {
  allGames, buildEntries, buildParticipants, buildStatistics, describeGame, describeSession,
  eloStandings, filterSessions, findGame, findGroup, guestNames, mergeEntries, summarizeSession,
} from './sessions.js';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const group = z.string().optional().describe('Group name or ID. Optional if the account has exactly one group.');
const date = z.iso.datetime({ offset: true });
const range = { from: date.optional().describe('Earliest play time, ISO 8601'), to: date.optional().describe('Latest play time, ISO 8601') };
const sessionId = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
const score = z.union([z.number(), z.string()]);
const playerScores = z.record(z.string(), z.union([score, z.record(z.string(), score)]))
  .describe('Player name to score. If the game has scoreCategories: player name to an object with every category.');
const scoreInput = {
  rounds: z.array(playerScores).min(1).optional().describe('round-sum games: one object per round. Scores may be formulas such as "5+3".'),
  scores: playerScores.optional().describe('final-total games: the final score of each player.'),
  winners: z.array(z.string()).optional().describe('winner-only games: names of the winners. Empty if nobody won; everyone for a cooperative win.'),
  races: z.array(z.object({
    track: z.string().optional().describe('Exact track name from get_group'),
    placements: z.record(z.string(), z.number().int().min(1).max(12)).describe('Player name to finishing position. Omit players who sat out.'),
  })).min(1).optional().describe('Mario Kart 8: one object per race.'),
  cc: z.enum(MARIO_KART_CC_OPTIONS).optional().describe('Mario Kart 8 only, the same for the whole session. Default 150cc.'),
  itemSet: z.enum(Object.keys(MARIO_KART_ITEM_PRESETS)).optional().describe('Mario Kart 8 only, the same for the whole session. Default normal.'),
  items: z.array(z.enum(MARIO_KART_ITEMS)).min(1).optional().describe('Mario Kart 8 only: items for the custom item set.'),
};

const reply = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

export function createServer(client) {
  const server = new McpServer({ name: 'scoresheets', version: '0.1.0' }, {
    instructions: 'Board game, card game and Mario Kart 8 scores shared in private Scoresheets groups. '
      + 'Call get_group before recording, to learn the members, the games and how each game is scored. '
      + 'Refer to players by name. Ask the user about missing scores or unknown players; do not guess.',
  });
  const tool = (name, config, handler) => server.registerTool(name, config, async (input) => {
    try {
      return reply(await handler(input));
    } catch (error) {
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
  });
  const resolveGroup = async (reference) => findGroup((await client.groups()).groups, reference);
  const history = async (reference) => client.sessions((await resolveGroup(reference)).id);
  const loadSession = async (groupId, id) => {
    const session = (await client.sessions(groupId)).find((item) => item.id === id);
    if (!session) throw new Error(`No session "${id}" in this group.`);
    return session;
  };

  tool('list_groups', {
    description: 'List the signed-in account and the groups it belongs to.',
    annotations: READ_ONLY,
  }, async () => {
    const { user, groups } = await client.groups();
    return { account: { name: user.name, username: user.username, role: user.role }, groups };
  });

  tool('get_group', {
    description: 'Get everything needed to record scores: group members, guests from earlier sessions, games with the score field each one needs, and the Mario Kart 8 tracks, speeds, item sets and items.',
    inputSchema: z.object({ group }),
    annotations: READ_ONLY,
  }, async (input) => {
    const { id, name } = await resolveGroup(input.group);
    const [{ members, games }, sessions] = await Promise.all([client.data(id), client.sessions(id)]);
    return {
      id, name,
      members: members.map((member) => ({ id: member.id, name: member.name })),
      knownGuests: guestNames(sessions),
      games: allGames(games).map(describeGame),
      marioKart: {
        tracks: MARIO_KART_TRACKS,
        cc: MARIO_KART_CC_OPTIONS,
        itemSets: Object.keys(MARIO_KART_ITEM_PRESETS),
        customItems: MARIO_KART_ITEMS,
      },
    };
  });

  tool('list_sessions', {
    description: 'List played sessions with totals and winners, newest first. To read all data, set details and raise offset until nextOffset is absent.',
    inputSchema: z.object({
      group,
      game: z.string().optional().describe('Game name or ID'),
      player: z.string().optional().describe('Player name'),
      ...range,
      details: z.boolean().default(false).describe('Include every round, race and score'),
      limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
      offset: z.number().int().min(0).default(0),
    }),
    annotations: READ_ONLY,
  }, async ({ details, limit, offset, ...input }) => {
    const sessions = filterSessions(await history(input.group), input);
    const end = offset + limit;
    return {
      matching: sessions.length,
      ...(end < sessions.length && { nextOffset: end }),
      sessions: sessions.slice(offset, end).map(details ? describeSession : summarizeSession),
    };
  });

  tool('get_session', {
    description: 'Get one session with every round or race.',
    inputSchema: z.object({ group, sessionId }),
    annotations: READ_ONLY,
  }, async (input) => describeSession(await loadSession((await resolveGroup(input.group)).id, input.sessionId)));

  tool('get_statistics', {
    description: 'Get wins, win rates (0 to 1) and average scores per game and player, optionally comparing two players. A tied best score is a win for each tied player.',
    inputSchema: z.object({
      group,
      game: z.string().optional().describe('Game name or ID'),
      ...range,
      compare: z.array(z.string()).length(2).optional().describe('Two player names for a head-to-head'),
    }),
    annotations: READ_ONLY,
  }, async (input) => buildStatistics(filterSessions(await history(input.group), input), input.compare));

  tool('get_elo', {
    description: 'Get the all-time Mario Kart 8 Elo standings of a group. Guests are not rated.',
    inputSchema: z.object({ group }),
    annotations: READ_ONLY,
  }, async (input) => ({ standings: eloStandings(await history(input.group)) }));

  tool('record_session', {
    description: 'Save a new session, visible to the whole group. Pass exactly the score field that get_group lists for the game.',
    inputSchema: z.object({
      group,
      game: z.string().describe('Game name or ID'),
      players: z.array(z.object({
        name: z.string().trim().min(1).max(100).describe('Group member name, or any name for a guest'),
        guest: z.boolean().optional().describe('Set to true for someone who is not a group member'),
        sharedWith: z.string().optional().describe('Second member who shared this seat. Refer to the seat as "First / Second" in the scores.'),
      })).min(2).max(30),
      playedAt: date.optional().describe('ISO 8601. Defaults to now.'),
      ...scoreInput,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => {
    const { id: groupId } = await resolveGroup(input.group);
    const { members, games } = await client.data(groupId);
    const game = findGame(allGames(games), input.game);
    const participants = buildParticipants(input.players, members);
    const id = createId('session');
    await client.sync(groupId, {
      type: 'save', id, expectedRevision: 0,
      match: {
        gameId: game.id,
        gameRevision: game.revision ?? null,
        createdAt: new Date(input.playedAt ?? Date.now()).toISOString(),
        participants,
        entries: buildEntries(game.scoring.engineId, input, participants),
      },
    });
    return describeSession(await loadSession(groupId, id));
  });

  tool('update_session', {
    description: 'Add rounds or races to a session, or replace all its scores. Only its creator or the owner can do this. Game, players and date stay the same.',
    inputSchema: z.object({
      group, sessionId,
      mode: z.enum(['append', 'replace']).describe('append adds the given rounds or races. replace discards every existing score.'),
      ...scoreInput,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async (input) => {
    const { id: groupId } = await resolveGroup(input.group);
    const session = await loadSession(groupId, input.sessionId);
    await client.sync(groupId, {
      type: 'save', id: session.id, expectedRevision: session.revision,
      match: { ...session, entries: mergeEntries(session, input, input.mode) },
    });
    return describeSession(await loadSession(groupId, session.id));
  });

  tool('delete_session', {
    description: 'Delete a session for the whole group. This cannot be undone. Only its creator or the owner can do this. Confirm with the user first.',
    inputSchema: z.object({ group, sessionId }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async (input) => {
    const { id: groupId } = await resolveGroup(input.group);
    const session = await loadSession(groupId, input.sessionId);
    await client.sync(groupId, { type: 'delete', id: session.id, expectedRevision: session.revision });
    return { deleted: summarizeSession(session) };
  });

  return server;
}
