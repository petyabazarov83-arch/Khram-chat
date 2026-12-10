const CHRONICLE_KINDS = new Set(['memory', 'event', 'milestone']);

function normalizeChronicleEntry(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Некорректная запись летописи.');
  const clean = (value, limit) => Array.from(String(value == null ? '' : value).trim()).slice(0, limit).join('');
  const title = clean(input.title, 100);
  const detail = clean(input.detail, 400);
  const eventDate = String(input.eventDate || '').slice(0, 10);
  if (!title) throw new TypeError('У записи должно быть название.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !Number.isFinite(Date.parse(eventDate + 'T00:00:00Z'))) {
    throw new TypeError('Укажи корректную дату события.');
  }
  return {
    title,
    detail,
    emoji: clean(input.emoji || '📖', 4) || '📖',
    kind: CHRONICLE_KINDS.has(input.kind) ? input.kind : 'memory',
    eventDate
  };
}
module.exports = { normalizeChronicleEntry, CHRONICLE_KINDS };
