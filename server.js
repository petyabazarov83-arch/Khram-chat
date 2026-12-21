const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const crypto = require('crypto');
const webPush = require('web-push');
const { createAuth } = require('./auth');
const { createLocalStorage } = require('./storage');
const { normalizeRoom } = require('./roomData');
const { normalizeChatAtmosphere } = require('./chatAtmosphere');
const { normalizeVoicePreferences } = require('./voicePreferences');
const { normalizeCapsule } = require('./timeCapsule');
const { normalizeBoardItem } = require('./boardItem');
const { normalizeChronicleEntry } = require('./chronicleEntry');
const { QUESTIONS: MINI_QUIZ_QUESTIONS, normalizeAnswer } = require('./miniGame');
const { registerLiveKitCalls } = require('./livekitCalls');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// Настройка папки для загрузки медиафайлов и кружочков
const uploadDir = path.join(__dirname, 'data', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const fileStorage = createLocalStorage({ secret: process.env.AUTH_JWT_SECRET || crypto.randomBytes(32).toString('hex') });

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12) || '.bin';
    cb(null, crypto.randomUUID() + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 200 * 1024 * 1024 } // 200 МБ: достаточно для текущих сборок приложения
});

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '64kb', extended: true }));
app.get('/uploads/:filename', (req, res) => {
  const filename = String(req.params.filename || '');
  const token = String(req.query.token || '');
  if (!fileStorage.verify(filename, token)) {
    return res.status(403).json({ error: 'Ссылка на файл недействительна или истекла.' });
  }
  const safeFilename = path.basename(filename);
  if (safeFilename !== filename) return res.sendStatus(404);
  res.sendFile(path.join(uploadDir, safeFilename), (error) => {
    if (error && !res.headersSent) res.sendStatus(error.statusCode === 404 ? 404 : 500);
  });
});

app.get('/vendor/lame.min.js', (req, res) => {
  res.sendFile(require.resolve('lamejs'));
});

app.use(express.static(path.join(__dirname, 'public')));

// ICE-конфигурация для WebRTC. TURN подключается через переменные окружения сервера.
app.get('/api/ice-config', (req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ];
  const turnUrls = String(process.env.TURN_URLS || process.env.TURN_URL || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  const turnUsername = process.env.TURN_USERNAME;
  const turnCredential = process.env.TURN_CREDENTIAL;
  if (turnUrls.length && turnUsername && turnCredential) {
    iceServers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnCredential
    });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ iceServers, turnConfigured: turnUrls.length > 0 && !!turnUsername && !!turnCredential });
});

// Маршрут для загрузки тяжелых файлов, фото и кружочков
app.post('/upload', (req, res) => auth.httpAuth(req, res, () => {
  upload.single('file')(req, res, async (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        error: error.code === 'LIMIT_FILE_SIZE'
          ? 'Файл слишком большой. Максимальный размер — 200 МБ.'
          : 'Не удалось принять файл.'
      });
    }
    if (!req.file) return res.status(400).json({ error: 'Файл не был выбран или не загрузился.' });

    const storageKey = 'uploads/' + req.file.filename;
    const fileUrl = fileStorage.signedUrl(storageKey);
    res.json({
      url: fileUrl,
      storageKey,
      fileName: req.file.originalname,
      fileType: req.file.mimetype || 'application/octet-stream',
      fileSize: req.file.size
    });
  });
}));

const io = new Server(server, {
  maxHttpBufferSize: 2e6, // 2 MB; media files use the authenticated upload route
  pingTimeout: 120000,
  pingInterval: 25000,
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const users = new Map();
const { createChatStore } = require('./chatStore');
const auth = createAuth({ app, io });
const STICKER_MAX_SIZE = 39 * 1024 * 1024; // 39 МБ на один личный стикер
const stickerUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: STICKER_MAX_SIZE } });
app.get('/api/stickers', auth.httpAuth, async (req, res) => {
  try {
    const result = await auth.pool.query('SELECT id,name,mime_type,created_at FROM user_stickers WHERE owner_uid=$1 ORDER BY created_at DESC LIMIT 100', [req.authUser.uid]);
    res.set('Cache-Control', 'no-store');
    res.json({ stickers: result.rows.map(row => ({ id: row.id, name: row.name, mimeType: row.mime_type, imageUrl: '/api/stickers/' + row.id + '/image' })) });
  } catch (error) { res.status(500).json({ error: 'Не удалось загрузить личные стикеры.' }); }
});
app.post('/api/stickers', auth.httpAuth, (req, res) => {
  stickerUpload.single('image')(req, res, async error => {
    if (error) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'Изображение должно быть не больше 39 МБ.' });
    try {
      if (!req.file || !req.file.buffer) return res.status(400).json({ error: 'Выбери изображение.' });
      const name = String(req.body.name || 'Мой стикер').trim().slice(0, 40) || 'Мой стикер';
      const mime = req.file.mimetype;
      const data = req.file.buffer;
      const valid = (mime === 'image/png' && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
        (mime === 'image/jpeg' && data[0] === 255 && data[1] === 216 && data[data.length-2] === 255 && data[data.length-1] === 217) ||
        (mime === 'image/gif' && data.subarray(0,3).toString('ascii') === 'GIF') ||
        (mime === 'image/webp' && data.subarray(0,4).toString('ascii') === 'RIFF' && data.subarray(8,12).toString('ascii') === 'WEBP');
      if (!valid) return res.status(415).json({ error: 'Поддерживаются PNG, JPG, GIF и WebP.' });
      const count = await auth.pool.query('SELECT COUNT(*)::int AS count FROM user_stickers WHERE owner_uid=$1', [req.authUser.uid]);
      if (count.rows[0].count >= 100) return res.status(409).json({ error: 'В личной коллекции максимум 100 стикеров.' });
      const id = crypto.randomUUID();
      await auth.pool.query('INSERT INTO user_stickers (id,owner_uid,name,mime_type,image_data) VALUES ($1,$2,$3,$4,$5)', [id,req.authUser.uid,name,mime,data]);
      res.status(201).json({ sticker: { id, name, mimeType: mime, imageUrl: '/api/stickers/' + id + '/image' } });
    } catch (err) { res.status(500).json({ error: 'Не удалось сохранить стикер.' }); }
  });
});
app.delete('/api/stickers/:id', auth.httpAuth, async (req, res) => {
  try {
    const result = await auth.pool.query('DELETE FROM user_stickers WHERE id=$1 AND owner_uid=$2', [String(req.params.id),req.authUser.uid]);
    if (!result.rowCount) return res.status(404).json({ error: 'Стикер не найден.' });
    res.json({ ok: true });
  } catch (error) { res.status(500).json({ error: 'Не удалось удалить стикер.' }); }
});
app.get('/api/stickers/:id/image', async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.sendStatus(404);
    const result = await auth.pool.query('SELECT mime_type,image_data FROM user_stickers WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return res.sendStatus(404);
    res.set('Content-Type', result.rows[0].mime_type);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'public, max-age=86400, immutable');
    res.send(result.rows[0].image_data);
  } catch (error) { res.sendStatus(500); }
});

app.get('/api/gif/config', auth.httpAuth, (req, res) => {
  const apiKey = String(process.env.GIPHY_API_KEY || '').trim();
  res.set('Cache-Control', 'no-store');
  if (!apiKey) return res.status(503).json({ enabled: false, error: 'Каталог GIPHY пока не настроен.' });
  // GIPHY requires catalog API requests to be made directly from the client.
  res.json({ enabled: true, apiKey });
});

let pushVapidKeys = null;

async function initializePushNotifications() {
  if (!auth.pool) return false;
  await auth.pool.query(
    'CREATE TABLE IF NOT EXISTS push_vapid_keys (id INTEGER PRIMARY KEY CHECK (id=1), public_key TEXT NOT NULL, private_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())'
  );
  await auth.pool.query(
    'CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE, subscription JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())'
  );
  await auth.pool.query('CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_uid)');
  let result = await auth.pool.query('SELECT public_key,private_key FROM push_vapid_keys WHERE id=1');
  if (!result.rowCount) {
    const generated = webPush.generateVAPIDKeys();
    await auth.pool.query(
      'INSERT INTO push_vapid_keys (id,public_key,private_key) VALUES (1,$1,$2) ON CONFLICT (id) DO NOTHING',
      [generated.publicKey, generated.privateKey]
    );
    result = await auth.pool.query('SELECT public_key,private_key FROM push_vapid_keys WHERE id=1');
  }
  pushVapidKeys = result.rows[0] || null;
  if (!pushVapidKeys) throw new Error('Не удалось подготовить ключи push-уведомлений.');
  webPush.setVapidDetails('https://khram-mess.onrender.com', pushVapidKeys.public_key, pushVapidKeys.private_key);
  return true;
}

app.get('/api/push/public-key', auth.httpAuth, (req, res) => {
  if (!pushVapidKeys) return res.status(503).json({ error: 'Push-уведомления пока недоступны.' });
  res.set('Cache-Control', 'no-store');
  res.json({ publicKey: pushVapidKeys.public_key });
});

app.post('/api/push/subscribe', auth.httpAuth, async (req, res) => {
  const subscription = req.body && req.body.subscription;
  const endpoint = String(subscription && subscription.endpoint || '');
  const keys = subscription && subscription.keys;
  if (!pushVapidKeys) return res.status(503).json({ error: 'Push-уведомления пока недоступны.' });
  if (!endpoint.startsWith('https://') || endpoint.length > 4096 ||
      !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' ||
      keys.p256dh.length > 256 || keys.auth.length > 256) {
    return res.status(400).json({ error: 'Некорректная подписка на уведомления.' });
  }
  try {
    await auth.pool.query(
      'INSERT INTO push_subscriptions (endpoint,user_uid,subscription,updated_at) VALUES ($1,$2,$3::jsonb,NOW()) ' +
      'ON CONFLICT (endpoint) DO UPDATE SET user_uid=EXCLUDED.user_uid,subscription=EXCLUDED.subscription,updated_at=NOW()',
      [endpoint, req.authUser.uid, JSON.stringify(subscription)]
    );
    res.status(201).json({ enabled: true });
  } catch (error) {
    console.error('Не удалось сохранить push-подписку:', error.message);
    res.status(500).json({ error: 'Не удалось сохранить настройки уведомлений.' });
  }
});

app.delete('/api/push/subscribe', auth.httpAuth, async (req, res) => {
  const endpoint = String(req.body && req.body.endpoint || '');
  if (!endpoint || endpoint.length > 4096) return res.status(400).json({ error: 'Некорректная подписка.' });
  try {
    await auth.pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_uid=$2', [endpoint, req.authUser.uid]);
    res.json({ enabled: false });
  } catch (error) {
    console.error('Не удалось удалить push-подписку:', error.message);
    res.status(500).json({ error: 'Не удалось отключить уведомления.' });
  }
});

// Единственный заранее разрешённый аккаунт для первоначального назначения создателя.
// UID не является паролем; назначение всё равно требует входа в этот аккаунт.
const OWNER_BOOTSTRAP_UID = 'user-5ecb2670-8481-4b1c-97e1-2383e12f5235';

const ownerClaimAttempts = new Map();
function requireOwner(req, res, next) {
  if (!req.authUser || req.authUser.role !== 'owner') return res.status(403).json({ error: 'Только создатель Храма может выполнять это действие.' });
  next();
}

