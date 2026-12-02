import { createId } from '../state/repositories.js';
import { groupPlayerKey, SHARED_SEAT } from '../utils/seats.js';
import { sharedSeatPicker, validateGroupPlayers } from './group-players.js';

const NEW_USER = ':new';
const normalizeName = (name) => name.trim().normalize('NFC').toLowerCase();
const sourcePlayerKey = (seat) => seat.sharedSeat ? groupPlayerKey(seat) : `name:${normalizeName(seat.displayName)}`;

export function buildCopyPlayers(sessions, members) {
  const membersByName = new Map();
  const taken = new Set(members.map(({ username }) => username).filter(Boolean));
  for (const member of members) {
    const key = normalizeName(member.name);
    const matches = membersByName.get(key) ?? [];
    matches.push(member);
    membersByName.set(key, matches);
  }
  const players = new Map();
  for (const session of sessions) {
    for (const seat of session.participants) {
      const { displayName, sharedSeat } = seat;
      const key = sourcePlayerKey(seat);
      if (players.has(key)) continue;
      const name = displayName.trim();
      const matches = membersByName.get(normalizeName(name)) ?? [];
      const memberId = !sharedSeat && matches.length === 1 ? matches[0].id : '';
      const names = sharedSeat?.map((member) => member.displayName) ?? name.split('/').map((part) => part.trim());
      const looksShared = names.length === 2 && names.every(Boolean);
      const pair = looksShared ? names.map((part, index) => {
        const byId = sharedSeat && members.find(({ id }) => id === sharedSeat[index].userId);
        const matches = membersByName.get(normalizeName(part));
        const member = byId || (matches?.length === 1 ? matches[0] : null);
        return member ? { userId: member.id, displayName: member.name } : null;
      }) : [];
      const matchedPair = pair.length === 2 && pair.every(Boolean) && pair[0].userId !== pair[1].userId;
      const base = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'player';
      let username = base;
      if (!memberId && !looksShared) {
        for (let suffix = 2; taken.has(username); suffix += 1) username = `${base}-${suffix}`;
        taken.add(username);
      }
      players.set(key, {
        name, memberId, value: matchedPair ? SHARED_SEAT : memberId, username, ambiguous: matches.length > 1,
        looksShared, pair,
      });
    }
  }
  return players;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function option(value, label) {
  const node = element('option', label);
  node.value = value;
  return node;
}

function button(label, type = 'button', secondary = true) {
  const node = element('button', label);
  node.type = type;
  if (secondary) node.className = 'secondary';
  return node;
}

export function openCopySessions(sessions, destinations, { i18n, repository, viewHistory, canCreateUsers, batch = false }) {
  const { t, formatDateTime } = i18n;
  const copyLabel = t(batch ? 'cloud.copySessions' : 'cloud.copySession');
  const describe = (session) => `${session.gameNameAtPlay} · ${formatDateTime(session.createdAt)}`;
  const dialog = element('dialog');
  dialog.className = 'session-copy-dialog';
  const title = element('h2', copyLabel);
  title.id = 'copy-session-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const summary = element('p', batch ? t('cloud.copySelected', { count: sessions.length }) : describe(sessions[0]));
  const form = element('form');
  const targetLabel = element('label', t('cloud.copyDestination'));
  const target = element('select');
  target.required = true;
  target.append(option('', t('cloud.chooseGroup')), ...destinations.map(({ id, name }) => option(id, name)));
  targetLabel.append(target);

  const players = element('fieldset');
  players.className = 'cloud-players hidden';
  const credentials = element('section');
  credentials.className = 'copy-credentials hidden';
  credentials.append(element('h3', t('cloud.copyNewAccounts')), element('p', t('cloud.shareCode')));
  const status = element('p');
  status.setAttribute('role', 'status');
  const errors = element('ul');
  errors.className = 'copy-errors';
  const retry = button(t('cloud.retryRoster'));
  retry.classList.add('hidden');
  const actions = element('div');
  actions.className = 'button-row';
  const save = button(copyLabel, 'submit', false);
  const close = button(t('games.cancel'));
  close.addEventListener('click', () => dialog.close());
  actions.append(save, close);
  form.append(targetLabel, players, retry, status, errors, credentials, actions);
  dialog.append(title, summary, form);

  let current;
  let members = [];
  let assignments = new Map();
  let ready = false;
  let saving = false;
  let started = false;
  let finished = false;
  const outcomes = new Map();
  const pending = () => sessions.filter(({ id }) => !outcomes.has(id));
  const feedback = (key, parameters) => {
    status.textContent = key ? t(key === 'cloud.offline' ? 'cloud.copyOffline' : key, parameters) : '';
  };
  function updateControls() {
    target.disabled = started || saving;
    close.disabled = saving;
    players.disabled = !ready || saving;
    save.disabled = !ready || saving || finished;
    players.classList.toggle('hidden', !ready || finished);
  }
  function showResult(group) {
    if (!batch) {
      const key = { copied: 'cloud.copied', already: 'cloud.alreadyCopied', deleted: 'cloud.importDeleted' }[outcomes.get(sessions[0].id)];
      feedback(key, { group: group.name });
      return;
    }
    const counts = { copied: 0, already: 0, deleted: 0 };
    for (const outcome of outcomes.values()) counts[outcome] += 1;
    feedback(pending().length ? 'cloud.copyIncomplete' : 'cloud.copyComplete', {
      ...counts, group: group.name, remaining: pending().length,
    });
  }
  function finish(group) {
    finished = true;
    errors.replaceChildren();
    showResult(group);
    targetLabel.classList.add('hidden');
    const history = button(t('cloud.openGroupHistory'), 'button', false);
    history.addEventListener('click', () => {
      dialog.close();
      void viewHistory(group.id);
    });
    save.replaceWith(history);
    close.textContent = t('cloud.close');
    updateControls();
    history.focus();
  }

  function renderPlayers() {
    players.replaceChildren(element('legend', t('cloud.players')));
    const bulkUpdates = [];
    const bulk = element('div');
    bulk.className = 'copy-bulk';
    const guests = button(t('cloud.copyUnmatchedGuests'));
    const accounts = button(t('cloud.copyUnmatchedAccounts'));
    const bulkTargets = () => bulkUpdates.filter(({ player }) => !player.memberId && !player.looksShared
      && ['', NEW_USER].includes(player.value));
    const applyBulk = (value) => {
      for (const { update } of bulkTargets()) update(value);
      bulkVisibility();
    };
    const bulkVisibility = () => { bulk.hidden = !bulkTargets().length; };
    guests.addEventListener('click', () => applyBulk(''));
    accounts.addEventListener('click', () => applyBulk(NEW_USER));
    bulk.append(element('span', t('cloud.copyUnmatched')), guests, ...(canCreateUsers ? [accounts] : []));
    if (batch) players.append(bulk);
    for (const player of assignments.values()) {
      const { name, ambiguous, looksShared } = player;
      const picker = element('div');
      picker.className = 'copy-player';
      const label = element('label', name);
      const select = element('select');
      select.setAttribute('aria-label', t('cloud.copyPlayer', { name }));
      select.append(option('', t('cloud.guest')), option(SHARED_SEAT, t('cloud.sharedSeat')), ...members.map(({ id, username, name }) =>
        option(id, username ? `${name} (${username})` : name)));
      if (canCreateUsers && !looksShared) select.append(option(NEW_USER, t('cloud.copyCreateUser')));
      label.append(select);
      picker.append(label);
      if (ambiguous) picker.append(element('small', t('cloud.copyAmbiguous')));
      if (looksShared) picker.append(element('small', t('cloud.copySharedHint')));
      let pairPicker;
      const usernameLabel = element('label', t('cloud.username'));
      const username = element('input');
      username.type = 'text';
      username.required = true;
      username.maxLength = 80;
      username.pattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]{0,79}';
      username.autocapitalize = 'none';
      username.spellcheck = false;
      username.value = player.username;
      username.setAttribute('aria-label', t('cloud.copyUsername', { name }));
      username.addEventListener('input', () => { player.username = username.value; });
      usernameLabel.append(username);
      picker.append(usernameLabel);
      const update = (value) => {
        player.value = select.value = value;
        if (value === SHARED_SEAT && !pairPicker) {
          pairPicker = sharedSeatPicker(members, player.pair, name, (pair) => { player.pair = pair; }, i18n);
          picker.insertBefore(pairPicker, usernameLabel);
        }
        if (pairPicker) pairPicker.hidden = value !== SHARED_SEAT;
        usernameLabel.classList.toggle('hidden', value !== NEW_USER);
        username.disabled = value !== NEW_USER;
      };
      select.addEventListener('change', () => {
        update(select.value);
        bulkVisibility();
      });
      update(player.value);
      bulkUpdates.push({ player, update });
      players.append(picker);
    }
    bulkVisibility();
  }

  function reviewPlayers(previous = new Map()) {
    assignments = buildCopyPlayers(pending(), members);
    for (const [key, player] of assignments) {
      const before = previous.get(key);
      if (!before) continue;
      player.username = before.username;
      if (before.value === SHARED_SEAT) {
        player.value = SHARED_SEAT;
        player.pair = before.pair.map((member) => members.some(({ id }) => id === member?.userId) ? member : null);
      } else if (!before.value || (before.value === NEW_USER && !player.looksShared) || members.some(({ id }) => id === before.value)) {
        player.value = before.value;
      }
    }
  }

  async function loadReview({ keepLinks = false } = {}) {
    const previous = keepLinks ? assignments : new Map();
    const destination = target.value ? repository(target.value) : null;
    const group = destinations.find(({ id }) => id === target.value);
    current = destination;
    if (!keepLinks) {
      outcomes.clear();
      errors.replaceChildren();
    }
    ready = false;
    updateControls();
    retry.classList.add('hidden');
    feedback(destination ? 'cloud.loadingRoster' : '');
    if (!destination) return;
    const active = () => current === destination && dialog.open;
    try {
      const { members: roster } = await destination.request('data');
      if (!active()) return;
      const existing = [];
      const ids = pending().map(({ id }) => id);
      for (let index = 0; index < ids.length; index += 100) {
        const { matches } = await destination.request('import-status', { method: 'POST', body: { ids: ids.slice(index, index + 100) } });
        if (!active()) return;
        existing.push(...matches);
      }
      for (const { id, status } of existing) outcomes.set(id, status);
      members = roster.filter(({ status }) => !status || status === 'active');
      if (!pending().length) {
        finish(group);
        return;
      }
      reviewPlayers(previous);
      renderPlayers();
      ready = true;
      if (keepLinks) showResult(group);
      else feedback(outcomes.size ? 'cloud.copyPreviouslyImported' : '', { count: outcomes.size });
      updateControls();
    } catch (error) {
      if (!active()) return;
      feedback(error.message);
      retry.classList.remove('hidden');
    }
  }

  function addCredential({ username, code }, name) {
    const label = element('label', name);
    const field = element('input');
    field.type = 'text';
    field.readOnly = true;
    field.value = `${username} · ${code}`;
    field.addEventListener('focus', () => field.select());
    label.append(field);
    credentials.append(label);
    credentials.classList.remove('hidden');
  }
  function mapParticipants(session) {
    return session.participants.map((seat) => {
      const key = sourcePlayerKey(seat);
      const { sharedSeat: _sharedSeat, ...player } = seat;
      const { value, pair } = assignments.get(key);
      if (value === SHARED_SEAT) return { ...player, userId: null, sharedSeat: pair };
      return { ...player, userId: value === NEW_USER ? `new:${key}` : value || null };
    });
  }

  target.addEventListener('change', () => void loadReview());
  retry.addEventListener('click', () => void loadReview({ keepLinks: started }));
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ready || saving || finished) return;
    const destination = current;
    const group = destinations.find(({ id }) => id === destination.groupId);
    errors.replaceChildren();
    const work = pending();
    for (const session of work) {
      const validation = validateGroupPlayers(mapParticipants(session));
      if (!validation.valid) {
        feedback('cloud.copyFailed', { session: describe(session), error: t(validation.error) });
        return;
      }
    }
    const newPlayers = [...assignments.values()].filter(({ value }) => value === NEW_USER);
    const usernames = new Set();
    for (const { name, username } of newPlayers) {
      const key = username.toLowerCase();
      if (usernames.has(key)) {
        feedback('cloud.copyUserFailed', { name, error: t('cloud.usernameUnavailable') });
        return;
      }
      usernames.add(key);
    }
    saving = started = true;
    close.textContent = t('cloud.close');
    updateControls();
    try {
      for (const player of newPlayers) {
        const { name, username } = player;
        feedback('cloud.copyCreatingUser', { name });
        try {
          const created = await destination.request('members', { method: 'POST', body: { name, username, createOnly: true } });
          player.value = player.memberId = created.userId;
          members.push({ id: created.userId, name, username: created.username });
          addCredential(created, name);
        } catch (error) {
          feedback('cloud.copyUserFailed', { name, error: t(error.message) });
          return;
        }
      }

      let staleRoster = false;
      for (const session of work) {
        feedback(batch ? 'cloud.copyProgress' : 'cloud.copying', { count: outcomes.size, total: sessions.length });
        try {
          const { alreadyPresent } = await destination.request('sync', { method: 'POST', body: {
            type: 'import', operationId: createId('operation'), expectedRevision: 0,
            match: { ...session, participants: validateGroupPlayers(mapParticipants(session)).participants },
          } });
          outcomes.set(session.id, alreadyPresent ? 'already' : 'copied');
        } catch (error) {
          if (error.message === 'cloud.importDeleted') {
            outcomes.set(session.id, 'deleted');
            continue;
          }
          const parameters = {
            session: describe(session), error: t(error.message === 'cloud.offline' ? 'cloud.copyOffline' : error.message),
          };
          if (batch) errors.append(element('li', t('cloud.copyFailed', parameters)));
          else feedback('cloud.copyFailed', parameters);
          staleRoster ||= error.message === 'cloud.participantOutsideGroup';
          if (error.status === 401 || error.status === 403 || error.message === 'cloud.offline') break;
        }
      }
      if (!pending().length) finish(group);
      else {
        if (staleRoster) await loadReview({ keepLinks: true });
        else {
          reviewPlayers(assignments);
          if (batch) showResult(group);
        }
      }
    } finally {
      if (ready && !finished) renderPlayers();
      saving = false;
      updateControls();
    }
  });
  updateControls();
  document.body.append(dialog);
  dialog.showModal();
}
