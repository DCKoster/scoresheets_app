import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateChartData, calculateCompetitionInsights, calculateMarioKartStatistics, calculateRoundAnalytics, calculateStatistics, filterStatisticsSessions, normalizePlayerName } from '../web_app/src/ui/statistics.js';
import { groupSessionsByGame } from '../web_app/src/ui/history.js';

const session = (id, ranking, scores, gameId = 'game') => ({
  id, gameId, gameNameAtPlay: gameId, scoring: { ranking },
  participants: Object.keys(scores).map((name, index) => ({ id: `${id}-${index}`, displayName: name })),
  totals: Object.fromEntries(Object.entries(scores).map(([name, score], index) => [`${id}-${index}`, score])),
});

test('statistics groups trimmed, case-insensitive player names and calculates averages', () => {
  const result = calculateStatistics([
    session('one', 'highest', { ' Daniel ': 10, Illy: 4 }, 'pickomino'),
    session('two', 'highest', { daniel: 2, Illy: 8 }, 'pickomino'),
  ]);
  assert.equal(normalizePlayerName(' Daniel '), 'daniel');
  assert.deepEqual(result.players.map(({ displayName, gamesPlayed, wins, averageScore }) => ({ displayName, gamesPlayed, wins, averageScore })), [
    { displayName: 'Daniel', gamesPlayed: 2, wins: 1, averageScore: 6 },
    { displayName: 'Illy', gamesPlayed: 2, wins: 1, averageScore: 6 },
  ]);
});

test('group statistics count linked accounts across name changes and keep guests separate', () => {
  const first = session('one', 'highest', { Alex: 10, ' alex ': 2 });
  const second = session('two', 'highest', { Alexandra: 6, ALEX: 4 });
  for (const match of [first, second]) {
    match.participants[0].userId = 'account-1';
    match.participants[1].userId = null;
  }
  const result = calculateStatistics([first, second]);
  assert.deepEqual(result.players.map(({ key, gamesPlayed, averageScore }) => ({ key, gamesPlayed, averageScore })), [
    { key: 'member:account-1', gamesPlayed: 2, averageScore: 8 },
    { key: 'guest:alex', gamesPlayed: 2, averageScore: 3 },
  ]);
});

test('pair results count as one seat and do not enter either member’s solo stats', () => {
  const pair = [{ userId: 'daniel', displayName: 'Daniël' }, { userId: 'carlos', displayName: 'Carlos' }];
  const first = session('one', 'highest', { 'Daniël/Carlos': 10, Maya: 5 });
  const second = session('two', 'highest', { 'Carlos/Daniël': 6, Maya: 8 });
  first.participants[0].sharedSeat = pair;
  second.participants[0].sharedSeat = [...pair].reverse();
  const solo = session('solo', 'highest', { Daniël: 3, Maya: 6 });
  solo.participants[0].userId = 'daniel';
  const { players } = calculateStatistics([first, second, solo]);
  const byKey = new Map(players.map((row) => [row.key, row]));
  assert.deepEqual(
    ['pair:carlos:daniel', 'member:daniel', 'maya'].map((key) => {
      const { gamesPlayed, wins, averageScore } = byKey.get(key);
      return [gamesPlayed, wins, averageScore];
    }),
    [[2, 1, 8], [1, 0, 3], [3, 2, 19 / 3]],
  );
  assert(!byKey.has('member:carlos'));
});

test('statistics respects lowest ranking and counts every tied winner', () => {
  const result = calculateStatistics([session('one', 'lowest', { A: 3, B: 3, C: 5 })]);
  assert.deepEqual(result.players.map(({ displayName, wins }) => [displayName, wins]), [['A', 1], ['B', 1], ['C', 0]]);
});

test('statistics calculates win rates and ranks equal wins by win rate', () => {
  const result = calculateStatistics([
    session('one', 'highest', { A: 10, B: 2 }),
    session('two', 'highest', { B: 10, C: 2 }),
    session('three', 'highest', { A: 1, C: 10 }),
  ]);
  assert.deepEqual(result.players.map(({ displayName, wins, winRate }) => [displayName, wins, winRate]), [
    ['A', 1, 0.5], ['B', 1, 0.5], ['C', 1, 0.5],
  ]);
  assert.equal(result.players[0].games[0].winRate, 0.5);
});

