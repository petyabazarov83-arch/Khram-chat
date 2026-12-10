const CHAT_ATMOSPHERES = new Set(['classic', 'ocean', 'aurora', 'sunset', 'forest']);

function normalizeChatAtmosphere(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Некорректные настройки атмосферы.');
  }
  return {
    atmosphere: CHAT_ATMOSPHERES.has(input.atmosphere) ? input.atmosphere : 'classic'
  };
}

module.exports = { normalizeChatAtmosphere, CHAT_ATMOSPHERES };
