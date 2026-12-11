'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveOwnerSetupCodeEnv } = require('./auth');

test('finds the canonical owner setup variable', () => {
  const result = resolveOwnerSetupCodeEnv({ OWNER_SETUP_CODE: 'a'.repeat(43) });
  assert.equal(result.value, 'a'.repeat(43));
  assert.equal(result.source, 'environment');
  assert.deepEqual(result.keys, ['OWNER_SETUP_CODE']);
});

test('finds a leading underscore and a prefixed Environment Group variable', () => {
  const leading = resolveOwnerSetupCodeEnv({ _OWNER_SETUP_CODE: 'b'.repeat(43) });
  assert.equal(leading.value, 'b'.repeat(43));
  assert.equal(leading.source, 'environment');

  const grouped = resolveOwnerSetupCodeEnv({ KHRAM_GROUP_OWNER_SETUP_CODE: 'c'.repeat(43) });
  assert.equal(grouped.value, 'c'.repeat(43));
  assert.equal(grouped.source, 'environment');
});

test('supports creator aliases and trims surrounding whitespace', () => {
  const result = resolveOwnerSetupCodeEnv({ CREATOR_SETUP_CODE: '  d'.repeat(0) + 'd'.repeat(43) + '  ' });
  assert.equal(result.value, 'd'.repeat(43));
});

test('fails closed when matching environment variables contain different codes', () => {
  const result = resolveOwnerSetupCodeEnv({
    OWNER_SETUP_CODE: 'e'.repeat(43),
    GROUP_OWNER_SETUP_CODE: 'f'.repeat(43)
  });
  assert.equal(result.value, '');
  assert.equal(result.conflict, true);
  assert.equal(result.source, 'environment-conflict');
  assert.deepEqual(result.keys, ['OWNER_SETUP_CODE', 'GROUP_OWNER_SETUP_CODE']);
});

test('does not mistake unrelated secrets for an owner setup code', () => {
  const result = resolveOwnerSetupCodeEnv({
    AUTH_JWT_SECRET: 'g'.repeat(96),
    KHRAM_SESSION_SECRET: 'h'.repeat(96),
    DATABASE_URL: 'postgres://example'
  });
  assert.equal(result.configured, false);
  assert.equal(result.source, 'pending');
  assert.equal(result.value, '');
});

test('does not fall back to another source when a matching variable is empty', () => {
  const result = resolveOwnerSetupCodeEnv({ _OWNER_SETUP_CODE: '   ' });
  assert.equal(result.configured, true);
  assert.equal(result.value, '');
  assert.equal(result.source, 'environment-empty');
});