async function requireReportStaff(req, res, next) {
  if (req.authUser && req.authUser.role === 'owner') { req.reportStaffRole = 'owner'; return next(); }
  try {
    const result = await auth.pool.query('SELECT 1 FROM owner_helpers WHERE user_uid=$1 AND active=true', [req.authUser.uid]);
    if (!result.rowCount) return res.status(403).json({ error: 'Доступ только для создателя и назначенных помощников.' });
    req.reportStaffRole = 'helper';
    next();
  } catch (error) {
    console.error('Не удалось проверить права помощника:', error.message);
    res.status(500).json({ error: 'Не удалось проверить права доступа.' });
  }
}

app.get('/api/owner/bootstrap-status', auth.httpAuth, async (req, res) => {
  try {
    const owner = await auth.pool.query("SELECT 1 FROM users WHERE role='owner' LIMIT 1");
    const allowedUid = String(process.env.OWNER_ACCOUNT_UID || OWNER_BOOTSTRAP_UID || '').trim();
    const ownerExists = owner.rowCount > 0;
    const uidConfigured = Boolean(allowedUid);
    const uidMatches = uidConfigured && allowedUid === req.authUser.uid;
    res.set('Cache-Control', 'no-store');
    res.json({
      isOwner: req.authUser.role === 'owner',
      canClaim: !ownerExists && uidMatches,
      diagnostics: {
        ownerExists,
        uidConfigured,
        uidMatches
      }
    });
  } catch (error) {
    res.status(500).json({ error: 'Не удалось проверить доступ к настройке создателя.' });
  }
});

app.post('/api/auth/logout', auth.httpAuth, async (req, res) => {
  try {
    await auth.pool.query(
      'INSERT INTO auth_audit (actor_uid,action,target_uid) VALUES ($1,$2,$3)',
      [req.authUser.uid, 'logout', req.authUser.uid]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ loggedOut: true });
  } catch (error) {
    res.status(500).json({ error: 'Не удалось записать выход из аккаунта.' });
  }
});

app.post('/api/owner/claim', auth.httpAuth, async (req, res) => {
  const attemptKey = String(req.authUser.uid) + ':' + String(req.ip || 'unknown');
  const now = Date.now();
  const previousAttempt = ownerClaimAttempts.get(attemptKey);
  if (previousAttempt && now - previousAttempt.startedAt < 3600000 && previousAttempt.count >= 5) {
    return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через час.' });
  }
  if (!previousAttempt || now - previousAttempt.startedAt >= 3600000) ownerClaimAttempts.set(attemptKey, { startedAt: now, count: 1 });
  else previousAttempt.count += 1;
  const configuredCode = auth.getOwnerSetupCode();
  const suppliedCode = String(req.body && req.body.code || '').trim();
  const allowedUid = String(process.env.OWNER_ACCOUNT_UID || OWNER_BOOTSTRAP_UID || '').trim();
  const authorizedByUid = Boolean(allowedUid) && allowedUid === req.authUser.uid;
  const left = Buffer.from(configuredCode);
  const right = Buffer.from(suppliedCode);
  const authorizedByCode = Buffer.byteLength(configuredCode) >= 32 &&
    right.length === left.length && crypto.timingSafeEqual(left, right);
  if (!authorizedByUid && !authorizedByCode) {
    return res.status(403).json({ error: 'Этот аккаунт не назначен для первоначальной настройки создателя.' });
  }
  try {
    const current = await auth.pool.query("SELECT role FROM users WHERE uid=$1 AND is_active=true", [req.authUser.uid]);
    if (!current.rowCount) return res.status(404).json({ error: 'Аккаунт не найден.' });
    if (current.rows[0].role === 'owner') return res.json({ isOwner: true });
    const claimed = await auth.pool.query(
      "UPDATE users SET role='owner',updated_at=NOW() WHERE uid=$1 AND is_active=true AND NOT EXISTS (SELECT 1 FROM users WHERE role='owner') RETURNING uid",
      [req.authUser.uid]
    );
    if (!claimed.rowCount) return res.status(409).json({ error: 'Создатель уже назначен. Второго аккаунта создателя быть не может.' });
    await auth.pool.query("INSERT INTO auth_audit (actor_uid,action,target_uid) VALUES ($1,'owner_claim',$1)", [req.authUser.uid]);
    await auth.clearOwnerSetupCode();
    if (authorizedByUid) delete process.env.OWNER_ACCOUNT_UID;
    req.authUser.role = 'owner';
    res.json({ isOwner: true });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Создатель уже назначен.' });
    console.error('Ошибка назначения создателя:', error.message);
    res.status(500).json({ error: 'Не удалось назначить создателя.' });
  }
});

app.get('/api/moderation/blocks', auth.httpAuth, async (req, res) => {
  try {
    const result = await auth.pool.query('SELECT blocked_uid FROM user_blocks WHERE blocker_uid=$1 ORDER BY created_at DESC', [req.authUser.uid]);
    res.json({ blockedUids: result.rows.map(row => row.blocked_uid) });
  } catch (error) {
    console.error('Не удалось загрузить блокировки:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить список блокировок.' });
  }
});

app.get('/api/moderation/status/:uid', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.uid || '');
  if (!targetUid || targetUid === req.authUser.uid) return res.status(400).json({ error: 'Некорректный пользователь.' });
  try {
    const result = await auth.pool.query(
      'SELECT EXISTS(SELECT 1 FROM user_blocks WHERE blocker_uid=$1 AND blocked_uid=$2) AS blocked_by_me, EXISTS(SELECT 1 FROM user_blocks WHERE blocker_uid=$2 AND blocked_uid=$1) AS blocked_me',
      [req.authUser.uid,targetUid]
    );
    res.json({ blockedByMe: result.rows[0].blocked_by_me, blockedMe: result.rows[0].blocked_me });
  } catch (error) {
    console.error('Не удалось проверить блокировку:', error.message);
    res.status(500).json({ error: 'Не удалось проверить блокировку.' });
  }
});

app.post('/api/moderation/block', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.body && req.body.targetUid || '').trim();
  if (!targetUid || targetUid === req.authUser.uid || targetUid === 'bot-assistant' || targetUid.length > 180) return res.status(400).json({ error: 'Нельзя заблокировать этого пользователя.' });
  try {
    const target = await auth.pool.query("SELECT uid FROM users WHERE uid=$1 AND is_active=true AND role<>'owner'", [targetUid]);
    if (!target.rowCount) return res.status(404).json({ error: 'Пользователь не найден.' });
    await auth.pool.query('INSERT INTO user_blocks (blocker_uid,blocked_uid) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.authUser.uid,targetUid]);
    io.to(targetUid).emit('user-blocked', { otherUid: req.authUser.uid });
    io.to(req.authUser.uid).emit('user-blocked', { otherUid: targetUid });
    res.json({ blocked: true, targetUid });
  } catch (error) {
    console.error('Не удалось заблокировать пользователя:', error.message);
    res.status(500).json({ error: 'Не удалось заблокировать пользователя.' });
  }
});

app.delete('/api/moderation/block/:uid', auth.httpAuth, async (req, res) => {
  try {
    const targetUid = String(req.params.uid || '');
    await auth.pool.query('DELETE FROM user_blocks WHERE blocker_uid=$1 AND blocked_uid=$2', [req.authUser.uid,targetUid]);
    io.to(targetUid).emit('user-unblocked', { otherUid: req.authUser.uid });
    io.to(req.authUser.uid).emit('user-unblocked', { otherUid: targetUid });
    res.json({ blocked: false });
  } catch (error) {
    console.error('Не удалось снять блокировку:', error.message);
    res.status(500).json({ error: 'Не удалось снять блокировку.' });
  }
});

app.post('/api/moderation/report', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.body && req.body.targetUid || '').trim();
  const category = String(req.body && req.body.category || '').trim();
  const details = String(req.body && req.body.details || '').trim().slice(0,2000);
  const attachmentStorageKey = String(req.body && req.body.attachmentStorageKey || '').trim();
  const attachmentName = String(req.body && req.body.attachmentName || '').trim().slice(0,180);
  const attachmentType = String(req.body && req.body.attachmentType || '').trim().toLowerCase();
  const allowedCategories = ['spam','harassment','impersonation','inappropriate','fraud','other'];
  if (!targetUid || targetUid === req.authUser.uid || targetUid === 'bot-assistant' || !allowedCategories.includes(category)) {
    return res.status(400).json({ error: 'Проверьте выбранного пользователя и причину жалобы.' });
  }
  try {
    const recent = await auth.pool.query("SELECT COUNT(*)::int AS total FROM user_reports WHERE reporter_uid=$1 AND created_at>NOW()-INTERVAL '1 hour'", [req.authUser.uid]);
    if (recent.rows[0].total >= 5) return res.status(429).json({ error: 'За час можно отправить не больше пяти жалоб.' });
    let safeAttachmentKey = '';
    if (attachmentStorageKey) {
      const filename = path.basename(attachmentStorageKey);
      const safeImageExtension = /\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)$/i.test(filename);
      if (attachmentStorageKey !== 'uploads/' + filename || !/^[a-f0-9-]+\.[a-z0-9]{1,12}$/i.test(filename) || !safeImageExtension || !/^image\/(?:jpeg|png|gif|webp|heic|heif|avif|bmp)$/i.test(attachmentType)) {
        return res.status(400).json({ error: 'Для доказательства можно прикрепить только изображение.' });
      }
      const stat = await fs.promises.stat(path.join(uploadDir, filename)).catch(() => null);
      if (!stat || !stat.isFile()) return res.status(400).json({ error: 'Загруженное изображение не найдено. Попробуйте прикрепить его ещё раз.' });
      if (stat.size > 8 * 1024 * 1024) return res.status(413).json({ error: 'Изображение для жалобы должно быть не больше 8 МБ.' });
      safeAttachmentKey = attachmentStorageKey;
    }
    const target = await auth.pool.query('SELECT uid FROM users WHERE uid=$1 AND is_active=true', [targetUid]);
    if (!target.rowCount) return res.status(404).json({ error: 'Пользователь не найден.' });
    const result = await auth.pool.query(
      'INSERT INTO user_reports (reporter_uid,target_uid,category,details,attachment_storage_key,attachment_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,created_at',
      [req.authUser.uid,targetUid,category,details,safeAttachmentKey, safeAttachmentKey ? (attachmentName || 'Доказательство') : '']
    );
    try {
      if (pushVapidKeys) {
        const ownerSubscriptions = await auth.pool.query(
          "SELECT ps.subscription FROM push_subscriptions ps JOIN users u ON u.uid=ps.user_uid WHERE u.role='owner' AND u.is_active=true"
        );
        await Promise.all(ownerSubscriptions.rows.map(row =>
          webPush.sendNotification(row.subscription, JSON.stringify({
            title: 'Храм · новая жалоба',
            body: 'В панели создателя появилась новая жалоба.',
            tag: 'khram-moderation-report',
            url: '/'
          })).catch(error => {
            if (error.statusCode === 404 || error.statusCode === 410) {
              const endpoint = row.subscription && row.subscription.endpoint;
              if (endpoint) return auth.pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [endpoint]);
            }
          })
        ));
      }
    } catch (notifyError) {
      console.warn('Не удалось уведомить создателя о жалобе:', notifyError.message);
    }
    res.status(201).json({ submitted: true, reportId: result.rows[0].id });
  } catch (error) {
    console.error('Не удалось отправить жалобу:', error.message);
    res.status(500).json({ error: 'Не удалось отправить жалобу.' });
  }
});

