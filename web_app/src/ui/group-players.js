import { createId } from '../state/repositories.js';
import { seatIdentityError, SHARED_SEAT } from '../utils/seats.js';

const blankMember = () => ({ userId: '', displayName: '' });

export function sharedSeatPicker(members, selected, seatLabel, onChange, { t }) {
  const container = document.createElement('div');
  container.className = 'shared-seat-picker';
  const pair = [selected?.[0] ?? blankMember(), selected?.[1] ?? blankMember()];
  pair.forEach((current, index) => {
    const select = document.createElement('select');
    const label = document.createElement('label');
    const playerLabel = t('cloud.sharedSeatMember', { number: index + 1 });
    label.textContent = playerLabel;
    select.setAttribute('aria-label', t('cloud.sharedSeatMemberFor', { seat: seatLabel, member: playerLabel }));
    const available = current.userId && !members.some(({ id }) => id === current.userId)
      ? [...members, { id: current.userId, name: current.displayName }]
      : members;
    select.append(new Option(t('cloud.chooseMember'), ''),
      ...available.map(({ id, name, username }) => new Option(username ? `${name} (${username})` : name, id)));
    select.value = current.userId;
    select.addEventListener('change', () => {
      const member = available.find(({ id }) => id === select.value);
      pair[index] = member ? { userId: member.id, displayName: member.name } : blankMember();
      onChange([...pair]);
    });
    label.append(select);
    container.append(label);
  });
  return container;
}

export function playerPicker(container, { members, players, onChange, fixed = false }, i18n) {
  container.replaceChildren();
  const field = document.createElement('fieldset');
  field.className = 'cloud-players';
  const legend = document.createElement('legend');
  legend.textContent = i18n.t('cloud.players');
  field.append(legend);
  const options = [{ id: '', name: i18n.t('cloud.guest') }, { id: SHARED_SEAT, name: i18n.t('cloud.sharedSeat') }, ...members];
  const addButton = (text, callback) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = text;
    button.addEventListener('click', callback);
    return button;
  };
  const draw = () => playerPicker(container, { members, players, onChange, fixed }, i18n);
  players.forEach((player, index) => {
    const row = document.createElement('div');
    row.className = 'cloud-player-row';
    const select = document.createElement('select');
    const seatLabel = i18n.t('cloud.playerType', { number: index + 1 });
    select.className = 'cloud-player-type';
    select.setAttribute('aria-label', seatLabel);
    const available = player.userId && !options.some(({ id }) => id === player.userId)
      ? [...options, { id: player.userId, name: player.displayName }]
      : options;
    for (const member of available) {
      const option = document.createElement('option');
      option.value = member.id;
      option.textContent = member.name;
      select.append(option);
    }
    select.value = player.sharedSeat ? SHARED_SEAT : player.userId ?? '';
    select.addEventListener('change', () => {
      if (select.value === SHARED_SEAT) {
        player.userId = null;
        player.displayName = '';
        player.sharedSeat = [blankMember(), blankMember()];
      } else {
        delete player.sharedSeat;
        player.userId = select.value || null;
        player.displayName = available.find(({ id }) => id === select.value && id)?.name ?? '';
      }
      onChange();
      draw();
      if (player.sharedSeat) container.querySelectorAll('.cloud-player-row')[index].querySelector('.shared-seat-picker select').focus();
    });
    row.append(select);
    if (player.sharedSeat) {
      row.append(sharedSeatPicker(members, player.sharedSeat, seatLabel, (pair) => {
        player.sharedSeat = pair;
        player.displayName = pair.map(({ displayName }) => displayName).filter(Boolean).join(' / ');
        onChange();
      }, i18n));
    } else if (!player.userId) {
      const input = document.createElement('input');
      input.className = 'cloud-player-name';
      input.type = 'text';
      input.maxLength = 100;
      input.setAttribute('aria-label', i18n.t('cloud.guestName'));
      input.setAttribute('list', 'group-guest-suggestions');
      input.value = player.displayName;
      input.addEventListener('input', () => {
        player.displayName = input.value;
        onChange();
      });
      row.append(input);
    }
    if (!fixed && players.length > 2) {
      const remove = addButton('×', () => {
        players.splice(index, 1);
        onChange();
        draw();
        container.querySelectorAll('.cloud-player-type')[Math.min(index, players.length - 1)]?.focus();
      });
      remove.classList.add('cloud-player-remove');
      remove.title = i18n.t('cloud.removePlayerNumber', { number: index + 1 });
      remove.setAttribute('aria-label', remove.title);
      row.append(remove);
    }
    field.append(row);
  });
  if (!fixed && players.length < 30) field.append(addButton(i18n.t('cloud.addPlayer'), () => {
    players.push(blankPlayer());
    onChange();
    draw();
  }));
  container.append(field);
}

export function blankPlayer() {
  return { id: createId('participant'), userId: null, displayName: '' };
}

export function validateGroupPlayers(players) {
  const participants = players.map((part) => ({ ...part, displayName: part.displayName.trim() }));
  if (participants.length < 2 || participants.some(({ displayName, sharedSeat }) => !displayName && !sharedSeat)) {
    return { valid: false, error: 'errors.playersMinimum' };
  }
  const error = seatIdentityError(participants);
  if (error) return { valid: false, error };
  return { valid: true, participants };
}