test('statistics returns game-specific standings using the saved game name', () => {
  const result = calculateStatistics([
    session('one', 'highest', { A: 10, B: 2 }, 'deleted-game'),
    session('two', 'highest', { A: 1, B: 8 }, 'deleted-game'),
  ]);
  assert.equal(result.games[0].gameId, 'deleted-game');
  assert.equal(result.games[0].sessionCount, 2);
  assert.deepEqual(result.games[0].players.map(({ displayName, wins, winRate }) => [displayName, wins, winRate]), [
    ['A', 1, 0.5], ['B', 1, 0.5],
  ]);
});

test('winner-only sessions count no-winner results as played without awarding a win', () => {
  const players = [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }];
  const winnerSession = { id: 'one', gameId: 'quick', gameNameAtPlay: 'Quick', participants: players, scoring: { engineId: 'winner-only', ranking: 'selected' }, entries: { winnerId: 'a' }, totals: {} };
  const noWinnerSession = { ...winnerSession, id: 'two', entries: { winnerId: null } };
  const result = calculateStatistics([winnerSession, noWinnerSession]);
  assert.deepEqual(result.players.map(({ displayName, gamesPlayed, wins, winRate }) => [displayName, gamesPlayed, wins, winRate]), [
    ['A', 2, 1, 0.5], ['B', 2, 0, 0],
  ]);
  assert.equal(result.games[0].sessionCount, 2);
  assert.equal(result.players[0].averageScore, null);
});

test('winner-only sessions award every selected winner', () => {
  const players = [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }];
  const session = { id: 'co-op', gameId: 'quick', gameNameAtPlay: 'Quick', participants: players, scoring: { engineId: 'winner-only', ranking: 'selected' }, entries: { winnerIds: ['a', 'b'] }, totals: {} };
  const result = calculateStatistics([session]);
  assert.deepEqual(result.players.map(({ displayName, wins }) => [displayName, wins]), [['A', 1], ['B', 1]]);
});

test('game standings average only numeric scores when game history includes winner-only sessions', () => {
  const numeric = session('one', 'highest', { A: 10, B: 4 }, 'quick');
  const winnerOnly = {
    id: 'two', gameId: 'quick', gameNameAtPlay: 'quick',
    participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }],
    scoring: { engineId: 'winner-only', ranking: 'selected' }, entries: { winnerId: 'b' }, totals: {},
  };
  const result = calculateStatistics([numeric, winnerOnly]);
  assert.deepEqual(result.games[0].players.map(({ displayName, averageScore }) => [displayName, averageScore]), [['A', 10], ['B', 4]]);
});

test('history groups sessions by game while preserving their first-seen order', () => {
  const groups = groupSessionsByGame([
    { id: 'one', gameId: 'a', gameNameAtPlay: 'A' },
    { id: 'two', gameId: 'b', gameNameAtPlay: 'B' },
    { id: 'three', gameId: 'a', gameNameAtPlay: 'A' },
  ]);
  assert.deepEqual(groups.map(({ gameId, sessions }) => [gameId, sessions.map((session) => session.id)]), [
    ['a', ['one', 'three']], ['b', ['two']],
  ]);
});

test('Mario Kart statistics filter by CC and individual items with variable participation', () => {
  const session = {
    id: 'mk', gameId: 'mario-kart-8', gameNameAtPlay: 'Mario Kart 8', scoring: { engineId: 'mario-kart-8', ranking: 'highest' },
    participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }, { id: 'c', displayName: 'C' }],
    entries: { races: [
      { cc: '200cc', itemSet: 'custom', itemIds: ['Mushroom'], participantIds: ['a', 'b'], placements: { a: 1, b: 2 }, points: { a: 15, b: 12 } },
      { cc: '150cc', itemSet: 'frantic', itemIds: ['Mushroom', 'Red Shell'], participantIds: ['a', 'c'], placements: { a: 3, c: 1 }, points: { a: 10, c: 15 } },
    ] }, totals: { a: 25, b: 12, c: 15 }, targetRaces: 2,
  };
  const result = calculateMarioKartStatistics([session], { cc: '200cc', item: 'Mushroom' });
  assert.deepEqual(result.players.map(({ displayName, races, wins, averagePoints }) => [displayName, races, wins, averagePoints]), [['A', 1, 1, 15], ['B', 1, 0, 12]]);
  assert.equal(calculateMarioKartStatistics([session], { item: 'Red Shell' }).players[0].displayName, 'C');
  const byCc = calculateMarioKartStatistics([session]).sessionWinRatesByCc;
  assert.deepEqual(byCc.map(({ cc, players }) => [cc, [...players.values()].map(({ displayName, sessionWinRate }) => [displayName, sessionWinRate])]), [
    ['150cc', [['C', 0], ['A', 1]]],
    ['200cc', [['A', 1], ['B', 0]]],
  ]);
  assert.deepEqual(result.sessionWinRatesByCc.map(({ cc }) => cc), ['200cc']);
});

