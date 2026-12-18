export function formatEloChanges(changes, i18n) {
  const options = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  const rating = new Intl.NumberFormat(i18n.locale, options);
  const signed = new Intl.NumberFormat(i18n.locale, { ...options, signDisplay: 'exceptZero' });
  return changes.map(({ displayName, change, after }) => i18n.t('elo.seatChange', {
    name: displayName, change: signed.format(change), rating: rating.format(after),
  })).join(' · ');
}

export function renderEloPreview(container, session, preview, i18n) {
  container.replaceChildren();
  container.classList.toggle('hidden', !preview);
  if (!preview) return;

  const title = document.createElement('h3');
  title.id = 'elo-preview-title';
  title.textContent = i18n.t('elo.previewTitle');
  const description = document.createElement('p');
  description.textContent = i18n.t('elo.previewDescription');
  container.append(title, description);

  const total = document.createElement('div');
  total.className = 'elo-preview-total';
  const totalHeading = document.createElement('strong');
  totalHeading.textContent = i18n.t('elo.previewTotal');
  const totalResult = document.createElement('div');
  totalResult.textContent = preview.net.length ? formatEloChanges(preview.net, i18n) : i18n.t('elo.previewUnrated');
  total.append(totalHeading, totalResult);
  container.append(total);

  session.entries.races.forEach((race, index) => {
    const row = document.createElement('div');
    row.className = 'elo-preview-race';
    const heading = document.createElement('strong');
    heading.textContent = i18n.t('elo.previewRace', {
      number: index + 1, track: race.track || i18n.t('marioKart.trackNotSet'),
    });
    const changes = preview.byRace.get(race.id);
    const result = document.createElement('div');
    result.textContent = changes ? formatEloChanges(changes, i18n) : i18n.t('elo.previewUnrated');
    row.append(heading, result);
    container.append(row);
  });
}

export function renderRaceEloPreview(container, title, changes, i18n) {
  container.replaceChildren();
  container.classList.toggle('hidden', changes === null);
  if (changes === null) return;
  const heading = document.createElement('h3');
  heading.textContent = i18n.t(title);
  const result = document.createElement('div');
  result.textContent = changes.length ? formatEloChanges(changes, i18n) : i18n.t('elo.previewUnrated');
  container.append(heading, result);
}