app.get('/api/moderation/access', auth.httpAuth, async (req, res) => {
  try {
    if (req.authUser.role === 'owner') return res.json({ role: 'owner', canViewReports: true, canManageReports: true, canManageHelpers: true, canDisableUsers: true });
    const helper = await auth.pool.query('SELECT 1 FROM owner_helpers WHERE user_uid=$1 AND active=true', [req.authUser.uid]);
    if (!helper.rowCount) return res.json({ role: 'user', canViewReports: false, canManageReports: false, canManageHelpers: false, canDisableUsers: false });
    res.json({ role: 'helper', canViewReports: true, canManageReports: true, canManageHelpers: false, canDisableUsers: false });
  } catch (error) {
    console.error('Не удалось проверить права модерации:', error.message);
    res.status(500).json({ error: 'Не удалось проверить права доступа.' });
  }
});

app.get('/api/owner/helpers', auth.httpAuth, requireOwner, async (req, res) => {
  try {
    const result = await auth.pool.query(
      'SELECT h.user_uid,h.created_at,h.active,u.username FROM owner_helpers h JOIN users u ON u.uid=h.user_uid WHERE h.active=true ORDER BY h.created_at DESC'
    );
    res.json({ helpers: result.rows });
  } catch (error) {
    console.error('Не удалось загрузить помощников:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить помощников.' });
  }
});

app.post('/api/owner/helpers', auth.httpAuth, requireOwner, async (req, res) => {
  const targetUid = String(req.body && req.body.uid || '').trim();
  if (!targetUid || targetUid.length > 180 || targetUid === req.authUser.uid) return res.status(400).json({ error: 'Укажи UID другого пользователя.' });
  try {
    const target = await auth.pool.query("SELECT uid,role,is_active FROM users WHERE uid=$1", [targetUid]);
    if (!target.rowCount || !target.rows[0].is_active) return res.status(404).json({ error: 'Активный пользователь с таким UID не найден.' });
    if (target.rows[0].role === 'owner') return res.status(400).json({ error: 'Создателя нельзя назначить помощником.' });
    await auth.pool.query(
      'INSERT INTO owner_helpers (user_uid,assigned_by,active,created_at,revoked_at) VALUES ($1,$2,true,NOW(),NULL) ON CONFLICT (user_uid) DO UPDATE SET assigned_by=EXCLUDED.assigned_by,active=true,created_at=NOW(),revoked_at=NULL',
      [targetUid, req.authUser.uid]
    );
    await auth.pool.query("INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,'helper_assigned',$2,'{}'::jsonb)", [req.authUser.uid,targetUid]);
    res.json({ assigned: true, uid: targetUid });
  } catch (error) {
    console.error('Не удалось назначить помощника:', error.message);
    res.status(500).json({ error: 'Не удалось назначить помощника.' });
  }
});

app.delete('/api/owner/helpers/:uid', auth.httpAuth, requireOwner, async (req, res) => {
  const targetUid = String(req.params.uid || '');
  if (!targetUid || targetUid === req.authUser.uid) return res.status(400).json({ error: 'Некорректный UID помощника.' });
  try {
    const result = await auth.pool.query(
      'UPDATE owner_helpers SET active=false,revoked_at=NOW() WHERE user_uid=$1 AND active=true RETURNING user_uid',
      [targetUid]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Активный помощник не найден.' });
    await auth.pool.query("INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,'helper_revoked',$2,'{}'::jsonb)", [req.authUser.uid,targetUid]);
    res.json({ revoked: true, uid: targetUid });
  } catch (error) {
    console.error('Не удалось снять помощника:', error.message);
    res.status(500).json({ error: 'Не удалось снять помощника.' });
  }
});

app.get('/api/owner/reports', auth.httpAuth, requireReportStaff, async (req, res) => {
  try {
    const result = await auth.pool.query(
      "SELECT r.id,r.category,r.details,r.status,r.created_at,r.reporter_uid,reporter.username AS reporter_name,r.target_uid,target.username AS target_name,r.attachment_storage_key,r.attachment_name FROM user_reports r JOIN users reporter ON reporter.uid=r.reporter_uid JOIN users target ON target.uid=r.target_uid ORDER BY CASE r.status WHEN 'new' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,r.created_at DESC LIMIT 200"
    );
    const reports = result.rows.map(report => ({
      ...report,
      attachment_url: report.attachment_storage_key ? fileStorage.signedUrl(report.attachment_storage_key) : null
    }));
    res.json({ reports });
  } catch (error) {
    console.error('Не удалось загрузить жалобы:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить жалобы.' });
  }
});

app.patch('/api/owner/reports/:id', auth.httpAuth, requireReportStaff, async (req, res) => {
  const status = String(req.body && req.body.status || '');
  if (!['reviewing','resolved','dismissed'].includes(status)) return res.status(400).json({ error: 'Некорректный статус жалобы.' });
  try {
    const result = await auth.pool.query(
      'UPDATE user_reports SET status=$1,reviewed_at=NOW(),reviewed_by=$2 WHERE id=$3 RETURNING id,status',
      [status,req.authUser.uid,req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Жалоба не найдена.' });
    await auth.pool.query('INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,$2,$3,$4::jsonb)', [req.authUser.uid, 'report_status_changed', null, JSON.stringify({ reportId: Number(req.params.id), status, staffRole: req.reportStaffRole })]);
    res.json({ report: result.rows[0] });
  } catch (error) {
    console.error('Не удалось обновить жалобу:', error.message);
    res.status(500).json({ error: 'Не удалось обновить жалобу.' });
  }
});

app.get('/api/owner/bans', auth.httpAuth, requireOwner, async (req, res) => {
  try {
    const result = await auth.pool.query(
      "SELECT b.user_uid,b.reason,b.expires_at,b.created_at,u.username FROM user_account_bans b JOIN users u ON u.uid=b.user_uid WHERE b.expires_at IS NULL OR b.expires_at>NOW() ORDER BY b.created_at DESC"
    );
    res.json({ bans: result.rows });
  } catch (error) {
    console.error('Не удалось загрузить блокировки аккаунтов:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить список блокировок.' });
  }
});

app.post('/api/owner/users/:uid/ban', auth.httpAuth, requireOwner, async (req, res) => {
  const targetUid = String(req.params.uid || '').trim();
  const reason = String(req.body && req.body.reason || '').trim().slice(0, 500);
  const durationHours = req.body && req.body.durationHours;
  if (!targetUid || targetUid === req.authUser.uid) return res.status(400).json({ error: 'Нельзя заблокировать собственный аккаунт.' });
  let expiresAt = null;
  if (durationHours !== null && durationHours !== undefined) {
    const hours = Number(durationHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 365) {
      return res.status(400).json({ error: 'Срок блокировки должен быть от 1 часа до 365 дней или постоянным.' });
    }
    expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
  }
  try {
    const target = await auth.pool.query("SELECT uid,role,is_active FROM users WHERE uid=$1", [targetUid]);
    if (!target.rowCount || !target.rows[0].is_active) return res.status(404).json({ error: 'Активный пользователь не найден.' });
    if (target.rows[0].role === 'owner') return res.status(403).json({ error: 'Нельзя заблокировать аккаунт создателя.' });
    const result = await auth.pool.query(
      "INSERT INTO user_account_bans (user_uid,reason,expires_at,created_by,created_at) VALUES ($1,$2,$3,$4,NOW()) ON CONFLICT (user_uid) DO UPDATE SET reason=EXCLUDED.reason,expires_at=EXCLUDED.expires_at,created_by=EXCLUDED.created_by,created_at=NOW() RETURNING user_uid,reason,expires_at",
      [targetUid, reason, expiresAt, req.authUser.uid]
    );
    await auth.pool.query(
      "INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,'account_banned',$2,$3::jsonb)",
      [req.authUser.uid, targetUid, JSON.stringify({ reason, expiresAt, permanent: expiresAt === null })]
    );
    const sockets = await io.in(targetUid).fetchSockets();
    for (const connectedSocket of sockets) {
      connectedSocket.emit('account-banned', { reason, expiresAt });
      connectedSocket.disconnect(true);
    }
    res.json({ banned: true, ban: result.rows[0] });
  } catch (error) {
    console.error('Не удалось заблокировать аккаунт:', error.message);
    res.status(500).json({ error: 'Не удалось заблокировать аккаунт.' });
  }
});

app.delete('/api/owner/users/:uid/ban', auth.httpAuth, requireOwner, async (req, res) => {
  const targetUid = String(req.params.uid || '').trim();
  if (!targetUid) return res.status(400).json({ error: 'Некорректный UID.' });
  try {
    const result = await auth.pool.query(
      'DELETE FROM user_account_bans WHERE user_uid=$1 RETURNING user_uid',
      [targetUid]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Действующая блокировка не найдена.' });
    await auth.pool.query(
      "INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,'account_unbanned',$2,'{}'::jsonb)",
      [req.authUser.uid, targetUid]
    );
    res.json({ banned: false, targetUid });
  } catch (error) {
    console.error('Не удалось снять блокировку аккаунта:', error.message);
    res.status(500).json({ error: 'Не удалось снять блокировку.' });
  }
});

app.post('/api/owner/users/:uid/disable', auth.httpAuth, requireOwner, async (req, res) => {
  const targetUid = String(req.params.uid || '');
  if (!targetUid || targetUid === req.authUser.uid) return res.status(400).json({ error: 'Нельзя отключить собственный аккаунт создателя.' });
  const client = await auth.pool.connect();
  try {
    await client.query('BEGIN');
    const target = await client.query('SELECT uid,role,is_active FROM users WHERE uid=$1 FOR UPDATE', [targetUid]);
    if (!target.rowCount || !target.rows[0].is_active) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Активный пользователь не найден.' });
    }
    if (target.rows[0].role === 'owner') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Нельзя отключить аккаунт создателя.' });
    }
    await client.query("UPDATE chat_groups SET owner_uid=$1 WHERE owner_uid=$2", [req.authUser.uid,targetUid]);
    await client.query("INSERT INTO group_members (group_id,user_uid,role) SELECT id,$1,'owner' FROM chat_groups WHERE owner_uid=$1 ON CONFLICT (group_id,user_uid) DO UPDATE SET role='owner'", [req.authUser.uid]);
    await client.query('DELETE FROM group_members WHERE user_uid=$1', [targetUid]);
    await client.query('DELETE FROM user_contacts WHERE user_uid=$1 OR contact_uid=$1', [targetUid]);
    await client.query('DELETE FROM user_blocks WHERE blocker_uid=$1 OR blocked_uid=$1', [targetUid]);
    await client.query('DELETE FROM push_subscriptions WHERE user_uid=$1', [targetUid]);
    await client.query('DELETE FROM user_rooms WHERE user_uid=$1', [targetUid]);
    await client.query('DELETE FROM user_preferences WHERE user_uid=$1', [targetUid]);
    await client.query('DELETE FROM user_chat_preferences WHERE user_uid=$1', [targetUid]);
    await client.query('DELETE FROM time_capsules WHERE sender_uid=$1 OR target_uid=$1', [targetUid]);
    await client.query('DELETE FROM chat_board_items WHERE creator_uid=$1', [targetUid]);
    await client.query('DELETE FROM chat_chronicle WHERE creator_uid=$1', [targetUid]);
    await client.query('DELETE FROM chat_games WHERE host_uid=$1', [targetUid]);
    const uploadedFiles = await client.query("SELECT payload->>'storageKey' AS storage_key FROM messages WHERE sender_uid=$1 AND payload ? 'storageKey'", [targetUid]);
    await client.query("UPDATE messages SET payload=payload || jsonb_build_object('senderName','Удалённый пользователь','senderAvatar','') || CASE WHEN payload ? 'storageKey' THEN jsonb_build_object('fileUnavailable',true,'content','') ELSE '{}'::jsonb END WHERE sender_uid=$1", [targetUid]);
    await client.query(
      "UPDATE users SET is_active=false,deleted_at=NOW(),username='Удалённый пользователь',username_norm=NULL,password_hash=NULL,recovery_code_hash=NULL,phone=NULL,phone_search_enabled=false,avatar='',updated_at=NOW() WHERE uid=$1",
      [targetUid]
    );
    await client.query('INSERT INTO auth_audit (actor_uid,action,target_uid,details) VALUES ($1,\'account_disabled\',$2,$3::jsonb)', [req.authUser.uid,targetUid,JSON.stringify({ source: 'owner_moderation' })]);
    await client.query('COMMIT');
    for (const file of uploadedFiles.rows) {
      const storageKey = String(file.storage_key || '');
      const filename = path.basename(storageKey);
      if (storageKey.startsWith('uploads/') && filename === storageKey.slice('uploads/'.length) && /^[a-f0-9-]+(?:\.[a-z0-9]{1,12})?$/i.test(filename)) {
        await fs.promises.unlink(path.join(uploadDir, filename)).catch(() => {});
      }
    }
    io.emit('user-profile-updated', { uid: targetUid, username: 'Удалённый пользователь', avatar: '' });
    const sockets = await io.in(targetUid).fetchSockets();
    for (const connectedSocket of sockets) {
      connectedSocket.emit('account-disabled', { message: 'Ваш аккаунт отключён администрацией Храма.' });
      connectedSocket.disconnect(true);
    }
    res.json({ disabled: true, targetUid });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Не удалось отключить аккаунт:', error.message);
    res.status(500).json({ error: 'Не удалось отключить аккаунт.' });
  } finally {
    client.release();
  }
});

