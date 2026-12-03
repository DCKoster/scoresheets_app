import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCopyPlayers } from '../web_app/src/ui/copy-session.js';
import { SHARED_SEAT } from '../web_app/src/utils/seats.js';

const session = (...names) => ({ participants: names.map((displayName) => ({ displayName })) });

test('batch review combines repeated names and only preselects a unique display name match', () => {
  const players = buildCopyPlayers([
    session(' Daniël ', 'Sam', 'New Guest'),
    session('DANIE\u0308L', 'new guest', 'Different name'),
  ], [
    { id: 'one', name: 'Daniël', username: 'different-name' },
    { id: 'two', name: 'Sam', username: 'sam-2' },
    { id: 'three', name: 'SAM', username: 'sam-3' },
  ]);
  assert.equal(players.size, 4);
  assert.equal(players.get('name:daniël').value, 'one');
  assert.equal(players.get('name:sam').value, '');
  assert.equal(players.get('name:sam').ambiguous, true);
  assert.equal(players.get('name:new guest').value, '');
  assert.equal(players.get('name:different name').value, '', 'A matching username is not a matching display name');
});

test('slash names suggest members without automatically assigning a shared seat', () => {
  const players = buildCopyPlayers([session('Daniël/Carlos', 'Sam / Carlos', 'Carlos / Missing', 'Carlos/Carlos')], [
    { id: 'one', name: 'Daniël' },
    { id: 'two', name: 'Carlos' },
    { id: 'three', name: 'Sam' },
    { id: 'four', name: 'Sam' },
  ]);
  const choices = [...players.values()];
  assert.equal(choices[0].value, '');
  assert.deepEqual(choices[0].pair.map(({ userId }) => userId), ['one', 'two']);
  assert.deepEqual(choices.slice(1).map(({ looksShared, value }) => [looksShared, value]), [[true, ''], [true, ''], [true, '']]);
  assert.equal(choices[1].pair[0], null);
});

test('an exact slash-name account wins over an inferred pair, but explicit pairs still preselect', () => {
  const members = [{ id: 'one', name: 'Alex' }, { id: 'two', name: 'Taylor' }, { id: 'solo', name: 'Alex / Taylor' }];
  const explicit = { participants: [{ displayName: 'Alex / Taylor', sharedSeat: [
    { userId: 'one', displayName: 'Alex' }, { userId: 'two', displayName: 'Taylor' },
  ] }] };
  const [solo, pair] = buildCopyPlayers([session('Alex / Taylor'), explicit], members).values();
  assert.equal(solo.value, 'solo');
  assert.equal(solo.explicitPair, false);
  assert.equal(pair.value, SHARED_SEAT);
  assert.equal(pair.explicitPair, true);
});

test('suggested usernames are distinct even when several imported names produce the same handle', () => {
  const players = buildCopyPlayers([session('José', 'Jose', '李')], [
    { id: 'one', name: 'Existing Member', username: 'jose' },
  ]);
  assert.deepEqual([...players.values()].map(({ username }) => username), ['jose-2', 'jose-3', 'player']);
});
