import { rankTotals } from '../scoring/engines.js';
import { getGameName } from '../data/games.js';
import { isSessionDate } from '../utils/dates.js';
import { formatRoundScores } from './round-scores.js';

function node(tag, text, className) { const value = document.createElement(tag); value.textContent = text; if (className) value.className = className; return value; }

export function groupSessionsByGame(sessions) {
  const groups = new Map();
  sessions.forEach((session) => {
    const id = String(session.gameId ?? session.gameNameAtPlay ?? '');
    if (!groups.has(id)) groups.set(id, { gameId: id, gameNameAtPlay: session.gameNameAtPlay || id, sessions: [] });
    groups.get(id).sessions.push(session);
  });
  return [...groups.values()];
}

function renderEloChanges(key, changes, i18n) {
  const options = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  const rating = new Intl.NumberFormat(i18n.locale, options);
  const signed = new Intl.NumberFormat(i18n.locale, { ...options, signDisplay: 'exceptZero' });
  const text = changes.map(({ displayName, change, after }) => i18n.t('elo.seatChange', {
    name: displayName, change: signed.format(change), rating: rating.format(after),
  })).join(' · ');
  return node('div', i18n.t(key, { changes: text }), 'history-elo-change');
}

function renderSession(session, currentNames, { onDelete, onEdit, onExportSession, onCopy, selection, elo }, i18n) {
  const item = node('div', '', 'list-item');
  const heading = node('div', '', 'history-session-heading');
  const game = currentNames.get(session.gameId) ?? session.gameNameAtPlay;
  if (selection) {
    const label = node('label', '', 'history-select-session');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selection.checked;
    checkbox.setAttribute('aria-label', i18n.t('cloud.selectSession', {
      game, date: i18n.formatDateTime(session.createdAt),
    }));
    checkbox.addEventListener('change', () => selection.onChange(checkbox.checked));
    label.append(checkbox, node('strong', game));
    heading.append(label);
  } else {
    heading.append(node('strong', game));
  }
  const edit = node('button', '✎', 'secondary history-edit');
  edit.type = 'button'; edit.setAttribute('aria-label', i18n.t('session.edit')); edit.title = i18n.t('session.edit');
  edit.addEventListener('click', () => onEdit(session));
  const exportButton = node('button', '⇩', 'secondary history-export-session');
  exportButton.type = 'button'; exportButton.setAttribute('aria-label', i18n.t('backup.exportSession')); exportButton.title = i18n.t('backup.exportSession');
  exportButton.addEventListener('click', () => onExportSession(session.id));
  const button = node('button', '🗑', 'delete history-delete');
  button.type = 'button'; button.setAttribute('aria-label', i18n.t('games.delete')); button.title = i18n.t('games.delete');
  button.addEventListener('click', () => onDelete(session.id, session));
  const actions = node('div', '', 'history-actions');
  if (onEdit) actions.append(edit);
  if (onExportSession) actions.append(exportButton);
  if (onCopy) {
    const copy = node('button', i18n.t('cloud.copySession'), 'secondary history-copy');
    copy.type = 'button';
    copy.addEventListener('click', () => onCopy(session));
    actions.append(copy);
  }
  if (onDelete) actions.append(button);
  if (actions.childElementCount) heading.append(actions);
  item.append(heading, node('small', i18n.formatDateTime(session.createdAt)));
  if (session.pending) item.append(node('p', i18n.t(session.syncError ?? 'cloud.pending'), 'muted'));
  const names = new Map(session.participants.map((participant) => [participant.id, participant.displayName]));
  if (session.scoring.engineId === 'winner-only') {
    const winners = Array.isArray(session.entries?.winnerIds) ? session.entries.winnerIds : session.entries?.winnerId == null ? [] : [session.entries.winnerId];
    item.append(node('p', winners.length ? i18n.t('session.winnerResult', { player: winners.map((id) => names.get(id) ?? i18n.t('common.unknown')).join(', ') }) : i18n.t('session.noWinner')));
  } else {
    const scores = rankTotals(session.totals, session.scoring.ranking).map(([id, score]) => `${names.get(id) ?? i18n.t('common.unknown')}: ${score}`).join(' | ');
    item.append(node('p', scores));
  }
  for (const { sharedSeat } of session.participants) {
    if (sharedSeat) item.append(node('small', i18n.t('cloud.sharedSeatSummary', {
      names: sharedSeat.map(({ displayName }) => displayName).join(' + '),
    }), 'history-shared-seat'));
  }
  if (session.scoring.engineId === 'round-sum') {
    const details = node('details', ''); details.append(node('summary', i18n.t('session.roundDetails')));
    session.entries.rounds.forEach((round, index) => {
      const scores = formatRoundScores(session, round, i18n.locale);
      details.append(node('div', i18n.t('session.round', { number: index + 1, scores })));
    });
    item.append(details);
  }
  if (session.scoring.engineId === 'mario-kart-8') {
    const details = node('details', ''); details.append(node('summary', i18n.t('session.roundDetails')));
    if (elo) details.append(renderEloChanges('elo.sessionChange', elo.net, i18n));
    (session.entries.races ?? []).forEach((race, index) => {
      const scores = session.participants.filter((participant) => race.participantIds.includes(participant.id)).map((participant) => `${participant.displayName} ${race.points[participant.id]}`).join(' | ');
      details.append(node('div', i18n.t('marioKart.raceSummary', { number: index + 1, track: race.track || i18n.t('marioKart.trackNotSet'), cc: race.cc, itemSet: race.itemSet, scores })));
      const changes = elo?.byRace.get(race.id);
      if (changes) details.append(renderEloChanges('elo.raceChange', changes, i18n));
    });
    item.append(details);
  }
  return item;
}