async function notifyNewMessage(message) {
  if (!pushVapidKeys || !auth.pool || !message || !message.senderUid) return;
  let recipientUids = [];
  if (message.isGroup) {
    const members = await auth.pool.query(
      'SELECT user_uid FROM group_members WHERE group_id=$1 AND user_uid<>$2',
      [message.targetUid, message.senderUid]
    );
    recipientUids = members.rows.map(row => row.user_uid);
  } else if (message.targetUid && message.targetUid !== message.senderUid && message.targetUid !== 'bot-assistant') {
    recipientUids = [message.targetUid];
  }
  const chatId = message.isGroup ? message.targetUid : message.senderUid;
  const payload = JSON.stringify({
    title: 'Новое сообщение · ' + String(message.senderName || 'Пользователь').slice(0, 60),
    body: 'Открой Храм, чтобы прочитать сообщение.',
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    tag: 'khram-chat-' + String(chatId || 'messages').slice(0, 150),
    data: { url: '/', chatId }
  });
  for (const uid of [...new Set(recipientUids)]) {
    const subscriptions = await auth.pool.query(
      'SELECT endpoint,subscription FROM push_subscriptions WHERE user_uid=$1',
      [uid]
    );
    await Promise.all(subscriptions.rows.map(async row => {
      try {
        await webPush.sendNotification(row.subscription, payload, { TTL: 60 * 60 });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await auth.pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [row.endpoint]).catch(() => {});
        } else {
          console.warn('Push-уведомление не доставлено:', error.statusCode || error.message);
        }
      }
    }));
  }
}


app.get('/healthz', (req, res) => {
  res.status(200).json({ ok: true, service: 'khram' });
});

app.get('/readyz', async (req, res) => {
  if (!auth.pool) return res.status(503).json({ ok: false, database: 'not-configured' });
  try {
    await auth.pool.query('SELECT 1');
    return res.status(200).json({ ok: true, database: 'ready' });
  } catch {
    return res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

const chatStore = auth.pool ? createChatStore(auth.pool, fileStorage) : null;
registerLiveKitCalls({ app, io, auth, chatStore });

async function canAccessFeatureChat(actorUid, targetUid, isGroup) {
  if (!actorUid || !targetUid || targetUid.length > 180) return false;
  if (isGroup) {
    const result = await auth.pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [targetUid, actorUid]);
    return result.rowCount > 0;
  }
  if (actorUid === targetUid) return false;
  const result = await auth.pool.query('SELECT 1 FROM users WHERE uid=$1', [targetUid]);
  return result.rowCount > 0;
}

function notifyBoardUpdated(actorUid, targetUid, isGroup) {
  if (isGroup) {
    io.to(targetUid).emit('board-updated', { chatId: targetUid, isGroup: true });
  } else {
    io.to(actorUid).emit('board-updated', { chatId: targetUid, isGroup: false });
    io.to(targetUid).emit('board-updated', { chatId: actorUid, isGroup: false });
  }
}


// Personal room: authenticated owner controls the content and visibility.
app.get('/api/room', auth.httpAuth, async (req, res) => {
  try {
    const result = await auth.pool.query(
      'SELECT room_data, visibility FROM user_rooms WHERE user_uid=$1',
      [req.authUser.uid]
    );
    const row = result.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({
      room: row ? { ...row.room_data, visibility: row.visibility } : normalizeRoom({})
    });
  } catch (error) {
    console.error('Не удалось загрузить личную комнату:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить личную комнату.' });
  }
});

app.put('/api/room', auth.httpAuth, async (req, res) => {
  let room;
  try {
    room = normalizeRoom(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Некорректные данные комнаты.' });
  }
  try {
    await auth.pool.query(
      'INSERT INTO user_rooms (user_uid, room_data, visibility, updated_at) VALUES ($1,$2::jsonb,$3,NOW()) ' +
      'ON CONFLICT (user_uid) DO UPDATE SET room_data=EXCLUDED.room_data, visibility=EXCLUDED.visibility, updated_at=NOW()',
      [req.authUser.uid, JSON.stringify(room), room.visibility]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ room });
  } catch (error) {
    console.error('Не удалось сохранить личную комнату:', error.message);
    res.status(500).json({ error: 'Не удалось сохранить личную комнату.' });
  }
});

// Public room endpoint exposes only the owner's explicitly published room.






app.get('/api/games/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid=String(req.params.targetUid||'');
  const isGroup=String(req.query.isGroup||'')==='true';
  try{
    if(!(await canAccessFeatureChat(req.authUser.uid,targetUid,isGroup)))return res.status(403).json({error:'Нет доступа к мини-играм этого чата.'});
    const chatId=isGroup?targetUid:[req.authUser.uid,targetUid].sort().join('_');
    const result=await auth.pool.query('SELECT * FROM chat_games WHERE chat_id=$1 AND is_group=$2 ORDER BY created_at DESC LIMIT 1',[chatId,isGroup]);
    if(!result.rowCount)return res.json({game:null});
    const row=result.rows[0],answers=row.answers||{},scores=row.scores||{};
    const ownerResult=isGroup?await auth.pool.query('SELECT owner_uid FROM chat_groups WHERE id=$1',[targetUid]):{rows:[]};
    const canFinish=row.host_uid===req.authUser.uid||ownerResult.rows[0]?.owner_uid===req.authUser.uid;
    const scoreUids=Object.keys(scores);
    const usersResult=scoreUids.length?await auth.pool.query('SELECT uid,username FROM users WHERE uid=ANY($1::text[])',[scoreUids]):{rows:[]};
    const names=new Map(usersResult.rows.map(user=>[user.uid,user.username]));
    res.set('Cache-Control','no-store');
    res.json({game:{
      id:row.id,question:row.question,options:row.options,status:row.status,
      hostUid:row.host_uid,canFinish,hostName:(await auth.pool.query('SELECT username FROM users WHERE uid=$1',[row.host_uid])).rows[0]?.username||'Участник',
      scores:Object.entries(scores).map(([uid,score])=>({uid,name:names.get(uid)||'Участник',score})).sort((a,b)=>b.score-a.score),
      answerCount:Object.keys(answers).length,myAnswer:Object.prototype.hasOwnProperty.call(answers,req.authUser.uid)?answers[req.authUser.uid]:null,
      correctIndex:row.status==='finished'?row.answer_index:null,
      createdAt:row.created_at
    }});
  }catch(error){console.error('Не удалось загрузить мини-игру:',error.message);res.status(500).json({error:'Не удалось загрузить мини-игру.'});}
});

app.post('/api/games/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid=String(req.params.targetUid||'');
  const isGroup=String(req.query.isGroup||'')==='true';
  try{
    if(!(await canAccessFeatureChat(req.authUser.uid,targetUid,isGroup)))return res.status(403).json({error:'Нет доступа к мини-играм этого чата.'});
    const chatId=isGroup?targetUid:[req.authUser.uid,targetUid].sort().join('_');
    const active=await auth.pool.query("SELECT id FROM chat_games WHERE chat_id=$1 AND is_group=$2 AND status='active' LIMIT 1",[chatId,isGroup]);
    if(active.rowCount)return res.status(409).json({error:'В этом чате уже идёт мини-игра.'});
    const question=MINI_QUIZ_QUESTIONS[crypto.randomInt(MINI_QUIZ_QUESTIONS.length)];
    const id=crypto.randomUUID();
    await auth.pool.query(
      "INSERT INTO chat_games (id,chat_id,is_group,host_uid,question,options,answer_index,status) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'active')",
      [id,chatId,isGroup,req.authUser.uid,question.question,JSON.stringify(question.options),question.answer]
    );
    if(isGroup)io.to(targetUid).emit('game-updated',{chatId:targetUid,isGroup:true});
    else {io.to(req.authUser.uid).emit('game-updated',{chatId:targetUid,isGroup:false});io.to(targetUid).emit('game-updated',{chatId:req.authUser.uid,isGroup:false});}
    res.status(201).json({game:{id,question:question.question,options:question.options,status:'active',hostUid:req.authUser.uid,hostName:req.authUser.username,scores:[],answerCount:0,myAnswer:null,correctIndex:null}});
  }catch(error){
    if(error.code==='23505')return res.status(409).json({error:'В этом чате уже идёт мини-игра.'});
    console.error('Не удалось запустить мини-игру:',error.message);res.status(500).json({error:'Не удалось запустить мини-игру.'});
  }
});

app.post('/api/games/:targetUid/:gameId/answer', auth.httpAuth, async (req, res) => {
  const targetUid=String(req.params.targetUid||''),gameId=String(req.params.gameId||'');
  const isGroup=String(req.query.isGroup||'')==='true';
  let answerIndex;
  try{answerIndex=normalizeAnswer(req.body,4);}catch(error){return res.status(400).json({error:error.message});}
  if(!(await canAccessFeatureChat(req.authUser.uid,targetUid,isGroup)))return res.status(403).json({error:'Нет доступа к этой игре.'});
  const chatId=isGroup?targetUid:[req.authUser.uid,targetUid].sort().join('_');
  const client=await auth.pool.connect();
  let correct=false,finished=false;
  try{
    await client.query('BEGIN');
    const result=await client.query("SELECT * FROM chat_games WHERE id=$1 AND chat_id=$2 AND is_group=$3 AND status='active' FOR UPDATE",[gameId,chatId,isGroup]);
    if(!result.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Активная игра не найдена.'});}
    const game=result.rows[0],answers=game.answers||{},scores=game.scores||{};
    if(Object.prototype.hasOwnProperty.call(answers,req.authUser.uid)){await client.query('ROLLBACK');return res.status(409).json({error:'Ты уже ответил на этот вопрос.'});}
    answers[req.authUser.uid]=answerIndex;
    correct=answerIndex===game.answer_index;
    if(correct)scores[req.authUser.uid]=(Number(scores[req.authUser.uid])||0)+1;
    let participantCount=2;
    if(isGroup){const count=await client.query('SELECT COUNT(*)::int AS count FROM group_members WHERE group_id=$1',[targetUid]);participantCount=count.rows[0]?.count||1;}
    finished=Object.keys(answers).length>=participantCount;
    await client.query('UPDATE chat_games SET answers=$1::jsonb,scores=$2::jsonb,status=$3,updated_at=NOW() WHERE id=$4',[JSON.stringify(answers),JSON.stringify(scores),finished?'finished':'active',gameId]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});console.error('Не удалось принять ответ в мини-игре:',error.message);return res.status(500).json({error:'Не удалось сохранить ответ.'});}
  finally{client.release();}
  if(isGroup)io.to(targetUid).emit('game-updated',{chatId:targetUid,isGroup:true});
  else {io.to(req.authUser.uid).emit('game-updated',{chatId:targetUid,isGroup:false});io.to(targetUid).emit('game-updated',{chatId:req.authUser.uid,isGroup:false});}
  res.json({correct,finished});
});

