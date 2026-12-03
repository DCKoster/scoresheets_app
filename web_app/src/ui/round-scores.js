export function formatRoundScores(session, round, locale) {
  const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 });
  const format = (score) => Number.isFinite(score) ? number.format(score) : String(score ?? '—');
  const categories = session.scoreCategories ?? [];
  return session.participants.map(({ id, displayName }) => {
    const score = round.scores[id];
    return categories.length
      ? `${displayName} (${categories.map((category) => `${category} ${format(score?.[category])}`).join(', ')})`
      : `${displayName} ${format(score)}`;
  }).join(' | ');
}
