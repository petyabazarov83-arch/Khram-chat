const ROOM_THEMES = new Set(['midnight', 'ocean', 'aurora', 'sunset']);

function cleanText(value, maxLength) {
  return Array.from(String(value == null ? '' : value).trim()).slice(0, maxLength).join('');
}

function normalizeRoom(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Некорректные данные комнаты.');
  }

  const theme = ROOM_THEMES.has(input.theme) ? input.theme : 'midnight';
  const accent = /^#[0-9a-f]{6}$/i.test(String(input.accent || ''))
    ? String(input.accent).toLowerCase()
    : '#f59e0b';

  const pins = Array.isArray(input.pins) ? input.pins.slice(0, 4).map((pin) => ({
    emoji: cleanText(pin && pin.emoji || '✦', 4) || '✦',
    title: cleanText(pin && pin.title, 36),
    detail: cleanText(pin && pin.detail, 90)
  })).filter((pin) => pin.title || pin.detail) : [];

  return {
    emoji: cleanText(input.emoji || '✨', 4) || '✨',
    headline: cleanText(input.headline, 48),
    about: cleanText(input.about, 280),
    theme,
    accent,
    pins,
    visibility: input.visibility === 'public' ? 'public' : 'private'
  };
}

module.exports = { normalizeRoom, ROOM_THEMES };