app.post('/api/games/:targetUid/:gameId/finish', auth.httpAuth, async (req, res) => {
  const targetUid=String(req.params.targetUid||''),gameId=String(req.params.gameId||'');
  const isGroup=String(req.query.isGroup||'')==='true';
  if(!(await canAccessFeatureChat(req.authUser.uid,targetUid,isGroup)))return res.status(403).json({error:'Нет доступа к этой игре.'});
  const chatId=isGroup?targetUid:[req.authUser.uid,targetUid].sort().join('_');
  try{
    const result=await auth.pool.query(
      "UPDATE chat_games SET status='finished',updated_at=NOW() WHERE id=$1 AND chat_id=$2 AND is_group=$3 AND status='active' AND (host_uid=$4 OR EXISTS (SELECT 1 FROM chat_groups g WHERE g.id=$2 AND g.owner_uid=$4)) RETURNING id",
      [gameId,chatId,isGroup,req.authUser.uid]
    );
    if(!result.rowCount)return res.status(403).json({error:'Завершить игру может создатель или владелец группы.'});
    if(isGroup)io.to(targetUid).emit('game-updated',{chatId:targetUid,isGroup:true});
    else {io.to(req.authUser.uid).emit('game-updated',{chatId:targetUid,isGroup:false});io.to(targetUid).emit('game-updated',{chatId:req.authUser.uid,isGroup:false});}
    res.json({finished:true});
  }catch(error){console.error('Не удалось завершить мини-игру:',error.message);res.status(500).json({error:'Не удалось завершить игру.'});}
});

app.get('/api/chronicle/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) return res.status(403).json({ error: 'Нет доступа к летописи этого чата.' });
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'SELECT id,emoji,kind,title,detail,event_date AS "eventDate",creator_uid AS "creatorUid",creator_name AS "creatorName",created_at AS "createdAt" FROM chat_chronicle WHERE chat_id=$1 AND is_group=$2 ORDER BY event_date ASC,created_at ASC LIMIT 200',
      [chatId, isGroup]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ entries: result.rows });
  } catch (error) {
    console.error('Не удалось загрузить летопись:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить летопись.' });
  }
});

app.post('/api/chronicle/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  let entry;
  try { entry = normalizeChronicleEntry(req.body); }
  catch (error) { return res.status(400).json({ error: error.message || 'Некорректная запись летописи.' }); }
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) return res.status(403).json({ error: 'Нет доступа к летописи этого чата.' });
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const count = await auth.pool.query('SELECT COUNT(*)::int AS count FROM chat_chronicle WHERE chat_id=$1 AND is_group=$2', [chatId, isGroup]);
    if (count.rows[0].count >= 200) return res.status(429).json({ error: 'В летописи может быть не более 200 записей.' });
    const id = crypto.randomUUID();
    const result = await auth.pool.query(
      'INSERT INTO chat_chronicle (id,chat_id,is_group,creator_uid,creator_name,emoji,kind,title,detail,event_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,emoji,kind,title,detail,event_date AS "eventDate",creator_uid AS "creatorUid",creator_name AS "creatorName",created_at AS "createdAt"',
      [id,chatId,isGroup,req.authUser.uid,req.authUser.username,entry.emoji,entry.kind,entry.title,entry.detail,entry.eventDate]
    );
    if (isGroup) io.to(targetUid).emit('chronicle-updated',{chatId:targetUid,isGroup:true});
    else {
      io.to(req.authUser.uid).emit('chronicle-updated',{chatId:targetUid,isGroup:false});
      io.to(targetUid).emit('chronicle-updated',{chatId:req.authUser.uid,isGroup:false});
    }
    res.status(201).json({ entry: result.rows[0] });
  } catch (error) {
    console.error('Не удалось добавить запись в летопись:', error.message);
    res.status(500).json({ error: 'Не удалось добавить запись.' });
  }
});

app.delete('/api/chronicle/:targetUid/:entryId', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const entryId = String(req.params.entryId || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) return res.status(403).json({ error: 'Нет доступа к летописи этого чата.' });
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'DELETE FROM chat_chronicle c WHERE c.id=$1 AND c.chat_id=$2 AND c.is_group=$3 AND (c.creator_uid=$4 OR EXISTS (SELECT 1 FROM chat_groups g WHERE g.id=c.chat_id AND g.owner_uid=$4)) RETURNING c.id',
      [entryId,chatId,isGroup,req.authUser.uid]
    );
    if (!result.rowCount) return res.status(403).json({ error: 'Удалить запись может её автор или владелец группы.' });
    if (isGroup) io.to(targetUid).emit('chronicle-updated',{chatId:targetUid,isGroup:true});
    else {
      io.to(req.authUser.uid).emit('chronicle-updated',{chatId:targetUid,isGroup:false});
      io.to(targetUid).emit('chronicle-updated',{chatId:req.authUser.uid,isGroup:false});
    }
    res.json({ deleted: true });
  } catch (error) {
    console.error('Не удалось удалить запись летописи:', error.message);
    res.status(500).json({ error: 'Не удалось удалить запись.' });
  }
});

app.get('/api/boards/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) {
      return res.status(403).json({ error: 'Нет доступа к общей доске этого чата.' });
    }
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'SELECT id,emoji,title,detail,done,creator_uid AS "creatorUid",creator_name AS "creatorName",created_at AS "createdAt" FROM chat_board_items WHERE chat_id=$1 AND is_group=$2 ORDER BY created_at ASC LIMIT 50',
      [chatId, isGroup]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ items: result.rows });
  } catch (error) {
    console.error('Не удалось загрузить общую доску:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить общую доску.' });
  }
});

app.post('/api/boards/:targetUid', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  let item;
  try { item = normalizeBoardItem(req.body); }
  catch (error) { return res.status(400).json({ error: error.message || 'Некорректная карточка.' }); }
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) {
      return res.status(403).json({ error: 'Нет доступа к общей доске этого чата.' });
    }
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const count = await auth.pool.query('SELECT COUNT(*)::int AS count FROM chat_board_items WHERE chat_id=$1 AND is_group=$2', [chatId, isGroup]);
    if (count.rows[0].count >= 50) return res.status(429).json({ error: 'На одной доске может быть не более 50 карточек.' });
    const id = crypto.randomUUID();
    const result = await auth.pool.query(
      'INSERT INTO chat_board_items (id,chat_id,is_group,creator_uid,creator_name,emoji,title,detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,emoji,title,detail,done,creator_uid AS "creatorUid",creator_name AS "creatorName",created_at AS "createdAt"',
      [id, chatId, isGroup, req.authUser.uid, req.authUser.username, item.emoji, item.title, item.detail]
    );
    notifyBoardUpdated(req.authUser.uid, targetUid, isGroup);
    res.status(201).json({ item: result.rows[0] });
  } catch (error) {
    console.error('Не удалось добавить карточку на доску:', error.message);
    res.status(500).json({ error: 'Не удалось добавить карточку.' });
  }
});

app.patch('/api/boards/:targetUid/:itemId', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const itemId = String(req.params.itemId || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  if (typeof req.body?.done !== 'boolean') return res.status(400).json({ error: 'Некорректное состояние карточки.' });
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) {
      return res.status(403).json({ error: 'Нет доступа к общей доске этого чата.' });
    }
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'UPDATE chat_board_items SET done=$1,updated_at=NOW() WHERE id=$2 AND chat_id=$3 AND is_group=$4 RETURNING id',
      [req.body.done, itemId, chatId, isGroup]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Карточка не найдена.' });
    notifyBoardUpdated(req.authUser.uid, targetUid, isGroup);
    res.json({ updated: true });
  } catch (error) {
    console.error('Не удалось обновить карточку доски:', error.message);
    res.status(500).json({ error: 'Не удалось обновить карточку.' });
  }
});

app.delete('/api/boards/:targetUid/:itemId', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.targetUid || '');
  const itemId = String(req.params.itemId || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) {
      return res.status(403).json({ error: 'Нет доступа к общей доске этого чата.' });
    }
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'DELETE FROM chat_board_items b WHERE b.id=$1 AND b.chat_id=$2 AND b.is_group=$3 AND (b.creator_uid=$4 OR EXISTS (SELECT 1 FROM chat_groups g WHERE g.id=b.chat_id AND g.owner_uid=$4)) RETURNING b.id',
      [itemId, chatId, isGroup, req.authUser.uid]
    );
    if (!result.rowCount) return res.status(403).json({ error: 'Удалить карточку может её автор или владелец группы.' });
    notifyBoardUpdated(req.authUser.uid, targetUid, isGroup);
    res.json({ deleted: true });
  } catch (error) {
    console.error('Не удалось удалить карточку доски:', error.message);
    res.status(500).json({ error: 'Не удалось удалить карточку.' });
  }
});

app.get('/api/capsules', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.query.targetUid || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  if (!targetUid || targetUid.length > 180) return res.status(400).json({ error: 'Не выбран чат.' });
  try {
    const result = await auth.pool.query(
      "SELECT id,target_uid,is_group,content,open_at,status,created_at FROM time_capsules WHERE sender_uid=$1 AND target_uid=$2 AND is_group=$3 AND status='pending' ORDER BY open_at ASC LIMIT 20",
      [req.authUser.uid, targetUid, isGroup]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ capsules: result.rows });
  } catch (error) {
    console.error('Не удалось загрузить послания:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить послания.' });
  }
});

