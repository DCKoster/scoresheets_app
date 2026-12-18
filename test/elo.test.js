import test from 'node:test';
import assert from 'node:assert/strict';
import { eloChartSeries, previewMarioKartElo, rateEloResult, replayMarioKartElo } from '../web_app/src/scoring/elo.js';
import { GroupSessionRepository } from '../web_app/src/state/cloud.js';

const member = (id, userId = id) => ({ id, userId, displayName: id });
const pair = (first, second) => ({
  id: 'team', displayName: `${first} / ${second}`,
  sharedSeat: [member(first), member(second)],
});
const race = (id, ...finish) => ({
  id, participantIds: finish, placements: Object.fromEntries(finish.map((seat, index) => [seat, index + 1])),
});
const session = (id, races, participants = [member('a'), member('b')], day = '03') => ({
  id, gameId: 'mario-kart-8', createdAt: `2026-12-${day}T12:00:00.000Z`,
  scoring: { engineId: 'mario-kart-8' }, participants, entries: { races },
  totals: { a: 0, b: 99 },
});
const approx = (actual, expected, tolerance = 0.0001) => {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be within ${tolerance} of ${expected}`);
};

test('one result rewards an upset more than an expected win and uses pre-race ratings', () => {
  const entries = [{ key: 'a', rank: 1 }, { key: 'b', rank: 2 }];
  assert.deepEqual(rateEloResult(entries, new Map()).map(({ after }) => after), [1516, 1484]);
  const upset = rateEloResult(entries, new Map([['b', 1700]]));
  const favorite = rateEloResult(entries, new Map([['b', 1300]]));
  assert.equal(upset[0].before, 1500);
  assert.equal(upset[1].before, 1700);
  approx(upset[0].change, 24.31, 0.01);
  approx(favorite[0].change, 7.69, 0.01);
  assert.equal(upset[0].change, -upset[1].change);
});

test('multiplayer Elo averages pairwise outcomes and preserves the total rating', () => {
  const entries = ['a', 'b', 'c', 'd'].map((key, rank) => ({ key, rank }));
  const changes = rateEloResult(entries, new Map()).map(({ change }) => change);
  [16, 16 / 3, -16 / 3, -16].forEach((value, i) => approx(changes[i], value));
  approx(changes.reduce((a, b) => a + b), 0);
});

test('replays races in saved order using placements, not session totals', () => {
  const first = race('z', 'a', 'b');
  const second = race('a', 'b', 'a');
  const { standings, bySession } = replayMarioKartElo([session('s', [first, second])]);
  const { net, byRace } = bySession.get('s');
  assert.deepEqual([...byRace.keys()], ['z', 'a']);
  assert.equal(byRace.get('z')[0].after, 1516);
  assert.equal(byRace.get('a')[0].before, 1484);
  assert.equal(net[0].before, 1500);
  approx(net[0].change, -1.4695);
  assert.equal(net[0].after, standings.find(({ key }) => key === 'member:a').rating);
});

test('guests and absent seats do not affect a race, and one linked seat is not enough', () => {
  const participants = [member('a'), member('b'), member('c'), member('guest', null)];
  const { standings, bySession } = replayMarioKartElo([
    session('s', [race('skip', 'guest', 'c'), race('rate', 'guest', 'a', 'b')], participants),
  ]);
  assert.deepEqual(standings.map(({ key, rating, ratedRaces }) => [key, rating, ratedRaces]), [
    ['member:a', 1516, 1], ['member:b', 1484, 1],
  ]);
  assert.deepEqual([...bySession.get('s').byRace.keys()], ['rate']);
  assert.equal(bySession.get('s').net.length, 2);
});

test('a shared seat uses the unordered pair and leaves individual ratings unchanged', () => {
  const solo = session('s1', [race('r', 'a', 'c')], [member('a'), member('c')]);
  const result = replayMarioKartElo([
    solo,
    session('s2', [race('r', 'team', 'c')], [pair('a', 'b'), member('c')]),
    session('s3', [race('r', 'team', 'c')], [pair('b', 'a'), member('c')]),
  ]);
  const team = result.standings.find(({ shared }) => shared);
  assert.equal(team.key, 'pair:a:b');
  assert.equal(team.ratedRaces, 2);
  assert.equal(team.displayName, 'b / a');
  assert.equal(result.standings.find(({ key }) => key === 'member:a').rating, 1516);
  assert.ok(!result.standings.some(({ key }) => key === 'member:b'));
});

test('counts five rated races, ignoring pending, failed, and other games', () => {
  const races = Array.from({ length: 5 }, (_, i) => race(`r${i}`, 'a', 'b'));
  const expected = replayMarioKartElo([session('s', races)]);
  assert.ok(replayMarioKartElo([session('s', races.slice(1))]).standings.every(({ provisional }) => provisional));
  assert.ok(expected.standings.every(({ provisional, ratedRaces }) => !provisional && ratedRaces === 5));
  const other = session('other', races);
  assert.deepEqual(replayMarioKartElo([
    { ...other, pending: true }, { ...other, syncError: 'cloud.conflict' },
    { ...other, gameId: 'custom' }, { ...other, scoring: { engineId: 'final-total' } },
    session('s', races),
  ]), expected);
});

test('recomputes downstream changes after backdated imports, corrections, and deletions', () => {
  const latest = session('z', [race('last', 'a', 'b')]);
  const sameDate = session('a', [race('first', 'b', 'a')]);
  const imported = session('backdated', [race('imported', 'a', 'b')], undefined, '02');
  const before = replayMarioKartElo([latest]);
  const after = replayMarioKartElo([latest, sameDate, imported]);
  assert.deepEqual([...after.bySession.keys()], ['backdated', 'a', 'z']);
  assert.notEqual(after.bySession.get('z').net[0].change, before.bySession.get('z').net[0].change);
  const edited = replayMarioKartElo([latest, sameDate, { ...imported, entries: { races: [race('imported', 'b', 'a')] } }]);
  assert.notEqual(edited.bySession.get('z').net[0].change, after.bySession.get('z').net[0].change);
  assert.deepEqual(replayMarioKartElo([sameDate, latest]), replayMarioKartElo([latest, sameDate]));
  assert.deepEqual(replayMarioKartElo([latest]), before);
  assert.equal(replayMarioKartElo([imported]).bySession.has('z'), false);
});

test('previews newly entered races in order without changing confirmed history', () => {
  const saved = session('saved', [race('r', 'a', 'b')], undefined, '01');
  const draft = session('draft', [race('first', 'a', 'b')], undefined, '02');
  const confirmed = [saved];
  const firstPreview = previewMarioKartElo(confirmed, draft);
  assert.equal(firstPreview.byRace.get('first')[0].before, 1516);
  draft.entries.races.push(race('second', 'b', 'a'));
  const nextPreview = previewMarioKartElo(confirmed, draft);
  assert.deepEqual(nextPreview.byRace.get('first'), firstPreview.byRace.get('first'));
  assert.equal(nextPreview.byRace.get('second')[0].before, firstPreview.byRace.get('first')[1].after);
  assert.deepEqual(nextPreview, replayMarioKartElo([...confirmed, draft]).bySession.get('draft'));
  assert.equal(replayMarioKartElo(confirmed).standings[0].rating, 1516);
  assert.equal(previewMarioKartElo(null, draft), null);
});

test('editing a session previews its replacement at the original date, including pending edits', () => {
  const earlier = session('earlier', [race('r', 'a', 'b')], undefined, '01');
  const saved = session('saved', [race('first', 'a', 'b'), race('second', 'a', 'b')], undefined, '02');
  const later = session('later', [race('r', 'a', 'b')], undefined, '03');
  const draft = { ...saved, pending: true, entries: { races: [race('first', 'b', 'a'), race('second', 'a', 'b')] } };
  const preview = previewMarioKartElo([earlier, saved, later], draft);
  assert.equal(preview.byRace.get('first')[0].before, 1484);
  assert.equal(preview.byRace.get('second')[0].before, preview.byRace.get('first')[1].after);
  assert.deepEqual(preview, replayMarioKartElo([earlier, { ...draft, pending: false }, later]).bySession.get('saved'));
});

test('a tentative race uses the existing draft ratings and leaves entered races and totals intact', () => {
  const saved = session('saved', [race('r', 'a', 'b')], undefined, '01');
  const entered = race('entered', 'a', 'b');
  const draft = session('draft', [entered], undefined, '02');
  const before = previewMarioKartElo([saved], draft);
  const currentRace = race('current', 'b', 'a');
  const live = previewMarioKartElo([saved], draft, currentRace);
  assert.equal(live.byRace.get('current')[0].before, before.net.find(({ key }) => key === 'member:b').after);
  assert.equal(live.net[0].before, 1516);
  assert.deepEqual(live, replayMarioKartElo([saved, { ...draft, entries: { races: [entered, currentRace] } }]).bySession.get('draft'));

  const replacement = race('entered', 'b', 'a');
  const editing = previewMarioKartElo([saved], draft, replacement);
  assert.deepEqual([...editing.byRace.keys()], ['entered']);
  assert.equal(editing.byRace.get('entered')[0].before, 1484);
  assert.deepEqual(draft.entries.races, [entered]);
  assert.deepEqual(previewMarioKartElo([saved], draft), before);
});

test('only acknowledged saves and deletions affect the confirmed Elo history', async () => {
  const earlier = session('earlier', [race('r', 'a', 'b')], undefined, '01');
  const later = session('later', [race('r', 'b', 'a')], undefined, '02');
  const draft = session('draft', [race('r', 'a', 'b')], undefined, '03');
  let snapshot = { sessions: [earlier, later] };
  let operations = [
    { type: 'save', id: draft.id, match: draft, expectedRevision: 0 },
    { type: 'delete', id: earlier.id, expectedRevision: 1 },
  ];
  const repository = new GroupSessionRepository({ accountId: 'a', read: async () => ({ snapshot, operations }) });
  const initial = replayMarioKartElo(snapshot.sessions);

  const pending = await repository.history();
  assert.deepEqual(pending.visible.map(({ id }) => id), ['draft', 'later']);
  assert.deepEqual(replayMarioKartElo(pending.confirmed), initial);
  operations = operations.map((operation) => ({ ...operation, error: 'cloud.conflict' }));
  assert.deepEqual(replayMarioKartElo((await repository.history()).confirmed), initial);

  operations = [];
  snapshot = { sessions: [later] };
  const afterDeletion = replayMarioKartElo((await repository.history()).confirmed);
  assert.equal(afterDeletion.bySession.has(earlier.id), false);
  assert.equal(afterDeletion.bySession.get(later.id).byRace.get('r')[0].before, 1500);
  assert.equal(afterDeletion.standings.find(({ key }) => key === 'member:b').rating, 1516);
  assert.equal(afterDeletion.timeline.length, 1);

  snapshot = { sessions: [later, draft] };
  const afterSave = replayMarioKartElo((await repository.history()).confirmed);
  assert.equal(afterSave.bySession.has(draft.id), true);
  assert.equal(afterSave.timeline.length, 2);
});

test('Elo charts carry earlier ratings into a recent window without rating newcomers early', () => {
  const participants = ['a', 'b', 'c', 'd'].map((id) => member(id));
  const earlier = session('s1', [race('r', 'a', 'b')], participants, '01');
  const later = session('s2', [race('unrated', 'd', 'guest'), race('r', 'c', 'b'), race('after', 'c', 'a')],
    [...participants, member('guest', null)], '02');
  const { timeline, standings } = replayMarioKartElo([later, earlier]);
  assert.deepEqual(timeline.map(({ playedAt }) => playedAt), [earlier.createdAt, later.createdAt, later.createdAt]);
  const keys = ['member:a', 'member:b', 'member:c', 'member:d'];
  const all = eloChartSeries(timeline, keys);
  const recent = eloChartSeries(timeline, keys, 1);
  assert.deepEqual(all.get('member:a').map(({ index }) => index), [0, 2]);
  assert.deepEqual(recent.get('member:a')[0], { index: 1, rating: 1516 });
  assert.deepEqual(recent.get('member:b'), all.get('member:b').slice(1));
  assert.deepEqual(recent.get('member:c'), all.get('member:c'));
  assert.equal(all.get('member:c')[0].index, 1, 'No rating before the first rated race');
  assert.deepEqual(recent.get('member:d'), []);
  for (const { key, rating } of standings) assert.equal(recent.get(key).at(-1).rating, rating);
});
