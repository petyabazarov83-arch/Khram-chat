const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRoom } = require('../roomData');

test('normalizes a valid public room and keeps only supported fields', () => {
  const room = normalizeRoom({
    emoji: '🌌',
    headline: 'Моё пространство',
    about: 'Привет!',
    theme: 'aurora',
    accent: '#AABBCC',
    visibility: 'public',
    pins: [{ emoji: '📚', title: 'Книги', detail: 'Люблю читать' }],
    unexpected: 'must not persist'
  });
  assert.equal(room.visibility, 'public');
  assert.equal(room.theme, 'aurora');
  assert.equal(room.accent, '#aabbcc');
  assert.equal(room.pins.length, 1);
  assert.equal(Object.hasOwn(room, 'unexpected'), false);
});

test('bounds text, pins and rejects malformed input', () => {
  const room = normalizeRoom({
    headline: 'x'.repeat(100),
    about: 'y'.repeat(500),
    pins: Array.from({ length: 8 }, (_, i) => ({ title: 'Pin ' + i }))
  });
  assert.equal([...room.headline].length, 48);
  assert.equal([...room.about].length, 280);
  assert.equal(room.pins.length, 4);
  assert.throws(() => normalizeRoom(null), TypeError);
});