app.post('/api/capsules', auth.httpAuth, async (req, res) => {
  let capsule;
  try {
    capsule = normalizeCapsule(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Некорректное послание.' });
  }
  try {
    if (capsule.isGroup) {
      const member = await auth.pool.query(
        'SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2',
        [capsule.targetUid, req.authUser.uid]
      );
      if (!member.rowCount) return res.status(403).json({ error: 'Ты не состоишь в этой группе.' });
    } else {
      if (capsule.targetUid === req.authUser.uid) return res.status(400).json({ error: 'Выбери чат с другим пользователем.' });
      const recipient = await auth.pool.query('SELECT 1 FROM users WHERE uid=$1', [capsule.targetUid]);
      if (!recipient.rowCount) return res.status(404).json({ error: 'Получатель не найден.' });
    }
    const count = await auth.pool.query(
      "SELECT COUNT(*)::int AS count FROM time_capsules WHERE sender_uid=$1 AND status='pending'",
      [req.authUser.uid]
    );
    if (count.rows[0].count >= 20) return res.status(429).json({ error: 'Можно иметь не более 20 ожидающих посланий.' });
    const id = crypto.randomUUID();
    await auth.pool.query(
      "INSERT INTO time_capsules (id,sender_uid,target_uid,is_group,content,open_at,status) VALUES ($1,$2,$3,$4,$5,$6,'pending')",
      [id, req.authUser.uid, capsule.targetUid, capsule.isGroup, capsule.content, capsule.openAt]
    );
    res.status(201).json({ capsule: { id, targetUid: capsule.targetUid, isGroup: capsule.isGroup, content: capsule.content, openAt: capsule.openAt, status: 'pending' } });
  } catch (error) {
    console.error('Не удалось создать послание:', error.message);
    res.status(500).json({ error: 'Не удалось запланировать послание.' });
  }
});

app.delete('/api/capsules/:id', auth.httpAuth, async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({ error: 'Некорректное послание.' });
  try {
    const result = await auth.pool.query(
      "UPDATE time_capsules SET status='canceled' WHERE id=$1 AND sender_uid=$2 AND status='pending' RETURNING id",
      [id, req.authUser.uid]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Послание уже открыто, отменено или не найдено.' });
    res.json({ canceled: true });
  } catch (error) {
    console.error('Не удалось отменить послание:', error.message);
    res.status(500).json({ error: 'Не удалось отменить послание.' });
  }
});

app.get('/api/preferences', auth.httpAuth, async (req, res) => {
  try {
    const result = await auth.pool.query('SELECT preferences FROM user_preferences WHERE user_uid=$1', [req.authUser.uid]);
    res.set('Cache-Control', 'no-store');
    res.json({ preferences: result.rows[0]?.preferences || { voiceStyle: 'wave' } });
  } catch (error) {
    console.error('Не удалось загрузить настройки пользователя:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить настройки.' });
  }
});

app.put('/api/preferences', auth.httpAuth, async (req, res) => {
  let preferences;
  try {
    preferences = normalizeVoicePreferences(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Некорректные настройки.' });
  }
  try {
    await auth.pool.query(
      'INSERT INTO user_preferences (user_uid,preferences,updated_at) VALUES ($1,$2::jsonb,NOW()) ' +
      'ON CONFLICT (user_uid) DO UPDATE SET preferences=EXCLUDED.preferences,updated_at=NOW()',
      [req.authUser.uid, JSON.stringify(preferences)]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ preferences });
  } catch (error) {
    console.error('Не удалось сохранить настройки пользователя:', error.message);
    res.status(500).json({ error: 'Не удалось сохранить настройки.' });
  }
});

app.get('/api/chat-preferences/:chatId', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.chatId || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  if (!targetUid || targetUid.length > 180) return res.status(400).json({ error: 'Некорректный идентификатор чата.' });
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) return res.status(403).json({ error: 'Нет доступа к оформлению этого чата.' });
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    const result = await auth.pool.query(
      'SELECT preferences FROM shared_chat_preferences WHERE chat_id=$1 AND is_group=$2',
      [chatId, isGroup]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ preferences: result.rows[0]?.preferences || { atmosphere: 'classic' } });
  } catch (error) {
    console.error('Не удалось загрузить общую атмосферу чата:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить оформление чата.' });
  }
});

