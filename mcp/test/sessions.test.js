import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEntries, buildParticipants, buildStatistics, describeSession, findGroup, mergeEntries } from '../src/sessions.js';

const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }, { id: 'u3', name: 'Cas' }];
const seats = (...players) => buildParticipants(players, members);
const kart = (participants, races) => ({
  id: 's', gameId: 'mario-kart-8', createdAt: '2026-12-01T12:00:00.000Z', scoring: { engineId: 'mario-kart-8', ranking: 'highest' },
  participants, entries: { races }, totals: {},
});

test('players link to members, and unknown names must be marked as guests', () => {
  assert.equal(seats({ name: 'ann' })[0].userId, 'u1');
  assert.equal(seats({ name: 'Zed', guest: true })[0].userId, null);
  assert.throws(() => seats({ name: 'Zed' }), /Unknown member "Zed"/);
  const [shared] = seats({ name: 'Ann', sharedWith: 'Bob' });
  assert.equal(shared.displayName, 'Ann / Bob');
  assert.deepEqual(shared.sharedSeat.map(({ userId }) => userId), ['u1', 'u2']);
});

test('ambiguous names are rejected', () => {
  assert.throws(() => buildParticipants([{ name: 'Ann' }], [...members, { id: 'u4', name: 'ann' }]), /Ambiguous member/);
  assert.throws(() => findGroup([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]), /Choose a group: A, B/);
});

test('entries require the matching field and a score for every player', () => {
  const participants = seats({ name: 'Ann' }, { name: 'Bob' });
  assert.throws(() => buildEntries('round-sum', { scores: {} }, participants), /"rounds" only/);
  assert.throws(() => buildEntries('final-total', { scores: { Ann: 1 } }, participants), /Missing a score for: Bob/);
  assert.throws(() => buildEntries('final-total', { scores: { Ann: 1, Cas: 2 } }, participants), /Unknown player "Cas"/);
  assert.deepEqual(buildEntries('winner-only', { winners: [] }, participants), { winnerIds: [] });
});

test('appended races keep the rules of the session', () => {
  const participants = seats({ name: 'Ann' }, { name: 'Bob' }, { name: 'Cas' });
  const entries = buildEntries('mario-kart-8', { cc: '200cc', items: ['Banana'], races: [{ placements: { Ann: 1, Bob: 2 } }] }, participants);
  const { races } = mergeEntries(kart(participants, entries.races), { races: [{ track: 'big blue', placements: { Cas: 1, Bob: 4 } }] }, 'append');
  assert.equal(races.length, 2);
  assert.deepEqual([races[1].cc, races[1].itemSet, races[1].itemIds, races[1].track], ['200cc', 'custom', ['Banana'], 'Big Blue']);
  assert.equal(races[1].participantIds.length, 2);
});

test('sessions and head-to-head results use player names', () => {
  const participants = seats({ name: 'Ann' }, { name: 'Bob' });
  const [ann, bob] = participants;
  const session = {
    id: 's', gameId: 'take-5', gameNameAtPlay: 'Take 5!', createdAt: '2026-12-01T12:00:00.000Z', revision: 1,
    scoring: { engineId: 'round-sum', ranking: 'lowest' }, participants, totals: { [ann.id]: 3, [bob.id]: 9 },
    entries: { rounds: [{ id: 'r', scores: { [ann.id]: 3, [bob.id]: 9 } }] },
  };
  const described = describeSession(session);
  assert.deepEqual(described.rounds, [{ Ann: 3, Bob: 9 }]);
  assert.deepEqual(described.players, [{ name: 'Ann', total: 3, won: true }, { name: 'Bob', total: 9 }]);
  assert.deepEqual(buildStatistics([session], ['Bob', 'Ann']).headToHead, { sharedSessions: 1, wins: { Bob: 0, Ann: 1 }, bothOrNeitherWon: 0 });
});
