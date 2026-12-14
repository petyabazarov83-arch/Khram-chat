const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVoicePreferences } = require('../voicePreferences');

test('normalizes the voice message visual style and sound preference', () => {
  assert.deepEqual(normalizeVoicePreferences({ voiceStyle: 'dots' }), { voiceStyle: 'dots', soundsEnabled: true });
  assert.deepEqual(normalizeVoicePreferences({ voiceStyle: 'invalid', soundsEnabled: false }), { voiceStyle: 'wave', soundsEnabled: false });
  assert.throws(() => normalizeVoicePreferences([]), TypeError);
});
