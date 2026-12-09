const crypto = require('crypto');
const { Pool } = require('pg');

function normalizePhone(value) {
  return String(value || '').replace(/[^\d+]/g, '');
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function createAuth({ app, io }) {
  const pool = process.env.DATABASE_URL ? new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
  }) : null;
  const jwtSecret = process.env.AUTH_JWT_SECRET;
  const adminPhone = normalizePhone(process.env.ADMIN_PHONE);
  const smsAeroReady = Boolean(process.env.SMSAERO_EMAIL && process.env.SMSAERO_API_KEY && process.env.SMSAERO_SIGN);
  const jwtReady = typeof jwtSecret === 'string' && Buffer.byteLength(jwtSecret) >= 32;
  const ownerPhoneReady = /^\+[1-9]\d{7,14}$/.test(adminPhone);
  const testLoginEnabled = Boolean(pool && jwtReady && typeof process.env.TEST_ACCOUNT_CODE === 'string' && process.env.TEST_ACCOUNT_CODE.length >= 24);
  const authEnabled = Boolean(pool && jwtReady && smsAeroReady && ownerPhoneReady);
  const sessionAuthEnabled = Boolean(pool && jwtReady && (authEnabled || testLoginEnabled));
  const requireAuth = process.env.REQUIRE_AUTH === 'true';
  const requestWindows = new Map();

  async function initialize() {
    if (!pool) {
      if (requireAuth) throw new Error('REQUIRE_AUTH включён, но DATABASE_URL не задан.');
      return;
    }
    if (requireAuth && !authEnabled) throw new Error('Для обязательного входа настройте AUTH_JWT_SECRET, ADMIN_PHONE и SMS Aero (SMSAERO_EMAIL, SMSAERO_API_KEY, SMSAERO_SIGN).');
    await pool.query(
      'CREATE TABLE IF NOT EXISTS users (' +
      'id BIGSERIAL PRIMARY KEY, uid TEXT NOT NULL UNIQUE, phone TEXT UNIQUE, ' +
      "username TEXT NOT NULL DEFAULT 'Путник', avatar TEXT NOT NULL DEFAULT '', " +
      "role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','owner','test')), " +
      'created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());' +
      "CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner ON users (role) WHERE role = 'owner';" +
      'CREATE TABLE IF NOT EXISTS auth_audit (' +
      'id BIGSERIAL PRIMARY KEY, actor_uid TEXT, action TEXT NOT NULL, target_uid TEXT, ' +
      "details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
      "CREATE TABLE IF NOT EXISTS chat_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_uid TEXT NOT NULL REFERENCES users(uid), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
      "CREATE TABLE IF NOT EXISTS group_members (group_id TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE, user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY (group_id,user_uid));" +
      "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, sender_uid TEXT NOT NULL REFERENCES users(uid), target_uid TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), edited_at TIMESTAMPTZ);" +
      "CREATE INDEX IF NOT EXISTS messages_chat_created ON messages (chat_id,created_at);" +
      "CREATE TABLE IF NOT EXISTS hidden_chats (user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, chat_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_uid,chat_id));"
    );
  }
  function signToken(user) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: user.uid, role: user.role, iat: now, exp: now + 2592000 })).toString('base64url');
    const body = header + '.' + payload;
    const signature = crypto.createHmac('sha256', jwtSecret).update(body).digest('base64url');
    return body + '.' + signature;
  }
  function verifyToken(token) {
    if (!jwtSecret || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const body = parts[0] + '.' + parts[1];
    const expected = crypto.createHmac('sha256', jwtSecret).update(body).digest('base64url');
    if (!safeEqual(parts[2], expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return payload.sub && payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
    } catch { return null; }
  }
  function publicUser(row) {
    return { uid: row.uid, username: row.username, avatar: row.avatar || '', phone: row.phone || '', role: row.role };
  }
  async function issueSession(res, row) {
    await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid) VALUES ($1,$2,$3)', [row.uid, 'login', row.uid]);
    res.set('Cache-Control', 'no-store');
    res.json({ token: signToken(row), user: publicUser(row) });
  }
  const pendingVerifications = new Map();

  async function smsAeroRequest(endpoint, body) {
    const credentials = Buffer.from(process.env.SMSAERO_EMAIL + ':' + process.env.SMSAERO_API_KEY).toString('base64');
    const response = await fetch('https://gate.smsaero.ru/v2/' + endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + credentials,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true) {
      const error = new Error(data.message || 'SMS-провайдер не принял запрос.');
      error.status = response.status === 429 ? 429 : 502;
      throw error;
    }
    return data;
  }
  function allowRequest(key, max, windowMs) {
    const now = Date.now();
    const item = requestWindows.get(key);
    if (!item || now - item.startedAt >= windowMs) {
      requestWindows.set(key, { startedAt: now, count: 1 });
      return true;
    }
    item.count += 1;
    return item.count <= max;
  }

  app.get('/api/auth/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: sessionAuthEnabled, smsEnabled: authEnabled, testLoginEnabled });
  });
  app.post('/api/auth/request-code', async (req, res) => {
    if (!authEnabled) return res.status(503).json({ error: 'Вход по SMS ещё не настроен на сервере.' });
    const phone = normalizePhone(req.body && req.body.phone);
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({ error: 'Введите номер в международном формате, например +79990000000.' });
    if (!allowRequest(req.ip + ':' + phone, 3, 600000)) return res.status(429).json({ error: 'Слишком много запросов. Попробуйте позже.' });
    try {
      const result = await smsAeroRequest('mobile-id/send', {
        number: phone.replace(/^\+/, ''),
        sign: process.env.SMSAERO_SIGN
      });
      const providerId = result.data && result.data.id;
      if (providerId === undefined || providerId === null) throw new Error('SMS-провайдер не вернул идентификатор проверки.');
      const requestId = crypto.randomUUID();
      pendingVerifications.set(requestId, { providerId, phone, createdAt: Date.now() });
      for (const [id, item] of pendingVerifications) {
        if (Date.now() - item.createdAt > 180000) pendingVerifications.delete(id);
      }
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, requestId, message: 'Запрос на SMS-подтверждение создан. Введите код, когда получите сообщение.' });
    } catch (error) {
      console.error('Ошибка отправки SMS:', error.message);
      res.status(error.status || 502).json({ error: 'Не удалось отправить SMS-код. Проверьте настройки SMS Aero.' });
    }
  });
  async function createPhoneUser(phone) {
    const isOwnerNumber = adminPhone && phone === adminPhone;
    const found = await pool.query('SELECT * FROM users WHERE phone = $1', [phone]);
    let row = found.rows[0];
    if (isOwnerNumber) {
      const owner = await pool.query("SELECT uid, phone FROM users WHERE role = 'owner' LIMIT 1");
      if (owner.rows[0] && owner.rows[0].phone !== phone) {
        const error = new Error('Аккаунт создателя уже закреплён за другим номером. Нужна ручная проверка.');
        error.status = 409;
        throw error;
      }
      if (row) {
        const updated = await pool.query("UPDATE users SET role='owner', updated_at=NOW() WHERE uid=$1 RETURNING *", [row.uid]);
        row = updated.rows[0];
      } else {
        const created = await pool.query("INSERT INTO users (uid,phone,username,role) VALUES ($1,$2,$3,'owner') RETURNING *", ['user-' + crypto.randomUUID(), phone, 'Создатель ХРАМ']);
        row = created.rows[0];
      }
    } else if (!row) {
      const created = await pool.query("INSERT INTO users (uid,phone,username,role) VALUES ($1,$2,$3,'user') RETURNING *", ['user-' + crypto.randomUUID(), phone, 'Путник']);
      row = created.rows[0];
    }
    return row;
  }

  async function finishPhoneVerification(requestId, pending, res) {
    const result = await smsAeroRequest('mobile-id/status', { id: pending.providerId });
    const status = Number(result.data && result.data.status);
    if (status === 1) {
      pendingVerifications.delete(requestId);
      const row = await createPhoneUser(pending.phone);
      await issueSession(res, row);
      return;
    }
    if (status === 2 || status === 16) {
      pendingVerifications.delete(requestId);
      res.status(401).json({ error: 'SMS-подтверждение не пройдено. Запросите новый код.' });
      return;
    }
    res.status(202).json({ pending: true, message: 'Код принят. Ожидаем окончательное подтверждение провайдера…' });
  }

  app.post('/api/auth/verify-code', async (req, res) => {
    if (!authEnabled) return res.status(503).json({ error: 'Вход по SMS ещё не настроен на сервере.' });
    const requestId = String(req.body && req.body.requestId || '');
    const code = String(req.body && req.body.code || '').trim();
    const pending = pendingVerifications.get(requestId);
    if (!pending || Date.now() - pending.createdAt > 180000) {
      pendingVerifications.delete(requestId);
      return res.status(400).json({ error: 'Запрос подтверждения истёк. Запросите новый SMS-код.' });
    }
    if (!pending.codeSubmitted) {
      if (!/^\\d{4,10}$/.test(code)) return res.status(400).json({ error: 'Введите код из SMS.' });
      if (!allowRequest(req.ip + ':' + requestId + ':verify', 8, 600000)) return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
      try {
        await smsAeroRequest('mobile-id/verify', {
          id: pending.providerId,
          sign: process.env.SMSAERO_SIGN,
          code
        });
        pending.codeSubmitted = true;
      } catch (error) {
        console.error('Ошибка проверки SMS:', error.message);
        return res.status(error.status || 502).json({ error: 'Не удалось проверить SMS-код. Проверьте код и попробуйте ещё раз.' });
      }
    }
    try {
      await finishPhoneVerification(requestId, pending, res);
    } catch (error) {
      console.error('Ошибка завершения SMS-подтверждения:', error.message);
      res.status(error.status || 502).json({ error: error.status === 409 ? error.message : 'Не удалось завершить вход. Попробуйте ещё раз.' });
    }
  });

  app.post('/api/auth/verification-status', async (req, res) => {
    if (!authEnabled) return res.status(503).json({ error: 'Вход по SMS ещё не настроен на сервере.' });
    const requestId = String(req.body && req.body.requestId || '');
    const pending = pendingVerifications.get(requestId);
    if (!pending || !pending.codeSubmitted || Date.now() - pending.createdAt > 180000) {
      pendingVerifications.delete(requestId);
      return res.status(400).json({ error: 'Запрос подтверждения истёк. Запросите новый SMS-код.' });
    }
    if (!allowRequest(req.ip + ':' + requestId + ':status', 20, 60000)) return res.status(429).json({ error: 'Слишком частые проверки. Подождите немного.' });
    try {
      await finishPhoneVerification(requestId, pending, res);
    } catch (error) {
      console.error('Ошибка статуса SMS-подтверждения:', error.message);
      res.status(error.status || 502).json({ error: 'Не удалось получить статус SMS-подтверждения.' });
    }
  });
  app.post('/api/auth/test-login', async (req, res) => {
    if (!testLoginEnabled) return res.status(404).json({ error: 'Тестовый вход не включён.' });
    if (!safeEqual(req.body && req.body.code, process.env.TEST_ACCOUNT_CODE)) return res.status(401).json({ error: 'Неверный код тестового аккаунта.' });
    try {
      let result = await pool.query("SELECT * FROM users WHERE uid='khram-test-account' LIMIT 1");
      let row = result.rows[0];
      if (!row) {
        result = await pool.query("INSERT INTO users (uid,username,role) VALUES ('khram-test-account','Тестовый аккаунт','test') RETURNING *");
        row = result.rows[0];
      }
      await issueSession(res, row);
    } catch (error) { console.error('Ошибка тестового входа:', error.message); res.status(500).json({ error: 'Не удалось открыть тестовый аккаунт.' }); }
  });
  app.get('/api/auth/me', async (req, res) => {
    const payload = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!payload) return res.status(401).json({ error: 'Сессия недействительна.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0]) return res.status(401).json({ error: 'Аккаунт не найден.' });
      res.set('Cache-Control', 'no-store');
      res.json({ user: publicUser(result.rows[0]) });
    } catch { res.status(500).json({ error: 'Не удалось загрузить профиль.' }); }
  });

  async function httpAuth(req, res, next) {
    if (!sessionAuthEnabled) return res.status(503).json({ error: 'Авторизация ещё не настроена.' });
    const payload = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!payload) return res.status(401).json({ error: 'Требуется подтверждённый вход.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0]) return res.status(401).json({ error: 'Аккаунт не найден.' });
      req.authUser = publicUser(result.rows[0]);
      next();
    } catch { res.status(500).json({ error: 'Не удалось проверить сессию.' }); }
  }

  app.patch('/api/auth/profile', httpAuth, async (req, res) => {
    const username = String(req.body && req.body.username || '').trim();
    const avatar = String(req.body && req.body.avatar || '');
    if (username.length < 2 || username.length > 40) return res.status(400).json({ error: 'Имя должно содержать от 2 до 40 символов.' });
    if (avatar.length > 250000 || (avatar && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar))) return res.status(400).json({ error: 'Недопустимый формат или размер аватара.' });
    try {
      const result = await pool.query('UPDATE users SET username=$1, avatar=$2, updated_at=NOW() WHERE uid=$3 RETURNING *', [username, avatar, req.authUser.uid]);
      await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid, details) VALUES ($1,$2,$3,$4::jsonb)', [req.authUser.uid, 'profile_update', req.authUser.uid, JSON.stringify({ usernameChanged: true, avatarChanged: true })]);
      res.set('Cache-Control', 'no-store');
      res.json({ user: publicUser(result.rows[0]) });
    } catch { res.status(500).json({ error: 'Не удалось сохранить профиль.' }); }
  });

  io.use(async (socket, next) => {
    if (!sessionAuthEnabled) return next(new Error('AUTH_NOT_CONFIGURED'));
    const payload = verifyToken(socket.handshake.auth && socket.handshake.auth.token);
    if (!payload) return next(new Error('AUTH_REQUIRED'));
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0]) return next(new Error('AUTH_REQUIRED'));
      socket.authUser = publicUser(result.rows[0]);
      socket.userData = socket.authUser;
      next();
    } catch { next(new Error('AUTH_UNAVAILABLE')); }
  });
  return { initialize, authEnabled, sessionAuthEnabled, testLoginEnabled, pool, httpAuth };
}
module.exports = { createAuth };
