import { BUILTIN_GAMES, getAllGameNames, getGameName } from '../../web_app/src/data/games.js';
import { MARIO_KART_ITEM_PRESETS, MARIO_KART_TRACKS } from '../../web_app/src/data/mario-kart.js';
import { replayMarioKartElo } from '../../web_app/src/scoring/elo.js';
import { createId } from '../../web_app/src/state/repositories.js';
import { calculateCompetitionInsights, calculateMarioKartStatistics, winnerPlayerKeys } from '../../web_app/src/ui/statistics.js';
import { groupPlayerKey, seatUserIds } from '../../web_app/src/utils/seats.js';

const SCORE_FIELD = Object.freeze({
  'round-sum': 'rounds',
  'final-total': 'scores',
  'winner-only': 'winners',
  'mario-kart-8': 'races',
});
const SCORE_FIELDS = Object.values(SCORE_FIELD);
const APPENDABLE = ['round-sum', 'mario-kart-8'];
const DEFAULT_CC = '150cc';
const DEFAULT_ITEM_SET = 'normal';

const normalize = (value) => String(value ?? '').trim().toLowerCase();

function findOne(items, reference, namesOf, kind) {
  const wanted = normalize(reference);
  const matches = items.filter((item) => item.id === reference || namesOf(item).some((name) => normalize(name) === wanted));
  if (matches.length === 1) return matches[0];
  const known = items.map((item) => `${namesOf(item)[0]} (${item.id})`).join(', ') || 'none';
  throw new Error(`${matches.length ? 'Ambiguous' : 'Unknown'} ${kind} "${reference}". Use a name or ID from: ${known}.`);
}

export function findGroup(groups, reference) {
  if (reference === undefined && groups.length === 1) return groups[0];
  if (reference === undefined) throw new Error(`Choose a group: ${groups.map(({ name }) => name).join(', ') || 'this account has none'}.`);
  return findOne(groups, reference, ({ name }) => [name], 'group');
}

export const allGames = (customGames) => [...BUILTIN_GAMES, ...customGames];
export const findGame = (games, reference) => findOne(games, reference, getAllGameNames, 'game');
const findMember = (members, reference) => findOne(members, reference, ({ name, username }) => [name, username].filter(Boolean), 'member');
const findSeat = (participants, reference) => findOne(participants, reference, ({ displayName }) => [displayName], 'player');

export function describeGame(game) {
  return {
    id: game.id,
    name: getGameName(game),
    scoring: game.scoring.engineId,
    ranking: game.scoring.ranking,
    playMode: game.playMode,
    scoreField: SCORE_FIELD[game.scoring.engineId],
    ...(game.scoreCategories?.length && { scoreCategories: game.scoreCategories }),
  };
}

export function buildParticipants(players, members) {
  return players.map(({ name, guest, sharedWith }) => {
    const id = createId('participant');
    if (guest && sharedWith) throw new Error('A shared seat needs two group members, not a guest.');
    if (guest) return { id, userId: null, displayName: name };
    const member = findMember(members, name);
    if (!sharedWith) return { id, userId: member.id, displayName: member.name };
    const sharedSeat = [member, findMember(members, sharedWith)].map((person) => ({ userId: person.id, displayName: person.name }));
    return { id, userId: null, displayName: sharedSeat.map(({ displayName }) => displayName).join(' / '), sharedSeat };
  });
}

function valuesBySeat(values, participants, { complete = true } = {}) {
  const result = {};
  for (const [name, value] of Object.entries(values)) {
    const seat = findSeat(participants, name);
    if (Object.hasOwn(result, seat.id)) throw new Error(`"${seat.displayName}" is listed twice.`);
    result[seat.id] = value;
  }
  const missing = participants.filter(({ id }) => !Object.hasOwn(result, id));
  if (complete && missing.length) throw new Error(`Missing a score for: ${missing.map(({ displayName }) => displayName).join(', ')}.`);
  return result;
}

function buildRace({ track, placements }, participants, rules) {
  const bySeat = valuesBySeat(placements, participants, { complete: false });
  return {
    id: createId('race'),
    track: track ? findOne(MARIO_KART_TRACKS.map((name) => ({ id: name })), track, ({ id }) => [id], 'track').id : '',
    ...rules,
    participantIds: Object.keys(bySeat),
    placements: bySeat,
  };
}

function raceRules({ cc, itemSet, items }, previous) {
  const preset = itemSet ?? (items ? 'custom' : previous?.itemSet ?? DEFAULT_ITEM_SET);
  if (items && preset !== 'custom') throw new Error('Pass items only with itemSet "custom".');
  const inherited = preset === previous?.itemSet ? previous.itemIds : MARIO_KART_ITEM_PRESETS[preset].items;
  return { cc: cc ?? previous?.cc ?? DEFAULT_CC, itemSet: preset, itemIds: [...(items ?? inherited)] };
}

export function buildEntries(engineId, input, participants, previous = null) {
  const field = SCORE_FIELD[engineId];
  const extra = SCORE_FIELDS.filter((name) => name !== field && input[name] !== undefined);
  if (input[field] === undefined || extra.length) throw new Error(`This game is scored with "${field}" only.`);
  if (engineId !== 'mario-kart-8' && (input.cc || input.itemSet || input.items)) throw new Error('cc, itemSet and items only apply to Mario Kart 8.');
  if (engineId === 'round-sum') {
    return { rounds: input.rounds.map((round) => ({ id: createId('round'), scores: valuesBySeat(round, participants) })) };
  }
  if (engineId === 'final-total') return { values: valuesBySeat(input.scores, participants) };
  if (engineId === 'winner-only') return { winnerIds: input.winners.map((name) => findSeat(participants, name).id) };
  const rules = raceRules(input, previous?.races.at(-1));
  return { races: input.races.map((race) => buildRace(race, participants, rules)) };
}

