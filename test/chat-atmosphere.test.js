const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeChatAtmosphere } = require('../chatAtmosphere');

test('accepts only supported chat atmospheres', () => {
  assert.equal(normalizeChatAtmosphere({ atmosphere: 'ocean' }).atmosphere, 'ocean');
  assert.equal(normalizeChatAtmosphere({ atmosphere: 'unknown' }).atmosphere, 'classic');
  assert.throws(() => normalizeChatAtmosphere(null), TypeError);
});