app.put('/api/chat-preferences/:chatId', auth.httpAuth, async (req, res) => {
  const targetUid = String(req.params.chatId || '');
  const isGroup = String(req.query.isGroup || '') === 'true';
  if (!targetUid || targetUid.length > 180) return res.status(400).json({ error: 'Некорректный идентификатор чата.' });
  let preferences;
  try {
    preferences = normalizeChatAtmosphere(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Некорректные настройки оформления.' });
  }
  try {
    if (!(await canAccessFeatureChat(req.authUser.uid, targetUid, isGroup))) return res.status(403).json({ error: 'Нет доступа к оформлению этого чата.' });
    const chatId = isGroup ? targetUid : [req.authUser.uid, targetUid].sort().join('_');
    await auth.pool.query(
      'INSERT INTO shared_chat_preferences (chat_id,is_group,preferences,updated_at) VALUES ($1,$2,$3::jsonb,NOW()) ' +
      'ON CONFLICT (chat_id,is_group) DO UPDATE SET preferences=EXCLUDED.preferences,updated_at=NOW()',
      [chatId, isGroup, JSON.stringify(preferences)]
    );
    if (isGroup) io.to(targetUid).emit('chat-atmosphere-updated', { chatId: targetUid, isGroup: true, preferences });
    else {
      io.to(req.authUser.uid).emit('chat-atmosphere-updated', { chatId: targetUid, isGroup: false, preferences });
      io.to(targetUid).emit('chat-atmosphere-updated', { chatId: req.authUser.uid, isGroup: false, preferences });
    }
    res.set('Cache-Control', 'no-store');
    res.json({ preferences });
  } catch (error) {
    console.error('Не удалось сохранить общую атмосферу чата:', error.message);
    res.status(500).json({ error: 'Не удалось сохранить оформление чата.' });
  }
});

app.get('/api/rooms/:uid', async (req, res) => {
  const uid = String(req.params.uid || '');
  if (!uid || uid.length > 100) return res.status(400).json({ error: 'Некорректный идентификатор.' });
  try {
    const result = await auth.pool.query(
      "SELECT u.username, u.avatar, r.room_data, r.visibility FROM user_rooms r JOIN users u ON u.uid=r.user_uid WHERE r.user_uid=$1 AND r.visibility='public'",
      [uid]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Эта комната не опубликована или не существует.' });
    const row = result.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({ user: { username: row.username, avatar: row.avatar || '' }, room: { ...row.room_data, visibility: row.visibility } });
  } catch (error) {
    console.error('Не удалось открыть публичную комнату:', error.message);
    res.status(500).json({ error: 'Не удалось открыть комнату.' });
  }
});


async function deliverDueCapsules() {
  if (!auth.pool) return;
  const client = await auth.pool.connect();
  const delivered = [];
  try {
    await client.query('BEGIN');
    const due = await client.query(
      "SELECT id,sender_uid,target_uid,is_group,content FROM time_capsules WHERE status='pending' AND open_at<=NOW() ORDER BY open_at LIMIT 25 FOR UPDATE SKIP LOCKED"
    );
    for (const capsule of due.rows) {
      const senderResult = await client.query('SELECT username FROM users WHERE uid=$1', [capsule.sender_uid]);
      if (!senderResult.rowCount) {
        await client.query("UPDATE time_capsules SET status='canceled' WHERE id=$1", [capsule.id]);
        continue;
      }
      if (capsule.is_group) {
        const member = await client.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [capsule.target_uid, capsule.sender_uid]);
        if (!member.rowCount) {
          await client.query("UPDATE time_capsules SET status='canceled' WHERE id=$1", [capsule.id]);
          continue;
        }
      } else {
        const recipient = await client.query('SELECT 1 FROM users WHERE uid=$1', [capsule.target_uid]);
        if (!recipient.rowCount) {
          await client.query("UPDATE time_capsules SET status='canceled' WHERE id=$1", [capsule.id]);
          continue;
        }
      }
      const message = {
        id: 'capsule-' + capsule.id,
        senderUid: capsule.sender_uid,
        senderName: senderResult.rows[0].username,
        targetUid: capsule.target_uid,
        isGroup: capsule.is_group,
        type: 'text',
        content: '🕰 Послание во времени\n\n' + capsule.content,
        capsule: true,
        timestamp: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
      };
      const chatId = capsule.is_group ? capsule.target_uid : [capsule.sender_uid, capsule.target_uid].sort().join('_');
      await client.query(
        'INSERT INTO messages (id,chat_id,sender_uid,target_uid,is_group,payload) VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (id) DO NOTHING',
        [message.id, chatId, capsule.sender_uid, capsule.target_uid, capsule.is_group, JSON.stringify(message)]
      );
      await client.query("UPDATE time_capsules SET status='delivered' WHERE id=$1", [capsule.id]);
      delivered.push({ message, chatId });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  for (const item of delivered) {
    if (item.message.isGroup) {
      io.to(item.message.targetUid).emit('chat message', item.message);
    } else {
      io.to(item.message.targetUid).emit('chat message', item.message);
      io.to(item.message.senderUid).emit('chat message', item.message);
    }
    notifyNewMessage(item.message).catch(error => console.warn('Ошибка push послания во времени:', error.message));
  }
}

const BOT_UID = 'bot-assistant';
// Active group-call roster: groupId -> Set of authenticated participant UIDs.
const activeGroupCalls = new Map();
const pendingDirectCalls = new Map();

io.on('connection', (socket) => {
  socket.userData = socket.authUser || null;

  async function canRelaySignal(data, payloadField) {
    if (!socket.authUser || !chatStore || !data || typeof data !== 'object') return false;
    const targetUid = String(data.targetUid || '');
    if (!(await chatStore.canSignalTarget(socket.authUser, targetUid))) return false;
    const now = Date.now();
    const window = socket.data.signalWindow;
    if (!window || now - window.startedAt >= 10000) {
      socket.data.signalWindow = { startedAt: now, count: 1 };
    } else {
      window.count += 1;
      if (window.count > 120) return false;
    }
    if (payloadField) {
      if (!data[payloadField] || typeof data[payloadField] !== 'object') return false;
      try {
        if (Buffer.byteLength(JSON.stringify(data[payloadField]), 'utf8') > 100000) return false;
      } catch { return false; }
    }
    return true;
  }

  function acknowledgeSignal(ack, ok, error) {
    if (typeof ack === 'function') {
      ack(ok ? { ok: true } : { ok: false, error: error || 'SIGNAL_REJECTED' });
    }
  }

  socket.on('register', async () => {
    if (!socket.authUser || !chatStore) {
      socket.emit('auth-error', { error: 'Требуется подтверждённый вход.' });
      socket.disconnect(true);
      return;
    }
    const profile = socket.authUser;
    socket.userData = profile;
    users.set(socket.id, profile);
    socket.join(profile.uid);
    try {
      const myGroups = await chatStore.getGroups(profile);
      for (const group of myGroups) socket.join(group.id);
      socket.emit('my-groups', myGroups);
      socket.emit('active-group-calls', myGroups.filter(group => activeGroupCalls.has(group.id)).map(group => group.id));
      const myContacts = await chatStore.getContacts(profile);
      socket.emit('my-contacts', myContacts);
      socket.emit('unread-counts', await chatStore.getUnreadCounts(profile));
      broadcastOnlineUsers();
    } catch (error) {
      console.error('Не удалось загрузить группы пользователя:', error.message);
      socket.emit('chat-error', { error: 'Не удалось загрузить список групп.' });
    }
  });

  socket.on('save-contacts', async (contactUids) => {
    if (!socket.authUser || !chatStore || !Array.isArray(contactUids)) return;
    try {
      const contacts = await chatStore.addContacts(socket.authUser, contactUids);
      socket.emit('my-contacts', contacts);
    } catch (error) {
      console.warn('Не удалось синхронизировать контакты:', error.message);
      socket.emit('chat-error', { error: 'Не удалось сохранить контакты на сервере.' });
    }
  });

  socket.on('chat message', async (msg) => {
    const actor = socket.authUser;
    if (!actor || !chatStore || !msg || !msg.targetUid) return;
    try {
      const saved = await chatStore.saveMessage(actor, msg);
      const message = saved.message;
      if (message.targetUid === BOT_UID && !message.isGroup) {
        io.to(actor.uid).emit('chat message', message);
        try {
          const history = await chatStore.getHistory(actor, BOT_UID, false);
          const answer = await generateBotResponse(message.content, history.slice(-16));
          const botReply = {
            id: 'bot-msg-' + require('crypto').randomUUID(),
            senderUid: BOT_UID,
            senderName: 'ИИ Помощник 🤖',
            targetUid: actor.uid,
            isGroup: false,
            type: 'text',
            content: answer,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          };
          await chatStore.saveBotReply(actor, botReply);
          io.to(actor.uid).emit('chat message', botReply);
        } catch (error) {
          console.error('Ошибка ответа ИИ-помощника:', error && error.stack ? error.stack : error);
          const botError = {
            id: 'bot-error-' + require('crypto').randomUUID(),
            senderUid: BOT_UID,
            senderName: 'ИИ Помощник 🤖',
            targetUid: actor.uid,
            isGroup: false,
            type: 'text',
            content: 'Не удалось получить ответ. Попробуйте позже.',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          };
          try {
            // Ошибки ИИ тоже должны быть настоящими сообщениями в PostgreSQL:
            // иначе после обновления они исчезают, а реакции не находят их по ID.
            await chatStore.saveBotReply(actor, botError);
            io.to(actor.uid).emit('chat message', botError);
          } catch (saveError) {
            console.error('Не удалось сохранить сообщение об ошибке ИИ:', saveError && saveError.stack ? saveError.stack : saveError);
            socket.emit('chat-error', { error: 'ИИ временно недоступен. Не удалось сохранить сообщение об ошибке; попробуйте позже.' });
          }
        }
        return;
      }
      if (message.isGroup) {
        io.to(message.targetUid).emit('chat message', message);
      } else {
        io.to(message.targetUid).emit('chat message', message);
        io.to(actor.uid).emit('chat message', message);
        if (message.targetUid !== 'bot-assistant') {
          io.to(message.targetUid).emit('unread-counts', await chatStore.getUnreadCounts({ uid: message.targetUid }));
        }
      }
      notifyNewMessage(message).catch(error => console.warn('Ошибка push-уведомления:', error.message));
    } catch (error) {
      socket.emit('chat-error', { error: error.message || 'Не удалось сохранить сообщение.' });
    }
  });

  socket.on('toggle-message-reaction', async data => {
    const actor = socket.authUser;
    if (!actor || !chatStore || !data || !data.msgId) return;
    try {
      const updated = await chatStore.toggleMessageReaction(actor, data);
      if (!updated) return;
      if (updated.isGroup) {
        io.to(updated.chatId).emit('message-reactions-updated', {
          msgId: updated.msgId, chatId: updated.chatId, isGroup: true, reactions: updated.reactions
        });
      } else {
        io.to(updated.senderUid).emit('message-reactions-updated', {
          msgId: updated.msgId, chatId: updated.targetUid, isGroup: false, reactions: updated.reactions
        });
        if (updated.targetUid !== updated.senderUid) {
          io.to(updated.targetUid).emit('message-reactions-updated', {
            msgId: updated.msgId, chatId: updated.senderUid, isGroup: false, reactions: updated.reactions
          });
        }
      }
    } catch (error) {
      socket.emit('chat-error', { error: error.message || 'Не удалось сохранить реакцию.' });
    }
  });

  async function acknowledgeMessage(data, status) {
    const actor = socket.authUser;
    if (!actor || !chatStore || !data || !data.msgId || !data.targetUid) return;
    try {
      const updated = await chatStore.updateMessageStatus(actor, data, status);
      if (updated) {
        io.to(updated.senderUid).emit('message-status', {
          msgId: updated.id,
          chatId: actor.uid,
          status: updated.status
        });
        if (status === 'read') {
          io.to(actor.uid).emit('unread-counts', await chatStore.getUnreadCounts(actor));
        }
      }
    } catch (error) {
      console.warn('Не удалось обновить статус сообщения:', error.message);
    }
  }

  socket.on('profile-updated', data => {
    if (!socket.authUser || !data || typeof data.avatar !== 'string') return;
    const avatar = data.avatar;
    if (avatar.length > 250000 || (avatar && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar))) return;
    socket.authUser = { ...socket.authUser, avatar };
    users.set(socket.id, socket.authUser);
    io.emit('user-profile-updated', {
      uid: socket.authUser.uid,
      username: socket.authUser.username,
      avatar
    });
  });

  socket.on('message-delivered', data => acknowledgeMessage(data, 'delivered'));
  socket.on('message-read', data => acknowledgeMessage(data, 'read'));

  socket.on('edit-message', async (data) => {
    const actor = socket.authUser;
    if (!actor || !chatStore) return;
    try {
      const chatId = await chatStore.editMessage(actor, data);
      if (!chatId) return;
      const payload = { msgId: data.msgId, newContent: data.newContent, chatId: data.isGroup ? data.targetUid : actor.uid };
      if (data.isGroup) {
        io.to(data.targetUid).emit('message-edited', payload);
      } else {
        io.to(data.targetUid).emit('message-edited', { ...payload, chatId: actor.uid });
        io.to(actor.uid).emit('message-edited', { ...payload, chatId: data.targetUid });
      }
    } catch (error) {
      socket.emit('chat-error', { error: 'Не удалось отредактировать сообщение.' });
    }
  });

  socket.on('delete-message', async (data) => {
    const actor = socket.authUser;
    if (!actor || !chatStore) return;
    try {
      const chatId = await chatStore.deleteMessage(actor, data);
      if (!chatId) return;
      if (data.isGroup) {
        io.to(data.targetUid).emit('message-deleted', { msgId: data.msgId });
      } else {
        io.to(data.targetUid).emit('message-deleted', { msgId: data.msgId });
        io.to(actor.uid).emit('message-deleted', { msgId: data.msgId });
      }
    } catch (error) {
      socket.emit('chat-error', { error: 'Не удалось удалить сообщение.' });
    }
  });

  socket.on('get-chat-history', async (data) => {
    const actor = socket.authUser;
    if (!actor || !chatStore || !data || !data.targetUid) return;
    try {
      const history = await chatStore.getHistory(actor, String(data.targetUid), Boolean(data.isGroup));
      const chatId = data.isGroup ? String(data.targetUid) : [actor.uid, String(data.targetUid)].sort().join('_');
      socket.emit('chat-history', { chatId, targetUid: data.targetUid, history });
    } catch (error) {
      socket.emit('chat-history', { chatId: data.targetUid, targetUid: data.targetUid, history: [], error: error.message });
    }
  });

  socket.on('create-group', async (groupData) => {
    const actor = socket.authUser;
    if (!actor || !chatStore) return;
    try {
      const newGroup = await chatStore.createGroup(actor, groupData || {});
      for (const uid of newGroup.members) {
        io.in(uid).socketsJoin(newGroup.id);
        io.to(uid).emit('group-created', newGroup);
      }
    } catch (error) {
      socket.emit('chat-error', { error: error.message || 'Не удалось создать группу.' });
    }
  });

  socket.on('get-group-details', async (data) => {
    if (!socket.authUser || !chatStore || !data?.groupId) return;
    try { socket.emit('group-details', await chatStore.getGroupDetails(socket.authUser, String(data.groupId))); }
    catch (error) { socket.emit('group-management-error', { error: error.message || 'Не удалось загрузить настройки группы.' }); }
  });

  socket.on('group-add-members', async (data) => {
    if (!socket.authUser || !chatStore || !data?.groupId) return;
    const groupId = String(data.groupId);
    try {
      const before = await chatStore.getGroupDetails(socket.authUser, groupId);
      const oldIds = new Set(before.members.map(member => member.uid));
      const updated = await chatStore.addGroupMembers(socket.authUser, groupId, data.members);
      const added = updated.members.filter(member => !oldIds.has(member.uid));
      for (const member of added) {
        io.in(member.uid).socketsJoin(groupId);
        if (activeGroupCalls.has(groupId)) io.to(member.uid).emit('group-call-invitation', { groupId, fromUid: socket.authUser.uid, fromName: socket.authUser.username });
      }
      io.to(groupId).emit('group-updated', updated);
    } catch (error) { socket.emit('group-management-error', { error: error.message || 'Не удалось добавить участников.' }); }
  });

  socket.on('group-remove-member', async (data) => {
    if (!socket.authUser || !chatStore || !data?.groupId || !data?.memberUid) return;
    const groupId = String(data.groupId), memberUid = String(data.memberUid);
    try {
      const updated = await chatStore.removeGroupMember(socket.authUser, groupId, memberUid);
      io.in(memberUid).socketsLeave(groupId);
      const roster = activeGroupCalls.get(groupId);
      if (roster && roster.delete(memberUid)) {
        io.to(groupId).emit('group-call-peer-left', { groupId, uid: memberUid });
        if (!roster.size) { activeGroupCalls.delete(groupId); io.to(groupId).emit('group-call-ended', { groupId }); }
      }
      io.to(memberUid).emit('group-removed', { groupId });
      io.to(groupId).emit('group-updated', updated);
    } catch (error) { socket.emit('group-management-error', { error: error.message || 'Не удалось удалить участника.' }); }
  });

  socket.on('group-set-admin', async (data) => {
    if (!socket.authUser || !chatStore || !data?.groupId || !data?.memberUid) return;
    try {
      const updated = await chatStore.setGroupAdmin(socket.authUser, String(data.groupId), String(data.memberUid), Boolean(data.isAdmin));
      io.to(String(data.groupId)).emit('group-updated', updated);
    } catch (error) { socket.emit('group-management-error', { error: error.message || 'Не удалось изменить роль.' }); }
  });

  socket.on('group-update', async (data) => {
    if (!socket.authUser || !chatStore || !data?.groupId) return;
    try {
      const updated = await chatStore.updateGroup(socket.authUser, String(data.groupId), data);
      io.to(String(data.groupId)).emit('group-updated', updated);
    } catch (error) { socket.emit('group-management-error', { error: error.message || 'Не удалось сохранить настройки группы.' }); }
  });

  socket.on('delete-chat', async (data) => {
    const actor = socket.authUser;
    if (!actor || !chatStore || !data || !data.chatId) return;
    try {
      if (data.isGroup) {
        const deleted = await chatStore.deleteGroup(actor, String(data.chatId));
        if (deleted) io.to(String(data.chatId)).emit('chat-deleted', { chatId: data.chatId, isGroup: true });
      } else {
        await chatStore.hideDirectChat(actor, String(data.chatId));
        await chatStore.removeContact(actor, String(data.chatId));
        socket.emit('chat-deleted', { chatId: data.chatId, isGroup: false });
      }
    } catch (error) {
      socket.emit('chat-error', { error: 'Не удалось удалить чат.' });
    }
  });

  socket.on('find-user-by-uid', async (data) => {
    if (!socket.authUser) return;
    try {
      const user = await auth.findUserByUid(socket.authUser, data && data.uid, socket.handshake.address);
      socket.emit('uid-search-result', { user, requestedUid: String(data && data.uid || '').trim() });
    } catch (error) {
      socket.emit('uid-search-error', { error: error.message || 'Не удалось выполнить поиск по UID.' });
    }
  });

  socket.on('sync-contacts', async (phones) => {
    if (!socket.authUser || !Array.isArray(phones)) return;
    try {
      const matchedContacts = await auth.findContactsByPhones(socket.authUser, phones, socket.handshake.address);
      socket.emit('contacts-synced', matchedContacts);
    } catch (error) {
      socket.emit('phone-search-error', { error: error.message || 'Не удалось выполнить поиск по номерам.' });
    }
  });

  // WebRTC Сигналинг: отправитель определяется только серверной сессией.
  socket.on('call-user', async (data, ack) => {
    if (!(await canRelaySignal(data, 'offer'))) {
      acknowledgeSignal(ack, false, 'CALL_SIGNAL_REJECTED');
      return;
    }
    const targetUid = String(data.targetUid);
    const callId = String(data.callId || ('call-' + require('crypto').randomUUID()));
    const callInfo = {
      callId,
      caller: { uid: socket.authUser.uid, username: socket.authUser.username },
      targetUid,
      timer: null
    };
    callInfo.timer = setTimeout(async () => {
      if (!pendingDirectCalls.has(callId)) return;
      pendingDirectCalls.delete(callId);
      try {
        const missed = await chatStore.saveMessage(socket.authUser, {
          id: 'call-log-' + require('crypto').randomUUID(),
          targetUid,
          isGroup: false,
          type: 'call_event',
          callStatus: 'missed',
          callId,
          content: 'Пропущенный звонок',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
        io.to(targetUid).emit('chat message', missed.message);
        io.to(socket.authUser.uid).emit('chat message', missed.message);
      } catch (error) {
        console.warn('Не удалось сохранить пропущенный звонок:', error.message);
      }
      io.to(socket.authUser.uid).emit('call-timeout', { callId, targetUid });
      io.to(targetUid).emit('call-timeout', { callId, fromUid: socket.authUser.uid });
    }, 80000);
    if (typeof callInfo.timer.unref === 'function') callInfo.timer.unref();
    pendingDirectCalls.set(callId, callInfo);
    io.to(targetUid).emit('incoming-call', {
      callId,
      fromUid: socket.authUser.uid,
      fromName: socket.authUser.username,
      offer: data.offer,
      isGroup: Boolean(data.isGroup),
      targetUid
    });
    acknowledgeSignal(ack, true);
  });

  socket.on('make-answer', async (data, ack) => {
    if (!(await canRelaySignal(data, 'answer'))) {
      acknowledgeSignal(ack, false, 'CALL_ANSWER_REJECTED');
      return;
    }
    const callId = String(data.callId || '');
    const pending = pendingDirectCalls.get(callId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingDirectCalls.delete(callId);
    }
    io.to(String(data.targetUid)).emit('call-answered', {
      callId,
      fromUid: socket.authUser.uid,
      answer: data.answer
    });
    acknowledgeSignal(ack, true);
  });

  socket.on('ice-candidate', async (data, ack) => {
    if (!(await canRelaySignal(data, 'candidate'))) {
      acknowledgeSignal(ack, false, 'ICE_CANDIDATE_REJECTED');
      return;
    }
    io.to(String(data.targetUid)).emit('ice-candidate', {
      fromUid: socket.authUser.uid,
      callId: data.callId ? String(data.callId) : null,
      candidate: data.candidate
    });
    acknowledgeSignal(ack, true);
  });

  socket.on('switch-camera-offer', async (data) => {
    if (!(await canRelaySignal(data, 'offer'))) return;
    io.to(String(data.targetUid)).emit('switch-camera-offer', {
      fromUid: socket.authUser.uid,
      offer: data.offer
    });
  });

  socket.on('switch-camera-answer', async (data) => {
    if (!(await canRelaySignal(data, 'answer'))) return;
    io.to(String(data.targetUid)).emit('switch-camera-answer', {
      fromUid: socket.authUser.uid,
      answer: data.answer
    });
  });

  async function isGroupMember(groupId, uid) {
    if (!groupId || groupId.length > 180 || !uid) return false;
    const result = await auth.pool.query(
      'SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2 LIMIT 1',
      [groupId, uid]
    );
    return result.rowCount > 0;
  }

  socket.on('group-call-join', async (data) => {
    if (!socket.authUser || !data || typeof data.groupId !== 'string') return;
    const groupId = data.groupId;
    try {
      if (!(await isGroupMember(groupId, socket.authUser.uid))) {
        socket.emit('group-call-error', { error: 'Нет доступа к групповому звонку.' });
        return;
      }
      let roster = activeGroupCalls.get(groupId);
      const isNewCall = !roster;
      if (!roster) { roster = new Set(); activeGroupCalls.set(groupId, roster); }
      if (isNewCall) io.to(groupId).emit('group-call-started', { groupId });
      const isNewParticipant = !roster.has(socket.authUser.uid);
      const peers = Array.from(roster).filter(uid => uid !== socket.authUser.uid);
      roster.add(socket.authUser.uid);
      socket.emit('group-call-peers', { groupId, peers });
      if (isNewParticipant) {
        socket.to(groupId).emit('group-call-peer-joined', {
          groupId, uid: socket.authUser.uid, name: socket.authUser.username
        });
        socket.to(groupId).emit('group-call-invitation', {
          groupId, fromUid: socket.authUser.uid, fromName: socket.authUser.username
        });
      }
    } catch (error) {
      console.error('Не удалось подключить участника к групповому звонку:', error.message);
      socket.emit('group-call-error', { error: 'Не удалось подключиться к групповому звонку.' });
    }
  });

  socket.on('group-call-leave', async (data) => {
    if (!socket.authUser || !data || typeof data.groupId !== 'string') return;
    const groupId = data.groupId;
    try {
      if (!(await isGroupMember(groupId, socket.authUser.uid))) return;
      const roster = activeGroupCalls.get(groupId);
      if (!roster || !roster.delete(socket.authUser.uid)) return;
      socket.to(groupId).emit('group-call-peer-left', { groupId, uid: socket.authUser.uid });
      if (!roster.size) { activeGroupCalls.delete(groupId); io.to(groupId).emit('group-call-ended', { groupId }); }
    } catch (error) {
      console.error('Не удалось отключить участника группового звонка:', error.message);
    }
  });

  async function relayGroupCallSignal(eventName, data, field) {
    if (!socket.authUser || !data || typeof data.groupId !== 'string' || typeof data.targetUid !== 'string') return;
    const groupId = data.groupId;
    const targetUid = data.targetUid;
    if (targetUid === socket.authUser.uid) return;
    const roster = activeGroupCalls.get(groupId);
    if (!roster || !roster.has(socket.authUser.uid) || !roster.has(targetUid)) return;
    if (!(await isGroupMember(groupId, socket.authUser.uid)) || !(await isGroupMember(groupId, targetUid))) return;
    const payload = data[field];
    if (!payload || typeof payload !== 'object') return;
    try {
      if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > 100000) return;
    } catch { return; }
    io.to(targetUid).emit(eventName, { groupId, fromUid: socket.authUser.uid, [field]: payload });
  }

  socket.on('group-call-offer', data => relayGroupCallSignal('group-call-offer', data, 'offer'));
  socket.on('group-call-answer', data => relayGroupCallSignal('group-call-answer', data, 'answer'));

  socket.on('end-call', async (data) => {
    if (!(await canRelaySignal(data))) return;
    const callId = String(data.callId || '');
    const pending = pendingDirectCalls.get(callId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingDirectCalls.delete(callId);
      if (socket.authUser.uid === pending.targetUid) {
        try {
          const missed = await chatStore.saveMessage(pending.caller, {
            id: 'call-log-' + require('crypto').randomUUID(),
            targetUid: pending.targetUid,
            isGroup: false,
            type: 'call_event',
            callStatus: 'missed',
            callId,
            content: 'Пропущенный звонок',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          });
          io.to(pending.targetUid).emit('chat message', missed.message);
          io.to(pending.caller.uid).emit('chat message', missed.message);
        } catch (error) {
          console.warn('Не удалось сохранить отклонённый звонок:', error.message);
        }
      }
    }
    io.to(String(data.targetUid)).emit('call-ended', { callId, fromUid: socket.authUser.uid });
  });

  socket.on('disconnect', () => {
    users.delete(socket.id);
    for (const [groupId, roster] of activeGroupCalls) {
      if (roster.delete(socket.authUser.uid)) {
        socket.to(groupId).emit('group-call-peer-left', { groupId, uid: socket.authUser.uid });
        if (!roster.size) { activeGroupCalls.delete(groupId); io.to(groupId).emit('group-call-ended', { groupId }); }
      }
    }
    broadcastOnlineUsers();
  });

  function broadcastOnlineUsers() {
    const onlineUids = Array.from(new Set(Array.from(users.values()).map(u => u.uid)));
    io.emit('online-users-list', onlineUids);
  }
});

async function generateBotResponse(userText, history = []) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return 'ИИ-помощник Gemini пока не подключён. Добавьте GEMINI_API_KEY в переменные окружения Render и перезапустите сервис.';
  }

  const conversation = [];
  for (const item of history.slice(-14)) {
    if (!item || item.type !== 'text' || typeof item.content !== 'string') continue;
    const role = item.senderUid === BOT_UID ? 'ИИ Помощник' : 'Пользователь';
    conversation.push(role + ': ' + item.content.slice(0, 3000));
  }

  if (!conversation.length || (history.length && history[history.length - 1].senderUid === BOT_UID)) {
    conversation.push('Пользователь: ' + String(userText || '').slice(0, 4000));
  }

  const requestBody = {
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    store: false,
    system_instruction: 'Ты — ИИ-помощник мессенджера ХРАМ. Отвечай на языке пользователя, дружелюбно, ясно и по делу. Учитывай предыдущие сообщения диалога. Если не знаешь ответа, честно скажи об этом и не выдумывай факты.',
    input: conversation.join('\n\n'),
    generation_config: {
      thinking_level: 'low',
      max_output_tokens: 700,
      temperature: 0.7
    }
  };

  let response;
  let data = {};
  // Повторяем только временные сбои сети, ограничения частоты и ошибки сервера Gemini.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(45000)
      });
      data = await response.json().catch(() => ({}));
      if (response.ok) break;

      const message = data?.error?.message || data?.message || ('HTTP ' + response.status);
      const error = new Error('Gemini API HTTP ' + response.status + ': ' + message);
      error.status = response.status;
      if (attempt === 0 && [429, 500, 502, 503, 504].includes(response.status)) {
        console.warn('Временная ошибка Gemini API, повторяем запрос:', error.message);
        await new Promise(resolve => setTimeout(resolve, 900));
        continue;
      }
      throw error;
    } catch (error) {
      const retryableNetworkError = !Number.isInteger(error.status);
      if (attempt === 0 && retryableNetworkError) {
        console.warn('Временная сетевая ошибка Gemini API, повторяем запрос:', error.message);
        await new Promise(resolve => setTimeout(resolve, 900));
        continue;
      }
      throw error;
    }
  }

  if (!response || !response.ok) {
    const message = data?.error?.message || data?.message || 'Gemini API не вернул успешный ответ.';
    throw new Error('Gemini API: ' + message);
  }

  const outputSteps = Array.isArray(data.steps)
    ? data.steps.filter(step => step && step.type === 'model_output')
    : [];
  const answer = outputSteps
    .flatMap(step => Array.isArray(step.content) ? step.content : [])
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    || (typeof data.output_text === 'string' ? data.output_text : '');

  if (!answer.trim()) throw new Error('Gemini вернул пустой ответ.');
  return answer.trim().slice(0, 6000);
}

const PORT = process.env.PORT || 3000;
auth.initialize().then(async () => {
  await initializePushNotifications();
  server.listen(PORT, () => console.log(`Сервер ХРАМ запущен на порту ${PORT}`));
  const capsuleTimer = setInterval(() => {
    deliverDueCapsules().catch(error => console.error('Не удалось доставить послания во времени:', error.message));
  }, 30000);
  capsuleTimer.unref();
  deliverDueCapsules().catch(error => console.error('Не удалось доставить послания во времени:', error.message));
}).catch(error => {
  console.error('Не удалось инициализировать базу аккаунтов:', error.message);
  process.exit(1);
});
