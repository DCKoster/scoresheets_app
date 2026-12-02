export const SHARED_SEAT = ':shared';

export function seatUserIds(seat) {
  if (seat.sharedSeat?.length) return seat.sharedSeat.map(({ userId }) => userId);
  return seat.userId ? [seat.userId] : [];
}

export function groupPlayerKey(seat) {
  if (seat?.sharedSeat?.length === 2) return `pair:${seatUserIds(seat).sort().join(':')}`;
  if (seat?.userId) return `member:${seat.userId}`;
  const name = String(seat?.displayName ?? '').trim().toLowerCase();
  return name && seat && Object.hasOwn(seat, 'userId') ? `guest:${name}` : name;
}

export function seatIdentityError(seats) {
  const people = new Set();
  const guests = new Set();
  for (const seat of seats) {
    if (seat.sharedSeat !== undefined && (seat.userId != null || !Array.isArray(seat.sharedSeat)
      || seat.sharedSeat.length !== 2 || seat.sharedSeat.some((member) => typeof member?.userId !== 'string'
        || !member.userId || typeof member.displayName !== 'string' || !member.displayName.trim()))) {
      return 'errors.sharedSeatMembers';
    }
    const ids = seatUserIds(seat);
    if (ids.length === 2 && ids[0] === ids[1]) return 'errors.sharedSeatMembers';
    if (ids.some((id) => people.has(id))) return 'errors.playerMultipleSeats';
    ids.forEach((id) => people.add(id));
    if (!ids.length) {
      const key = groupPlayerKey(seat);
      if (guests.has(key)) return 'errors.playersUnique';
      guests.add(key);
    }
  }
  return null;
}