test('Mario Kart statistics distinguish race wins from session wins', () => {
  const session = {
    id: 'mk-session', gameId: 'mario-kart-8', gameNameAtPlay: 'Mario Kart 8', scoring: { engineId: 'mario-kart-8', ranking: 'highest' },
    participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }],
    entries: { races: [
      { cc: '150cc', itemSet: 'normal', itemIds: [], participantIds: ['a', 'b'], placements: { a: 1, b: 2 }, points: { a: 15, b: 12 } },
      { cc: '150cc', itemSet: 'normal', itemIds: [], participantIds: ['a', 'b'], placements: { a: 2, b: 1 }, points: { a: 12, b: 15 } },
    ] },
    totals: { a: 27, b: 27 },
  };
  const result = calculateMarioKartStatistics([session]);
  assert.deepEqual([...result.sessionWinRatesByCc[0].players.values()].map(({ sessions, sessionWins }) => [sessions, sessionWins]), [[1, 1], [1, 1]]);
  assert.deepEqual(result.players.map(({ displayName, races, wins, winRate, sessions, sessionWins, sessionWinRate }) => [displayName, races, wins, winRate, sessions, sessionWins, sessionWinRate]), [
    ['A', 2, 1, 0.5, 1, 1, 1],
    ['B', 2, 1, 0.5, 1, 1, 1],
  ]);
});

test('normal statistics and chart data exclude Mario Kart sessions', () => {
  const normal = session('normal', 'highest', { A: 10, B: 2 }, 'scores');
  const mario = { ...normal, id: 'mario', gameId: 'mario-kart-8', scoring: { engineId: 'mario-kart-8', ranking: 'highest' }, entries: { races: [] } };
  const result = calculateStatistics([normal, mario]);
  assert.equal(result.sessionCount, 1);
  assert.equal(result.gameCount, 1);
  assert.deepEqual(result.players.map(({ displayName }) => displayName), ['A', 'B']);
  assert.equal(calculateChartData([normal, mario], 'scores').sessions.length, 1);
  assert.equal(calculateChartData([normal, mario], 'mario-kart-8').sessions.length, 0);
});

test('chart data calculates chronological final scores and cumulative category rounds', () => {
  const rounds = {
    id: 'rounds', gameId: 'rounds', gameNameAtPlay: 'Rounds', createdAt: '2026-01-02',
    scoring: { engineId: 'round-sum', ranking: 'highest' },
    participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }],
    entries: { rounds: [
      { id: 'r1', scores: { a: { Red: 3, Blue: -1 }, b: { Red: 2, Blue: 2 } } },
      { id: 'r2', scores: { a: { Red: 4, Blue: 1 }, b: { Red: -2, Blue: 3 } } },
    ] },
    totals: { a: 7, b: 5 },
  };
  const earlier = { ...rounds, id: 'earlier', createdAt: '2026-01-01', totals: { a: 4, b: 1 }, entries: { rounds: [{ id: 'r1', scores: { a: 4, b: 1 } }] } };
  const result = calculateChartData([rounds, earlier], 'rounds');
  assert.deepEqual(result.sessions.map(({ id }) => id), ['earlier', 'rounds']);
  assert.deepEqual(result.sessions[1].scores, { a: 7, b: 5 });
  assert.deepEqual(result.sessions[1].rounds, [{ a: 2, b: 4 }, { a: 5, b: 1 }]);
});

test('winner-only chart data has participants but no numeric score series', () => {
  const winner = { id: 'winner', gameId: 'quick', gameNameAtPlay: 'Quick', createdAt: '2026-01-01', scoring: { engineId: 'winner-only', ranking: 'selected' }, participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }], entries: { winnerId: 'a' }, totals: {} };
  const result = calculateChartData([winner], 'quick');
  assert.deepEqual(result.players.map(({ displayName }) => displayName), ['A', 'B']);
  assert.deepEqual(result.sessions[0].scores, {});
});

