const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCapsule } = require('../timeCapsule');

test('accepts a valid future capsule', () => {
  const now = Date.now();
  const result = normalizeCapsule({
    targetUid: 'user-2',
    content: 'Привет из прошлого',
    openAt: new Date(now + 3600000).toISOString()
  }, now);
  assert.equal(result.targetUid, 'user-2');
  assert.equal(result.isGroup, false);
});

test('rejects invalid, too-soon and oversized capsules', () => {
  const now = Date.now();
  assert.throws(() => normalizeCapsule(null, now), TypeError);
  assert.throws(() => normalizeCapsule({ targetUid: 'user-2', content: 'x', openAt: new Date(now + 1000).toISOString() }, now), /минимум за минуту/);
  assert.throws(() => normalizeCapsule({ targetUid: 'user-2', content: 'x'.repeat(2001), openAt: new Date(now + 3600000).toISOString() }, now), /2000 символов/);
});
