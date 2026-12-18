import { groupPlayerKey } from '../utils/seats.js';

const STARTING_RATING = 1500;
const K = 32;
export const PROVISIONAL_RACES = 5;

/** Rate one result. Entries have unique keys and a rank (lower is better). */
export function rateEloResult(entries, ratingByKey) {
  if (entries.length < 2) return [];
  const before = entries.map(({ key }) => ratingByKey.get(key) ?? STARTING_RATING);
  const residuals = entries.map(() => 0);
  for (let a = 0; a < entries.length; a += 1) {
    for (let b = a + 1; b < entries.length; b += 1) {
      const expected = 1 / (1 + 10 ** ((before[b] - before[a]) / 400));
      const actual = entries[a].rank === entries[b].rank ? 0.5 : Number(entries[a].rank < entries[b].rank);
      const residual = actual - expected;
      residuals[a] += residual;
      residuals[b] -= residual;
    }
  }
  return entries.map((entry, index) => {
    const change = K * residuals[index] / (entries.length - 1);
    return { ...entry, before: before[index], after: before[index] + change, change };
  });
}

function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function compareSessions(a, b) { return compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id); }

/** Replay one private group's acknowledged Mario Kart 8 history. */
export function replayMarioKartElo(sessions) {
  const ratingByKey = new Map();
  const standings = new Map();
  const bySession = new Map();
  const timeline = [];
  const ordered = sessions.filter((session) => session.gameId === 'mario-kart-8'
    && session.scoring?.engineId === 'mario-kart-8' && !session.pending && !session.syncError)
    .sort(compareSessions);
  for (const session of ordered) {
    const seats = new Map();
    for (const seat of session.participants) {
      if (!seat.userId && seat.sharedSeat?.length !== 2) continue;
      seats.set(seat.id, {
        key: groupPlayerKey(seat), displayName: seat.displayName, shared: seat.sharedSeat?.length === 2,
      });
    }
    const byRace = new Map();
    const netByKey = new Map();
    for (const race of session.entries.races) {
      const entries = race.participantIds.flatMap((id) => {
        const seat = seats.get(id);
        return seat ? [{ ...seat, rank: Number(race.placements[id]) }] : [];
      });
      const changes = rateEloResult(entries, ratingByKey);
      if (!changes.length) continue;
      byRace.set(race.id, changes);
      timeline.push({ playedAt: session.createdAt, changes });
      for (const entry of changes) {
        const { key, displayName, shared, before, after } = entry;
        const ratedRaces = (standings.get(key)?.ratedRaces ?? 0) + 1;
        ratingByKey.set(key, after);
        standings.set(key, { key, displayName, shared, rating: after, ratedRaces, provisional: ratedRaces < PROVISIONAL_RACES });
        const start = netByKey.get(key)?.before ?? before;
        netByKey.set(key, { key, displayName, before: start, after, change: after - start });
      }
    }
    if (byRace.size) bySession.set(session.id, { byRace, net: [...netByKey.values()] });
  }
  return { standings: [...standings.values()], bySession, timeline };
}

/** Preview a draft session, optionally including a tentative new or edited race. */
export function previewMarioKartElo(confirmedSessions, session, currentRace = null) {
  if (!confirmedSessions || session.gameId !== 'mario-kart-8' || session.scoring?.engineId !== 'mario-kart-8') return null;
  const previous = confirmedSessions.filter((saved) => saved.id !== session.id && compareSessions(saved, session) < 0);
  const races = [...session.entries.races];
  if (currentRace) {
    const index = races.findIndex(({ id }) => id === currentRace.id);
    if (index === -1) races.push(currentRace);
    else races[index] = currentRace;
  }
  const draft = { ...session, entries: { ...session.entries, races }, pending: false, syncError: null };
  return replayMarioKartElo([...previous, draft]).bySession.get(session.id) ?? { byRace: new Map(), net: [] };
}

/** Points after rated races, with the last known rating carried into a clipped window. */
export function eloChartSeries(timeline, keys, start = 0) {
  const series = new Map(keys.map((key) => [key, []]));
  const prior = new Map();
  timeline.forEach(({ changes }, index) => {
    for (const { key, after } of changes) {
      if (!series.has(key)) continue;
      const point = { index, rating: after };
      if (index < start) prior.set(key, point);
      else series.get(key).push(point);
    }
  });
  for (const [key, point] of prior) {
    const points = series.get(key);
    if (points[0]?.index !== start) points.unshift({ ...point, index: start });
  }
  return series;
}