test('player and date filters preserve winners from the complete original session', () => {
  const first = { ...session('one', 'highest', { A: 5, B: 10, C: 1 }), createdAt: '2026-01-10T12:00:00Z' };
  const second = { ...session('two', 'highest', { A: 12, C: 2 }), createdAt: '2026-02-10T12:00:00Z' };
  const result = calculateStatistics([first, second], { playerKeys: ['A'], from: Date.parse('2026-01-01'), to: Date.parse('2026-01-31T23:59:59Z') });
  assert.deepEqual(result.players.map(({ displayName, gamesPlayed, wins }) => [displayName, gamesPlayed, wins]), [['A', 1, 0]]);
  assert.equal(filterStatisticsSessions([first, second], { playerKeys: ['A', 'B'], sharedOnly: true }).length, 1);
  assert.equal(filterStatisticsSessions([first, second], { playerKeys: ['B'], sharedOnly: false }).length, 1);
});

test('Mario Kart totals count unique races instead of player-result records', () => {
  const mario = {
    id: 'unique-races', createdAt: '2026-03-01T12:00:00Z', scoring: { engineId: 'mario-kart-8', ranking: 'highest' },
    participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }, { id: 'c', displayName: 'C' }], totals: { a: 27, b: 27, c: 15 },
    entries: { races: [
      { id: 'r1', cc: '150cc', itemSet: 'normal', itemIds: [], participantIds: ['a', 'b', 'c'], placements: { a: 1, b: 2, c: 3 }, points: { a: 15, b: 12, c: 10 } },
      { id: 'r2', cc: '150cc', itemSet: 'normal', itemIds: [], participantIds: ['a', 'b'], placements: { a: 2, b: 1 }, points: { a: 12, b: 15 } },
    ] },
  };
  const all = calculateMarioKartStatistics([mario]);
  assert.equal(all.records.length, 5);
  assert.equal(all.raceCount, 2);
  assert.equal(all.sessionCount, 1);
  assert.equal(all.conditions[0].races, 2);
  const shared = calculateMarioKartStatistics([mario], { playerKeys: ['A', 'C'], sharedOnly: true });
  assert.equal(shared.raceCount, 1);
  assert.deepEqual(shared.players.map(({ displayName, races }) => [displayName, races]), [['A', 1], ['C', 1]]);
});

test('round analytics aggregate variable-length sessions and identify comeback wins', () => {
  const participants = [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }];
  const first = { id: 'r-one', gameId: 'rounds', createdAt: '2026-01-01', scoring: { engineId: 'round-sum', ranking: 'highest' }, participants, entries: { rounds: [{ scores: { a: 1, b: 5 } }, { scores: { a: 10, b: 0 } }] }, totals: { a: 11, b: 5 } };
  const second = { id: 'r-two', gameId: 'rounds', createdAt: '2026-01-02', scoring: { engineId: 'round-sum', ranking: 'highest' }, participants, entries: { rounds: [{ scores: { a: 3, b: 2 } }, { scores: { a: 3, b: 2 } }, { scores: { a: 3, b: 2 } }] }, totals: { a: 9, b: 6 } };
  const result = calculateRoundAnalytics([first, second], 'rounds');
  assert.equal(result.sessionCount, 2);
  assert.equal(result.players.find((player) => player.key === 'a').roundsPlayed, 5);
  assert.equal(result.players.find((player) => player.key === 'a').comebackWins, 1);
  assert.equal(result.averageLeadChanges, 0.5);
});

test('competition insights expose sortable metrics and two-player head-to-head totals', () => {
  const sessions = [
    { ...session('one', 'highest', { A: 10, B: 2 }), createdAt: '2026-01-01' },
    { ...session('two', 'highest', { A: 1, B: 8 }), createdAt: '2026-01-02' },
    { ...session('three', 'highest', { A: 7, B: 7 }), createdAt: '2026-01-03' },
  ];
  const result = calculateCompetitionInsights(sessions, { playerKeys: ['A', 'B'] });
  assert.deepEqual(result.headToHead, { first: 'a', second: 'b', sharedSessions: 3, firstWins: 1, secondWins: 1, ties: 1 });
  assert.equal(result.bestWinRate.gamesPlayed, 3);
});
