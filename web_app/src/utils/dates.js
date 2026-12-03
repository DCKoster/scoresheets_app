export function isSessionDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