export function mergeEntries(session, input, mode) {
  const { engineId } = session.scoring;
  const entries = buildEntries(engineId, input, session.participants, session.entries);
  if (mode === 'replace') return entries;
  if (!APPENDABLE.includes(engineId)) throw new Error('Only round-based games and Mario Kart 8 support "append". Use "replace".');
  const field = SCORE_FIELD[engineId];
  return { [field]: [...session.entries[field], ...entries[field]] };
}

function namedValues(values, participants) {
  return Object.fromEntries(participants.filter(({ id }) => Object.hasOwn(values, id)).map(({ id, displayName }) => [displayName, values[id]]));
}

export function guestNames(sessions) {
  const guests = new Map();
  for (const seat of sessions.flatMap(({ participants }) => participants)) {
    const name = normalize(seat.displayName);
    if (!seatUserIds(seat).length && !guests.has(name)) guests.set(name, seat.displayName);
  }
  return [...guests.values()].sort((a, b) => a.localeCompare(b));
}

export function summarizeSession(session) {
  const winners = winnerPlayerKeys(session);
  return {
    id: session.id,
    game: session.gameNameAtPlay,
    playedAt: session.createdAt,
    players: session.participants.map((seat) => ({
      name: seat.displayName,
      ...(Object.hasOwn(session.totals, seat.id) && { total: session.totals[seat.id] }),
      ...(winners.has(groupPlayerKey(seat)) && { won: true }),
      ...(!seatUserIds(seat).length && { guest: true }),
    })),
  };
}

export function describeSession(session) {
  const { participants, entries, scoring } = session;
  const details = {
    'round-sum': () => ({ rounds: entries.rounds.map(({ scores }) => namedValues(scores, participants)) }),
    'final-total': () => ({ scores: namedValues(entries.values, participants) }),
    'winner-only': () => ({}),
    'mario-kart-8': () => ({
      races: entries.races.map(({ track, cc, itemSet, itemIds, placements, points }) => ({
        ...(track && { track }), cc, itemSet, ...(itemSet === 'custom' && { items: itemIds }),
        placements: namedValues(placements, participants), points: namedValues(points, participants),
      })),
    }),
  }[scoring.engineId]();
  return { ...summarizeSession(session), revision: session.revision, scoring: scoring.engineId, ranking: scoring.ranking, ...details };
}

export function filterSessions(sessions, { game, player, from, to }) {
  const wantedGame = normalize(game);
  const wantedPlayer = normalize(player);
  const start = from ? Date.parse(from) : -Infinity;
  const end = to ? Date.parse(to) : Infinity;
  return sessions.filter((session) => {
    const played = Date.parse(session.createdAt);
    const seatNames = session.participants.flatMap(({ displayName, sharedSeat = [] }) => [displayName, ...sharedSeat.map((seat) => seat.displayName)]);
    return played >= start && played <= end
      && (!game || [session.gameId, session.gameNameAtPlay].some((name) => normalize(name) === wantedGame))
      && (!player || seatNames.some((name) => normalize(name) === wantedPlayer));
  });
}

function headToHead(sessions, names) {
  const seats = new Map(sessions.flatMap(({ participants }) => participants).map((seat) => [groupPlayerKey(seat), seat.displayName]));
  const players = [...seats].map(([id, displayName]) => ({ id, displayName }));
  const [first, second] = names.map((name) => findSeat(players, name));
  if (first.id === second.id) throw new Error('Choose two different players to compare.');
  const playerKeys = [first.id, second.id];
  const result = calculateCompetitionInsights(sessions, { playerKeys }).headToHead;
  const races = Map.groupBy(calculateMarioKartStatistics(sessions, { playerKeys, sharedOnly: true }).records, ({ raceKey }) => raceKey);
  const raceWins = { [first.displayName]: 0, [second.displayName]: 0 };
  for (const race of races.values()) raceWins[race.toSorted((a, b) => a.placement - b.placement)[0].player] += 1;
  return {
    sharedSessions: result.sharedSessions,
    wins: { [first.displayName]: result.firstWins, [second.displayName]: result.secondWins },
    bothOrNeitherWon: result.ties,
    ...(races.size && { marioKartRacesFinishedAhead: raceWins }),
  };
}

export function buildStatistics(sessions, compare) {
  const { games } = calculateCompetitionInsights(sessions).statistics;
  const kart = calculateMarioKartStatistics(sessions);
  return {
    sessionCount: sessions.length,
    games: games.map(({ gameNameAtPlay, sessionCount, players }) => ({
      game: gameNameAtPlay, sessionCount, players: players.map(({ key, displayName, ...player }) => ({ name: displayName, ...player })),
    })),
    ...(kart.raceCount && {
      marioKart: {
        sessionCount: kart.sessionCount,
        raceCount: kart.raceCount,
        players: kart.players.map(({ playerKey, sessionIds, totalPlacement, displayName, ...player }) => ({ name: displayName, ...player })),
      },
    }),
    ...(compare && { headToHead: headToHead(sessions, compare) }),
  };
}

export function eloStandings(sessions) {
  return replayMarioKartElo(sessions).standings
    .sort((a, b) => b.rating - a.rating)
    .map(({ displayName, rating, ratedRaces, provisional, shared }) => ({
      name: displayName, rating: Number(rating.toFixed(1)), ratedRaces, provisional, ...(shared && { sharedSeat: true }),
    }));
}
