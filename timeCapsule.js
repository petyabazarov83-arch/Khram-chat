function normalizeCapsule(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Некорректные данные послания.');
  }
  const targetUid = String(input.targetUid || '').trim();
  const content = String(input.content || '').trim();
  const isGroup = Boolean(input.isGroup);
  const openAt = new Date(input.openAt);
  if (!targetUid || targetUid.length > 180) throw new TypeError('Не выбран чат для послания.');
  if (targetUid === 'bot-assistant' && !isGroup) throw new TypeError('Послания нельзя отправлять ИИ-помощнику.');
  if (!content || Array.from(content).length > 2000) throw new TypeError('Текст послания должен содержать от 1 до 2000 символов.');
  if (!Number.isFinite(openAt.getTime())) throw new TypeError('Укажите корректную дату открытия.');
  if (openAt.getTime() < now + 60000) throw new TypeError('Послание можно запланировать минимум за минуту.');
  if (openAt.getTime() > now + 365 * 24 * 60 * 60 * 1000) throw new TypeError('Нельзя планировать послание дальше чем на год.');
  return { targetUid, isGroup, content, openAt: openAt.toISOString() };
}

module.exports = { normalizeCapsule };
