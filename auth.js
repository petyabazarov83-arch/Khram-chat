const crypto = require('crypto');
const { promisify } = require('util');
const { Pool } = require('pg');
const scrypt = promisify(crypto.scrypt);

function normalizePhone(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
  if (digits.length === 10) digits = '7' + digits;
  return digits ? '+' + digits : '';
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

// Render Environment Groups inject their variables into process.env exactly like
// service-level variables. Match only owner-code-specific names; never scan or
// expose unrelated secret values.
function resolveOwnerSetupCodeEnv(env = process.env) {
  const acceptedSuffixes = [
    'OWNERSETUPCODE',
    'CREATORSETUPCODE',
    'OWNERCODE',
    'CREATORCODE'
  ];
  const matches = Object.keys(env)
    .filter((key) => {
      const normalized = key.toUpperCase().replace(/^[^A-Z0-9]+/, '').replace(/[^A-Z0-9]/g, '');
      return acceptedSuffixes.some((suffix) => normalized.endsWith(suffix));
    })
    .sort((a, b) => {
      if (a === 'OWNER_SETUP_CODE') return -1;
      if (b === 'OWNER_SETUP_CODE') return 1;
      return a.localeCompare(b);
    });
  const populated = matches
    .map((key) => ({ key, value: String(env[key] == null ? '' : env[key]).trim() }))
    .filter((entry) => entry.value.length > 0);
  const distinctValues = Array.from(new Set(populated.map((entry) => entry.value)));
  const conflict = distinctValues.length > 1;
  return {
    configured: matches.length > 0,
    value: conflict || !populated.length ? '' : populated[0].value,
    keys: matches,
    conflict,
    source: conflict ? 'environment-conflict' : (populated.length ? 'environment' : (matches.length ? 'environment-empty' : 'pending'))
  };
}

function createAuth({ app, io }) {
  const pool = process.env.DATABASE_URL ? new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
  }) : null;
  let jwtSecret = process.env.KHRAM_SESSION_SECRET || process.env.AUTH_JWT_SECRET || '';
  let jwtSecretSource = Buffer.byteLength(jwtSecret) >= 32 ? 'environment' : 'pending';
  const ownerSetupCodeEnv = resolveOwnerSetupCodeEnv();
  let ownerSetupCode = ownerSetupCodeEnv.value;
  let ownerSetupCodeSource = ownerSetupCodeEnv.source;
  const getOwnerSetupCode = () => ownerSetupCode;
  async function clearOwnerSetupCode() {
    if (ownerSetupCodeSource === 'database' && pool) {
      await pool.query("DELETE FROM app_runtime_secrets WHERE secret_name='owner_setup_code'");
    }
    // Remove matched values from this process after a successful claim.
    // The persistent Render variable must also be deleted in the dashboard.
    for (const key of ownerSetupCodeEnv.keys) delete process.env[key];
    ownerSetupCode = '';
    ownerSetupCodeSource = 'consumed';
  }
  const testAccountCode = process.env.TEST_ACCOUNT_CODE || '';
  let jwtReady = typeof jwtSecret === 'string' && Buffer.byteLength(jwtSecret) >= 32;
  let passwordAuthEnabled = Boolean(pool && jwtReady);
  let testLoginEnabled = Boolean(passwordAuthEnabled && testAccountCode.length >= 24);
  let sessionAuthEnabled = passwordAuthEnabled;
  const requireAuth = process.env.REQUIRE_AUTH === 'true';
  const requestWindows = new Map();

  async function initialize() {
    if (!pool) {
      if (requireAuth) throw new Error('REQUIRE_AUTH включён, но DATABASE_URL не задан.');
      return;
    }
    await pool.query('CREATE TABLE IF NOT EXISTS app_runtime_secrets (secret_name TEXT PRIMARY KEY, secret_value TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    if (!jwtReady) {
      const generatedSecret = crypto.randomBytes(48).toString('hex');
      await pool.query("INSERT INTO app_runtime_secrets (secret_name, secret_value) VALUES ('auth_jwt_secret', $1) ON CONFLICT (secret_name) DO NOTHING", [generatedSecret]);
      const secretResult = await pool.query("SELECT secret_value FROM app_runtime_secrets WHERE secret_name='auth_jwt_secret' LIMIT 1");
      jwtSecret = secretResult.rows[0] && secretResult.rows[0].secret_value || '';
      jwtSecretSource = 'database';
      jwtReady = typeof jwtSecret === 'string' && Buffer.byteLength(jwtSecret) >= 32;
      passwordAuthEnabled = Boolean(pool && jwtReady);
      testLoginEnabled = Boolean(passwordAuthEnabled && testAccountCode.length >= 24);
      sessionAuthEnabled = passwordAuthEnabled;
    }
    if (requireAuth && !jwtReady) throw new Error('Не удалось получить секрет авторизации из настроек или базы данных.');
    await pool.query(
      'CREATE TABLE IF NOT EXISTS users (' +
      'id BIGSERIAL PRIMARY KEY, uid TEXT NOT NULL UNIQUE, phone TEXT UNIQUE, ' +
      "username TEXT NOT NULL DEFAULT 'Путник', username_norm TEXT, password_hash TEXT, recovery_code_hash TEXT, " +
      "phone_search_enabled BOOLEAN NOT NULL DEFAULT false, avatar TEXT NOT NULL DEFAULT '', " +
      "role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','owner','test')), " +
      'created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS username_norm TEXT;' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_code_hash TEXT;' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_search_enabled BOOLEAN NOT NULL DEFAULT false;' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;' +
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;' +
      "CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner ON users (role) WHERE role = 'owner';" +
      'CREATE UNIQUE INDEX IF NOT EXISTS users_username_norm_unique ON users (username_norm) WHERE username_norm IS NOT NULL;' +
      'CREATE INDEX IF NOT EXISTS users_phone_search ON users (phone) WHERE phone_search_enabled = true;' +
      'CREATE TABLE IF NOT EXISTS auth_audit (' +
      'id BIGSERIAL PRIMARY KEY, actor_uid TEXT, action TEXT NOT NULL, target_uid TEXT, ' +
      "details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
      "CREATE TABLE IF NOT EXISTS user_blocks (blocker_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, blocked_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (blocker_uid,blocked_uid), CHECK (blocker_uid <> blocked_uid));" +
      "CREATE INDEX IF NOT EXISTS user_blocks_blocked ON user_blocks (blocked_uid);" +
      "CREATE TABLE IF NOT EXISTS user_reports (id BIGSERIAL PRIMARY KEY, reporter_uid TEXT NOT NULL REFERENCES users(uid), target_uid TEXT NOT NULL REFERENCES users(uid), category TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','reviewing','resolved','dismissed')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), reviewed_at TIMESTAMPTZ, reviewed_by TEXT REFERENCES users(uid), CHECK (reporter_uid <> target_uid));" +
      "ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS attachment_storage_key TEXT NOT NULL DEFAULT ''; " +
      "ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS attachment_name TEXT NOT NULL DEFAULT ''; " +
      "CREATE INDEX IF NOT EXISTS user_reports_status_created ON user_reports (status,created_at DESC);" +
      "CREATE TABLE IF NOT EXISTS chat_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_uid TEXT NOT NULL REFERENCES users(uid), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
      "CREATE TABLE IF NOT EXISTS group_members (group_id TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE, user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY (group_id,user_uid));" +
      "ALTER TABLE chat_groups ADD COLUMN IF NOT EXISTS avatar TEXT NOT NULL DEFAULT '';" +
      "ALTER TABLE chat_groups ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{\"photo\":\"admins\",\"info\":\"admins\",\"addMembers\":\"admins\"}'::jsonb;" +
      "CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_uid,group_id);" +
      "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, sender_uid TEXT NOT NULL REFERENCES users(uid), target_uid TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), edited_at TIMESTAMPTZ);" +
      "CREATE INDEX IF NOT EXISTS messages_chat_created ON messages (chat_id,created_at);" +
      "CREATE TABLE IF NOT EXISTS hidden_chats (user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, chat_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_uid,chat_id));CREATE TABLE IF NOT EXISTS user_contacts (user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, contact_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_uid,contact_uid), CHECK (user_uid <> contact_uid));CREATE INDEX IF NOT EXISTS user_contacts_contact ON user_contacts (contact_uid);"
      + "CREATE TABLE IF NOT EXISTS user_rooms (user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, room_data JSONB NOT NULL DEFAULT '{}'::jsonb, visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE TABLE IF NOT EXISTS user_chat_preferences (user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, chat_id TEXT NOT NULL, preferences JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_uid,chat_id));"
      + "CREATE TABLE IF NOT EXISTS shared_chat_preferences (chat_id TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, preferences JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (chat_id,is_group));"
      + "CREATE TABLE IF NOT EXISTS user_preferences (user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, preferences JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE TABLE IF NOT EXISTS time_capsules (id TEXT PRIMARY KEY, sender_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, target_uid TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, content TEXT NOT NULL, open_at TIMESTAMPTZ NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','canceled')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE TABLE IF NOT EXISTS chat_board_items (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, creator_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, creator_name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '📌', title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', done BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE INDEX IF NOT EXISTS chat_board_scope ON chat_board_items (chat_id,is_group,created_at);"
      + "CREATE TABLE IF NOT EXISTS chat_chronicle (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, creator_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, creator_name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '📖', kind TEXT NOT NULL DEFAULT 'memory' CHECK (kind IN ('memory','event','milestone')), title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', event_date DATE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE INDEX IF NOT EXISTS chat_chronicle_scope ON chat_chronicle (chat_id,is_group,event_date,created_at);"
      + "CREATE TABLE IF NOT EXISTS chat_games (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, is_group BOOLEAN NOT NULL DEFAULT false, host_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, question TEXT NOT NULL, options JSONB NOT NULL, answer_index INTEGER NOT NULL CHECK (answer_index BETWEEN 0 AND 3), scores JSONB NOT NULL DEFAULT '{}'::jsonb, answers JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','finished')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      + "CREATE INDEX IF NOT EXISTS chat_games_scope ON chat_games (chat_id,is_group,created_at DESC);"
      + "CREATE UNIQUE INDEX IF NOT EXISTS chat_games_one_active ON chat_games (chat_id,is_group) WHERE status='active';"
      + "CREATE INDEX IF NOT EXISTS time_capsules_due ON time_capsules (open_at) WHERE status='pending';"
    );
    await pool.query("CREATE TABLE IF NOT EXISTS user_stickers (id TEXT PRIMARY KEY, owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, name TEXT NOT NULL, mime_type TEXT NOT NULL, image_data BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); CREATE INDEX IF NOT EXISTS user_stickers_owner_created ON user_stickers (owner_uid,created_at DESC)");
    await pool.query("CREATE TABLE IF NOT EXISTS owner_helpers (user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, assigned_by TEXT NOT NULL REFERENCES users(uid), active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), revoked_at TIMESTAMPTZ); CREATE INDEX IF NOT EXISTS owner_helpers_active ON owner_helpers (active,user_uid);");
    await pool.query("CREATE TABLE IF NOT EXISTS user_account_bans (user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, reason TEXT NOT NULL DEFAULT '', expires_at TIMESTAMPTZ, created_by TEXT NOT NULL REFERENCES users(uid), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); CREATE INDEX IF NOT EXISTS user_account_bans_expires ON user_account_bans (expires_at);");
    if (!ownerSetupCode && !ownerSetupCodeEnv.configured) {
      const existingOwner = await pool.query("SELECT 1 FROM users WHERE role='owner' LIMIT 1").catch(() => ({ rowCount: 0 }));
      if (existingOwner.rowCount) {
        await pool.query("DELETE FROM app_runtime_secrets WHERE secret_name='owner_setup_code'");
        ownerSetupCodeSource = 'already-claimed';
      } else {
        const generatedOwnerCode = crypto.randomBytes(32).toString('base64url');
        await pool.query("INSERT INTO app_runtime_secrets (secret_name, secret_value) VALUES ('owner_setup_code', $1) ON CONFLICT (secret_name) DO NOTHING", [generatedOwnerCode]);
        const ownerCodeResult = await pool.query("SELECT secret_value FROM app_runtime_secrets WHERE secret_name='owner_setup_code' LIMIT 1");
        ownerSetupCode = String(ownerCodeResult.rows[0] && ownerCodeResult.rows[0].secret_value || '').trim();
        ownerSetupCodeSource = ownerSetupCode ? 'database' : 'pending';

      }
    }
  }
  function signToken(user) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: user.uid, iat: now, exp: now + 2592000 })).toString('base64url');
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
    return {
      uid: row.uid, username: row.username, avatar: row.avatar || '',
      phone: row.phone || '', phoneSearchEnabled: Boolean(row.phone_search_enabled),
      role: row.role,
      isActive: row.is_active !== false
    };
  }
  async function issueSession(res, row, extra = {}) {
    await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid) VALUES ($1,$2,$3)', [row.uid, 'login', row.uid]);
    res.set('Cache-Control', 'no-store');
    res.json({ token: signToken(row), user: publicUser(row), ...extra });
  }
  async function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const derived = await scrypt(password, salt, 64);
    return 'scrypt$' + salt.toString('hex') + '$' + derived.toString('hex');
  }
  async function verifyPassword(password, stored) {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt' || !/^[a-f0-9]{32}$/i.test(parts[1]) || !/^[a-f0-9]{128}$/i.test(parts[2])) return false;
    const expected = Buffer.from(parts[2], 'hex');
    const actual = await scrypt(password, Buffer.from(parts[1], 'hex'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  }
  function normalizeUsername(value) {
    return String(value || '').trim().normalize('NFKC').toLowerCase();
  }
  function validatePassword(value) {
    return typeof value === 'string' && value.length >= 10 && value.length <= 128;
  }
  function allowRequest(key, max, windowMs) {
    const now = Date.now();
    if (requestWindows.size > 5000) {
      for (const [storedKey, stored] of requestWindows) {
        if (now - stored.startedAt > windowMs * 2) requestWindows.delete(storedKey);
      }
    }
    const item = requestWindows.get(key);
    if (!item || now - item.startedAt >= windowMs) {
      requestWindows.set(key, { startedAt: now, count: 1 });
      return true;
    }
    item.count += 1;
    return item.count <= max;
  }
  function newRecoveryCode() {
    return crypto.randomBytes(16).toString('hex');
  }
  function hashRecoveryCode(code) {
    return crypto.createHash('sha256').update(String(code)).digest('hex');
  }

  app.get('/api/auth/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      enabled: passwordAuthEnabled,
      passwordEnabled: passwordAuthEnabled,
      testLoginEnabled
    });
  });

  app.post('/api/auth/register', async (req, res) => {
    if (!passwordAuthEnabled) return res.status(503).json({ error: 'Регистрация пока не настроена на сервере.' });
    const username = String(req.body && req.body.username || '').trim();
    const usernameNorm = normalizeUsername(username);
    const password = req.body && req.body.password;
    const phone = normalizePhone(req.body && req.body.phone);
    const phoneSearchEnabled = Boolean(req.body && req.body.phoneSearchEnabled);
    const suppliedOwnerCode = String(req.body && req.body.ownerSetupCode || '');
    if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username)) return res.status(400).json({ error: 'Логин: от 3 до 24 букв, цифр или символов _ . -.' });
    if (usernameNorm === 'khram-test-account') return res.status(400).json({ error: 'Этот логин зарезервирован для тестового аккаунта.' });
    if (!validatePassword(password)) return res.status(400).json({ error: 'Пароль должен содержать от 10 до 128 символов.' });
    if (phone && !/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({ error: 'Введите номер в международном формате, например +79990000000.' });
    if (phoneSearchEnabled && !phone) return res.status(400).json({ error: 'Для поиска по номеру сначала укажите номер телефона.' });
    if (!allowRequest('register:' + req.ip, 8, 3600000)) return res.status(429).json({ error: 'Слишком много попыток регистрации. Попробуйте позже.' });
    try {
      let role = 'user';
      const ownerSetupCode = getOwnerSetupCode();
      if (Buffer.byteLength(ownerSetupCode) >= 32 && safeEqual(suppliedOwnerCode.trim(), ownerSetupCode)) {
        const owner = await pool.query("SELECT uid FROM users WHERE role='owner' LIMIT 1");
        if (owner.rowCount) return res.status(409).json({ error: 'Аккаунт владельца уже создан. Код создателя больше не действует.' });
        role = 'owner';
      } else if (suppliedOwnerCode) {
        return res.status(403).json({ error: 'Неверный код создателя.' });
      }
      const passwordHash = await hashPassword(password);
      const recoveryCode = newRecoveryCode();
      const result = await pool.query(
        'INSERT INTO users (uid,username,username_norm,password_hash,recovery_code_hash,phone,phone_search_enabled,role) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        ['user-' + crypto.randomUUID(), username, usernameNorm, passwordHash, hashRecoveryCode(recoveryCode), phone || null, Boolean(phone && phoneSearchEnabled), role]
      );
      await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid) VALUES ($1,$2,$3)', [result.rows[0].uid, 'register', result.rows[0].uid]);
      if (role === 'owner') await clearOwnerSetupCode();
      res.set('Cache-Control', 'no-store');
      return res.json({ token: signToken(result.rows[0]), user: publicUser(result.rows[0]), recoveryCode });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Этот логин или номер уже используется.' });
      console.error('Ошибка регистрации:', error.message);
      return res.status(500).json({ error: 'Не удалось создать аккаунт. Попробуйте позже.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    if (!passwordAuthEnabled) return res.status(503).json({ error: 'Вход пока не настроен на сервере.' });
    const usernameNorm = normalizeUsername(req.body && req.body.username);
    const password = String(req.body && req.body.password || '');
    if (!usernameNorm || !password || password.length > 128) return res.status(400).json({ error: 'Введите логин и пароль. Пароль не должен превышать 128 символов.' });
    if (!allowRequest('login:' + req.ip, 20, 600000)) return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE username_norm=$1 LIMIT 1', [usernameNorm]);
      const row = result.rows[0];
      if (!row || row.is_active === false || !row.password_hash || !(await verifyPassword(password, row.password_hash))) {
        return res.status(401).json({ error: 'Неверный логин или пароль.' });
      }
      return issueSession(res, row);
    } catch (error) {
      console.error('Ошибка входа:', error.message);
      return res.status(500).json({ error: 'Не удалось выполнить вход.' });
    }
  });

  app.post('/api/auth/recover', async (req, res) => {
    if (!passwordAuthEnabled) return res.status(503).json({ error: 'Восстановление пока недоступно.' });
    const usernameNorm = normalizeUsername(req.body && req.body.username);
    const recoveryCode = String(req.body && req.body.recoveryCode || '').trim();
    const newPassword = req.body && req.body.newPassword;
    if (!validatePassword(newPassword)) return res.status(400).json({ error: 'Новый пароль должен содержать от 10 до 128 символов.' });
    if (!usernameNorm || !recoveryCode || !allowRequest('recover:' + req.ip, 8, 3600000)) return res.status(429).json({ error: 'Слишком много попыток восстановления. Попробуйте позже.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE username_norm=$1 LIMIT 1', [usernameNorm]);
      const row = result.rows[0];
      if (!row || row.is_active === false || !row.recovery_code_hash || !safeEqual(hashRecoveryCode(recoveryCode), row.recovery_code_hash)) {
        return res.status(401).json({ error: 'Неверный логин или резервный код.' });
      }
      const nextRecoveryCode = newRecoveryCode();
      const passwordHash = await hashPassword(newPassword);
      const updated = await pool.query(
        'UPDATE users SET password_hash=$1,recovery_code_hash=$2,updated_at=NOW() WHERE uid=$3 RETURNING *',
        [passwordHash, hashRecoveryCode(nextRecoveryCode), row.uid]
      );
      await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid) VALUES ($1,$2,$3)', [row.uid, 'password_recovery', row.uid]);
      return issueSession(res, updated.rows[0], { recoveryCode: nextRecoveryCode });
    } catch (error) {
      console.error('Ошибка восстановления пароля:', error.message);
      return res.status(500).json({ error: 'Не удалось восстановить пароль.' });
    }
  });

  app.post('/api/auth/test-login', async (req, res) => {
    if (!testLoginEnabled) return res.status(404).json({ error: 'Тестовый вход не включён.' });
    if (!allowRequest('test-login:' + req.ip, 10, 600000)) return res.status(429).json({ error: 'Слишком много попыток тестового входа. Попробуйте позже.' });
    if (!safeEqual(req.body && req.body.code, testAccountCode)) return res.status(401).json({ error: 'Неверный код тестового аккаунта.' });
    try {
      let result = await pool.query("SELECT * FROM users WHERE uid='khram-test-account' LIMIT 1");
      let row = result.rows[0];
      if (!row) {
        result = await pool.query("INSERT INTO users (uid,username,username_norm,role) VALUES ('khram-test-account','Тестовый аккаунт','khram-test-account','test') RETURNING *");
        row = result.rows[0];
      }
      if (row.is_active === false) return res.status(403).json({ error: 'Тестовый аккаунт отключён.' });
      await issueSession(res, row);
    } catch (error) {
      console.error('Ошибка тестового входа:', error.message);
      res.status(500).json({ error: 'Не удалось открыть тестовый аккаунт.' });
    }
  });

  app.get('/api/auth/me', async (req, res) => {
    const payload = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!payload) return res.status(401).json({ error: 'Сессия недействительна.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0] || result.rows[0].is_active === false) return res.status(401).json({ error: 'Аккаунт не найден или отключён администрацией.' });
      res.set('Cache-Control', 'no-store');
      res.json({ user: publicUser(result.rows[0]) });
    } catch { res.status(500).json({ error: 'Не удалось загрузить профиль.' }); }
  });

  async function getActiveBan(uid) {
    const result = await pool.query(
      'SELECT reason,expires_at FROM user_account_bans WHERE user_uid=$1 AND (expires_at IS NULL OR expires_at>NOW())',
      [uid]
    );
    return result.rows[0] || null;
  }
  async function httpAuth(req, res, next) {
    if (!sessionAuthEnabled) return res.status(503).json({ error: 'Авторизация ещё не настроена.' });
    const payload = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!payload) return res.status(401).json({ error: 'Требуется вход.' });
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0] || result.rows[0].is_active === false) return res.status(403).json({ error: 'Аккаунт отключён администрацией.' });
      const ban = await getActiveBan(payload.sub);
      if (ban) return res.status(403).json({ error: 'Аккаунт временно заблокирован создателем ХРАМА.', ban: { reason: ban.reason, expiresAt: ban.expires_at } });
      req.authUser = publicUser(result.rows[0]);
      next();
    } catch { res.status(500).json({ error: 'Не удалось проверить сессию.' }); }
  }

  app.patch('/api/auth/profile', httpAuth, async (req, res) => {
    const username = String(req.body && req.body.username || '').trim();
    const avatar = String(req.body && req.body.avatar || '');
    const phone = normalizePhone(req.body && req.body.phone);
    const phoneSearchEnabled = Boolean(req.body && req.body.phoneSearchEnabled);
    if (username.length < 2 || username.length > 40) return res.status(400).json({ error: 'Имя профиля должно содержать от 2 до 40 символов.' });
    if (phone && !/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({ error: 'Введите номер в международном формате.' });
    if (phoneSearchEnabled && !phone) return res.status(400).json({ error: 'Укажите номер телефона, чтобы включить поиск.' });
    if (avatar.length > 250000 || (avatar && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar))) return res.status(400).json({ error: 'Недопустимый формат или размер аватара.' });
    try {
      const result = await pool.query(
        'UPDATE users SET username=$1,avatar=$2,phone=$3,phone_search_enabled=$4,updated_at=NOW() WHERE uid=$5 RETURNING *',
        [username, avatar, phone || null, Boolean(phone && phoneSearchEnabled), req.authUser.uid]
      );
      await pool.query('INSERT INTO auth_audit (actor_uid, action, target_uid, details) VALUES ($1,$2,$3,$4::jsonb)', [req.authUser.uid, 'profile_update', req.authUser.uid, JSON.stringify({ usernameChanged: true, avatarChanged: true, phoneChanged: true, phoneSearchEnabled })]);
      res.set('Cache-Control', 'no-store');
      res.json({ user: publicUser(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Этот логин или номер телефона уже используется.' });
      res.status(500).json({ error: 'Не удалось сохранить профиль.' });
    }
  });

  async function findUserByUid(actor, uid, sourceIp = '') {
    if (!actor) return null;
    const targetUid = String(uid || '').trim();
    if (!/^user-[0-9a-f-]{36}$/i.test(targetUid)) return null;
    if (!allowRequest('uid-search:' + actor.uid, 20, 60000) || !allowRequest('uid-search-ip:' + String(sourceIp), 60, 60000)) {
      throw new Error('Слишком много поисковых запросов. Подождите минуту.');
    }
    if (targetUid === actor.uid) return null;
    const result = await pool.query(
      'SELECT uid,username,avatar FROM users WHERE uid=$1 AND uid<>$2 AND is_active=true LIMIT 1',
      [targetUid, actor.uid]
    );
    const row = result.rows[0];
    return row ? { uid: row.uid, name: row.username, avatar: row.avatar || '' } : null;
  }

  async function findContactsByPhones(actor, phones, sourceIp = '') {
    if (!actor || !Array.isArray(phones)) return [];
    if (!allowRequest('phone-search:' + actor.uid, 10, 60000) || !allowRequest('phone-search-ip:' + String(sourceIp), 30, 60000)) {
      throw new Error('Слишком много поисковых запросов. Подождите минуту.');
    }
    const normalized = Array.from(new Set(phones.slice(0, 500).map(normalizePhone).filter(phone => /^\+[1-9]\d{7,14}$/.test(phone)))).slice(0, 200);
    if (!normalized.length) return [];
    const result = await pool.query(
      'SELECT uid,username,avatar FROM users WHERE phone = ANY($1::text[]) AND phone_search_enabled = true AND is_active=true AND uid <> $2 LIMIT 200',
      [normalized, actor.uid]
    );
    return result.rows.map(row => ({ uid: row.uid, name: row.username, avatar: row.avatar || '' }));
  }

  io.use(async (socket, next) => {
    if (!sessionAuthEnabled) return next(new Error('AUTH_NOT_CONFIGURED'));
    const payload = verifyToken(socket.handshake.auth && socket.handshake.auth.token);
    if (!payload) return next(new Error('AUTH_REQUIRED'));
    try {
      const result = await pool.query('SELECT * FROM users WHERE uid=$1', [payload.sub]);
      if (!result.rows[0] || result.rows[0].is_active === false) return next(new Error('ACCOUNT_DISABLED'));
      const ban = await getActiveBan(payload.sub);
      if (ban) return next(new Error('ACCOUNT_BANNED'));
      socket.authUser = publicUser(result.rows[0]);
      socket.userData = socket.authUser;
      next();
    } catch { next(new Error('AUTH_UNAVAILABLE')); }
  });
  return {
    initialize,
    get authEnabled() { return passwordAuthEnabled; },
    get passwordAuthEnabled() { return passwordAuthEnabled; },
    get sessionAuthEnabled() { return sessionAuthEnabled; },
    get testLoginEnabled() { return testLoginEnabled; },
    pool, httpAuth, findContactsByPhones, findUserByUid, getOwnerSetupCode, clearOwnerSetupCode
  };
}
module.exports = { createAuth, normalizePhone, resolveOwnerSetupCodeEnv };
