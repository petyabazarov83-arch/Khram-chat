const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVoicePreferences } = require('../voicePreferences');

test('normalizes the voice message visual style', () => {
  assert.deepEqual(normalizeVoicePreferences({ voiceStyle: 'dots' }), { voiceStyle: 'dots' });
  assert.deepEqual(normalizeVoicePreferences({ voiceStyle: 'invalid' }), { voiceStyle: 'wave' });
  assert.throws(() => normalizeVoicePreferences([]), TypeError);
});
