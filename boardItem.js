function normalizeBoardItem(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Некорректная карточка доски.');
  }
  const clean = (value, limit) => Array.from(String(value == null ? '' : value).trim()).slice(0, limit).join('');
  const title = clean(input.title, 100);
  const detail = clean(input.detail, 240);
  if (!title) throw new TypeError('У карточки должно быть название.');
  return { title, detail, emoji: clean(input.emoji || '📌', 4) || '📌' };
}
module.exports = { normalizeBoardItem };
