const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { createAuth } = require('./auth');
const os = require('os');
const { createObjectStorage } = require('./storage');
const objectStorage = createObjectStorage();

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// Настройка папки для загрузки медиафайлов и кружочков
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const tempUploadDir = path.join(os.tmpdir(), 'khram-uploads');
if (objectStorage && !fs.existsSync(tempUploadDir)) fs.mkdirSync(tempUploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, objectStorage ? tempUploadDir : uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.bin';
    cb(null, 'file-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7) + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 50 * 1024 * 1024 } // Лимит 50 МБ для стабильной загрузки с мобильных устройств
});

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '64kb', extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/uploads', express.static(uploadDir));

// ICE-конфигурация для WebRTC. TURN подключается через переменные окружения Render.
app.get('/api/ice-config', (req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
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
          ? 'Файл слишком большой. Максимальный размер — 50 МБ.'
          : 'Не удалось принять файл.'
      });
    }
    if (!req.file) return res.status(400).json({ error: 'Файл не был выбран или не загрузился.' });

    if (objectStorage) {
      try {
        const stored = await objectStorage.upload(req.file);
        await fs.promises.unlink(req.file.path).catch(() => {});
        return res.json({
          url: stored.url,
          storageKey: stored.key,
          fileName: req.file.originalname,
          fileType: req.file.mimetype || 'application/octet-stream',
          fileSize: req.file.size
        });
      } catch (storageError) {
        await fs.promises.unlink(req.file.path).catch(() => {});
        console.error('Ошибка объектного хранилища:', storageError.message);
        return res.status(502).json({ error: 'Не удалось сохранить файл в постоянном хранилище.' });
      }
    }

    if (process.env.REQUIRE_AUTH === 'true') {
      return res.status(503).json({ error: 'Постоянное файловое хранилище не настроено.' });
    }
    const fileUrl = '/uploads/' + encodeURIComponent(req.file.filename);
    res.json({
      url: fileUrl,
      storageKey: '',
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
const chatStore = auth.pool ? createChatStore(auth.pool, objectStorage) : null;

const BOT_UID = 'bot-assistant';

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
      broadcastOnlineUsers();
    } catch (error) {
      console.error('Не удалось загрузить группы пользователя:', error.message);
      socket.emit('chat-error', { error: 'Не удалось загрузить список групп.' });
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
          console.error('Ошибка ответа ИИ-помощника:', error.message);
          io.to(actor.uid).emit('chat message', {
            id: 'bot-error-' + Date.now(),
            senderUid: BOT_UID,
            senderName: 'ИИ Помощник 🤖',
            targetUid: actor.uid,
            isGroup: false,
            type: 'text',
            content: 'Не удалось получить ответ. Попробуйте позже.',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          });
        }
        return;
      }
      if (message.isGroup) {
        io.to(message.targetUid).emit('chat message', message);
      } else {
        io.to(message.targetUid).emit('chat message', message);
        io.to(actor.uid).emit('chat message', message);
      }
    } catch (error) {
      socket.emit('chat-error', { error: error.message || 'Не удалось сохранить сообщение.' });
    }
  });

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

  socket.on('delete-chat', async (data) => {
    const actor = socket.authUser;
    if (!actor || !chatStore || !data || !data.chatId) return;
    try {
      if (data.isGroup) {
        const deleted = await chatStore.deleteGroup(actor, String(data.chatId));
        if (deleted) io.to(String(data.chatId)).emit('chat-deleted', { chatId: data.chatId, isGroup: true });
      } else {
        await chatStore.hideDirectChat(actor, String(data.chatId));
        socket.emit('chat-deleted', { chatId: data.chatId, isGroup: false });
      }
    } catch (error) {
      socket.emit('chat-error', { error: 'Не удалось удалить чат.' });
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
  socket.on('call-user', async (data) => {
    if (!(await canRelaySignal(data, 'offer'))) return;
    io.to(String(data.targetUid)).emit('incoming-call', {
      fromUid: socket.authUser.uid,
      fromName: socket.authUser.username,
      offer: data.offer,
      isGroup: Boolean(data.isGroup),
      targetUid: String(data.targetUid)
    });
  });

  socket.on('make-answer', async (data) => {
    if (!(await canRelaySignal(data, 'answer'))) return;
    io.to(String(data.targetUid)).emit('call-answered', {
      fromUid: socket.authUser.uid,
      answer: data.answer
    });
  });

  socket.on('ice-candidate', async (data) => {
    if (!(await canRelaySignal(data, 'candidate'))) return;
    io.to(String(data.targetUid)).emit('ice-candidate', {
      fromUid: socket.authUser.uid,
      candidate: data.candidate
    });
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

  socket.on('end-call', async (data) => {
    if (!(await canRelaySignal(data))) return;
    io.to(String(data.targetUid)).emit('call-ended', { fromUid: socket.authUser.uid });
  });

  socket.on('disconnect', () => {
    users.delete(socket.id);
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

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
      store: false,
      system_instruction: 'Ты — ИИ-помощник мессенджера ХРАМ. Отвечай на языке пользователя, дружелюбно, ясно и по делу. Учитывай предыдущие сообщения диалога. Если не знаешь ответа, честно скажи об этом и не выдумывай факты.',
      input: conversation.join('\n\n'),
      generation_config: {
        thinking_level: 'low',
        max_output_tokens: 700,
        temperature: 0.7
      }
    }),
    signal: AbortSignal.timeout(45000)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error?.message || data?.message || ('HTTP ' + response.status);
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
auth.initialize().then(() => {
  if (process.env.REQUIRE_AUTH === 'true' && !objectStorage) throw new Error('Для production требуется S3-совместимое постоянное хранилище файлов.');
  server.listen(PORT, () => console.log(`Сервер ХРАМ запущен на порту ${PORT}`));
}).catch(error => {
  console.error('Не удалось инициализировать базу аккаунтов:', error.message);
  process.exit(1);
});
