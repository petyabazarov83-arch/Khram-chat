const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalStorage } = require('../storage');

test('signed file URLs verify only for the matching file', () => {
  const storage = createLocalStorage({ secret: 'test-secret-that-is-long-enough-for-hmac-123456' });
  const filename = '123e4567-e89b-12d3-a456-426614174000.png';
  const url = new URL(storage.signedUrl('uploads/' + filename), 'https://khram.example');
  const token = url.searchParams.get('token');

  assert.equal(storage.verify(filename, token), true);
  assert.equal(storage.verify('different-file.png', token), false);
  assert.equal(storage.verify(filename, token + 'tampered'), false);
});

test('file storage refuses unsafe keys and filenames', () => {
  const storage = createLocalStorage({ secret: 'test-secret-that-is-long-enough-for-hmac-123456' });
  assert.throws(() => storage.signedUrl('../private.txt'));
  assert.equal(storage.verify('../private.txt', 'anything'), false);
});

test('file storage requires a sufficiently long signing secret', () => {
  assert.throws(() => createLocalStorage({ secret: 'short' }));
});
