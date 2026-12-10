const crypto = require('crypto');
const path = require('path');

const KEY_PATTERN = /^uploads\/[a-f0-9-]+(?:\.[a-z0-9]{1,12})?$/i;
const URL_LIFETIME_SECONDS = 60 * 60;

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function createLocalStorage({ secret }) {
  const secretBytes = Buffer.from(String(secret || ''));
  if (secretBytes.length < 32) {
    throw new Error('AUTH_JWT_SECRET должен содержать не менее 32 байт для защиты ссылок на файлы.');
  }

  function signedUrl(key) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
      throw new Error('Некорректный ключ файла.');
    }
    const expiresAt = Math.floor(Date.now() / 1000) + URL_LIFETIME_SECONDS;
    const payload = Buffer.from(JSON.stringify({ key, expiresAt })).toString('base64url');
    const signature = crypto.createHmac('sha256', secretBytes).update(payload).digest('base64url');
    return '/uploads/' + encodeURIComponent(path.basename(key)) + '?token=' + payload + '.' + signature;
  }

  function verify(filename, token) {
    if (typeof filename !== 'string' || path.basename(filename) !== filename) return false;
    if (typeof token !== 'string' || token.length > 2048) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, signature] = parts;
    const expected = crypto.createHmac('sha256', secretBytes).update(payload).digest('base64url');
    if (!safeEqual(signature, expected)) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return data.key === 'uploads/' + filename
        && KEY_PATTERN.test(data.key)
        && Number.isInteger(data.expiresAt)
        && data.expiresAt >= Math.floor(Date.now() / 1000);
    } catch {
      return false;
    }
  }

  return { signedUrl, verify };
}

module.exports = { createLocalStorage };
