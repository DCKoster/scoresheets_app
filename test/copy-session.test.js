import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCopyPlayers } from '../web_app/src/ui/copy-session.js';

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
  assert.equal(players.get('daniël').value, 'one');
  assert.equal(players.get('sam').value, '');
  assert.equal(players.get('sam').ambiguous, true);
  assert.equal(players.get('new guest').value, '');
  assert.equal(players.get('different name').value, '', 'A matching username is not a matching display name');
});

test('suggested usernames are distinct even when several imported names produce the same handle', () => {
  const players = buildCopyPlayers([session('José', 'Jose', '李')], [
    { id: 'one', name: 'Existing Member', username: 'jose' },
  ]);
  assert.deepEqual([...players.values()].map(({ username }) => username), ['jose-2', 'jose-3', 'player']);
});
