const VOICE_STYLES = new Set(['wave', 'bars', 'dots']);

function normalizeVoicePreferences(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Некорректные настройки голосовых сообщений.');
  }
  return {
    voiceStyle: VOICE_STYLES.has(input.voiceStyle) ? input.voiceStyle : 'wave',
    soundsEnabled: input.soundsEnabled !== false
  };
}

module.exports = { normalizeVoicePreferences, VOICE_STYLES };