export function renderSavedSessions(savedList, sessions, games, options, i18n, grouped = false, onGroupChange = () => {}) {
  const { onDelete, onEdit, onExport, onExportSession, onImport, onCopy, copySelection, eloBySession, canEdit = () => true } = options;
  savedList.replaceChildren();
  const toggle = node('button', i18n.t('session.groupByGame'), 'secondary history-group-toggle');
  toggle.type = 'button'; toggle.setAttribute('aria-pressed', String(grouped));
  toggle.addEventListener('click', () => onGroupChange(!grouped));
  const exportButton = node('button', i18n.t('backup.export'), 'secondary history-export'); exportButton.type = 'button'; if (onExport) exportButton.addEventListener('click', onExport);
  const importButton = node('button', i18n.t('backup.import'), 'secondary history-import');
  importButton.type = 'button';
  const importInput = document.createElement('input'); importInput.type = 'file'; importInput.accept = 'application/json,.json'; importInput.className = 'hidden';
  importInput.addEventListener('change', async () => { if (importInput.files?.[0]) await onImport(importInput.files[0]); importInput.value = ''; });
  importButton.addEventListener('click', () => importInput.click());
  const controls = node('div', '', 'history-controls'); controls.append(toggle); if (onExport) controls.append(exportButton); if (onImport) controls.append(importButton, importInput); savedList.append(controls);
  if (!sessions.length) return savedList.append(node('p', i18n.t('session.noneSaved')));

  const copyable = onCopy ? sessions.filter(({ createdAt }) => isSessionDate(createdAt)) : [];
  const selecting = copyable.length && copySelection?.active;
  const checkboxes = [];
  let updateSelection;
  if (copyable.length && copySelection) {
    const ids = new Set(copyable.map(({ id }) => id));
    for (const id of copySelection.ids) if (!ids.has(id)) copySelection.ids.delete(id);
    const select = node('button', i18n.t(selecting ? 'games.cancel' : 'cloud.selectSessions'), 'secondary history-select');
    select.type = 'button';
    select.addEventListener('click', () => {
      copySelection.active = !selecting;
      if (selecting) copySelection.ids.clear();
      renderSavedSessions(savedList, sessions, games, options, i18n, grouped, onGroupChange);
      savedList.querySelector(selecting ? '.history-select' : '.history-select-all')?.focus();
    });
    controls.append(select);
    if (selecting) {
      const selectAll = node('button', '', 'secondary history-select-all');
      selectAll.type = 'button';
      const copy = node('button', i18n.t('cloud.copySessions'), 'history-copy-selected');
      copy.type = 'button';
      const count = node('span', '', 'history-selection-count');
      count.setAttribute('role', 'status');
      updateSelection = () => {
        const selected = copySelection.ids.size;
        count.textContent = i18n.t('cloud.copySelected', { count: selected });
        copy.disabled = selected === 0;
        selectAll.textContent = i18n.t(selected === copyable.length ? 'cloud.clearSelection' : 'cloud.selectAllSessions');
        checkboxes.forEach(([id, input]) => { input.checked = copySelection.ids.has(id); });
      };
      selectAll.addEventListener('click', () => {
        if (copySelection.ids.size === copyable.length) copySelection.ids.clear();
        else ids.forEach((id) => copySelection.ids.add(id));
        updateSelection();
      });
      copy.addEventListener('click', () => onCopy(copyable.filter(({ id }) => copySelection.ids.has(id)), true));
      controls.append(selectAll, copy, count);
      updateSelection();
    }
  }

  const currentNames = new Map(games.map((game) => [game.id, getGameName(game, i18n.locale)]));
  const render = (session) => {
    const validDate = isSessionDate(session.createdAt);
    const item = renderSession(session, currentNames, selecting && validDate ? {
      selection: {
        checked: copySelection.ids.has(session.id),
        onChange: (checked) => {
          if (checked) copySelection.ids.add(session.id);
          else copySelection.ids.delete(session.id);
          updateSelection();
        },
      },
    } : {
      ...(canEdit(session) ? { onDelete, onEdit } : {}), onExportSession,
      onCopy: onCopy && validDate && (() => onCopy([session])),
      elo: !session.pending && !session.syncError ? eloBySession?.get(session.id) : null,
    }, i18n);
    if (selecting && validDate) checkboxes.push([session.id, item.querySelector('input[type="checkbox"]')]);
    return item;
  };
  if (!grouped) {
    sessions.forEach((session) => savedList.append(render(session)));
    return;
  }

  groupSessionsByGame(sessions).forEach((group) => {
    const details = node('details', '', 'history-game-group');
    details.open = Boolean(selecting);
    const gameName = currentNames.get(group.gameId) ?? group.gameNameAtPlay;
    details.append(node('summary', i18n.t('session.gameGroup', { game: gameName, count: group.sessions.length })));
    group.sessions.forEach((session) => details.append(render(session)));
    savedList.append(details);
  });
}
