const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { createAuth } = require('./auth');

const app = express();
const server = http.createServer(app);

// Настройка папки для загрузки медиафайлов и кружочков
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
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

app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ limit: '500mb', extended: true }));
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
app.post('/upload', (req, res) => {
  upload.single('file')(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        error: error.code === 'LIMIT_FILE_SIZE'
          ? 'Файл слишком большой. Максимальный размер — 50 МБ.'
          : 'Не удалось принять файл.'
      });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Файл не был выбран или не загрузился.' });
    }
    const fileUrl = '/uploads/' + encodeURIComponent(req.file.filename);
    res.json({
      url: fileUrl,
      fileName: req.file.originalname,
      fileType: req.file.mimetype || 'application/octet-stream',
      fileSize: req.file.size
    });
  });
});

const io = new Server(server, {
  maxHttpBufferSize: 5e8, // 500 MB
  pingTimeout: 120000,
  pingInterval: 25000,
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const users = new Map();
const groups = new Map();
const messageHistory = new Map();

const auth = createAuth({ app, io });


const BOT_UID = 'bot-assistant';

io.on('connection', (socket) => {

  socket.on('register', (profile) => {
    if (!profile || !profile.uid) return;
    const trustedProfile = socket.authUser || profile;
    socket.userData = trustedProfile;
    users.set(socket.id, trustedProfile);
    socket.join(trustedProfile.uid);

    groups.forEach((group, groupId) => {
      if (group.members && group.members.includes(profile.uid)) {
        socket.join(groupId);
      }
    });

    broadcastOnlineUsers();
  });

  socket.on('chat message', async (msg) => {
    if (!msg || !msg.targetUid) return;
    if (socket.authUser) {
      msg.senderUid = socket.authUser.uid;
      msg.senderName = socket.authUser.username;
    }

    if (!msg.id) {
      msg.id = 'msg-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    }

    const chatId = msg.isGroup ? msg.targetUid : (
      [msg.senderUid, msg.targetUid].sort().join('_')
    );

    if (!messageHistory.has(chatId)) {
      messageHistory.set(chatId, []);
    }
    const history = messageHistory.get(chatId);
    
    if (!history.some(m => m.id === msg.id)) {
      history.push(msg);
      if (history.length > 500) history.shift();
    }

    if (msg.targetUid === BOT_UID) {
      io.to(msg.senderUid).emit('chat message', msg);

      try {
        const answer = await generateBotResponse(msg.content, history.slice(-16));
        const botReply = {
          id: 'bot-msg-' + Date.now(),
          senderUid: BOT_UID,
          senderName: 'ИИ Помощник 🤖',
          targetUid: msg.senderUid,
          isGroup: false,
          type: 'text',
          content: answer,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };
        history.push(botReply);
        if (history.length > 500) history.shift();
        io.to(msg.senderUid).emit('chat message', botReply);
      } catch (error) {
        console.error('Ошибка ИИ-помощника:', error.message);
        io.to(msg.senderUid).emit('chat message', {
          id: 'bot-error-' + Date.now(),
          senderUid: BOT_UID,
          senderName: 'ИИ Помощник 🤖',
          targetUid: msg.senderUid,
          isGroup: false,
          type: 'text',
          content: 'Не удалось получить ответ от ИИ. Проверьте подключение и настройки сервера.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
      }
      return;
    }

    if (msg.isGroup) {
      io.to(msg.targetUid).emit('chat message', msg);
    } else {
      io.to(msg.targetUid).emit('chat message', msg);
      io.to(msg.senderUid).emit('chat message', msg);
    }
  });

  // НОВЫЕ СОБЫТИЯ: Редактирование и Удаление сообщений на сервере
  socket.on('edit-message', (data) => {
    if (!data || !data.msgId || !data.targetUid) return;
    const chatId = data.isGroup ? data.targetUid : [data.senderUid, data.targetUid].sort().join('_');
    const history = messageHistory.get(chatId) || [];
    const msg = history.find(m => m.id === data.msgId);
    if (msg) {
      msg.content = data.newContent;
      msg.edited = true;
    }

    const payload = { msgId: data.msgId, newContent: data.newContent, chatId: data.isGroup ? data.targetUid : data.senderUid };
    if (data.isGroup) {
      io.to(data.targetUid).emit('message-edited', payload);
    } else {
      io.to(data.targetUid).emit('message-edited', { ...payload, chatId: data.senderUid });
      io.to(data.senderUid).emit('message-edited', { ...payload, chatId: data.targetUid });
    }
  });

  socket.on('delete-message', (data) => {
    if (!data || !data.msgId || !data.targetUid) return;
    const chatId = data.isGroup ? data.targetUid : [data.senderUid, data.targetUid].sort().join('_');
    if (messageHistory.has(chatId)) {
      const history = messageHistory.get(chatId).filter(m => m.id !== data.msgId);
      messageHistory.set(chatId, history);
    }

    const payload = { msgId: data.msgId };
    if (data.isGroup) {
      io.to(data.targetUid).emit('message-deleted', payload);
    } else {
      io.to(data.targetUid).emit('message-deleted', payload);
      io.to(data.senderUid).emit('message-deleted', payload);
    }
  });

  socket.on('get-chat-history', (data) => {
    if (!data || !data.targetUid || !data.myUid) return;
    const chatId = data.isGroup ? data.targetUid : (
      [data.myUid, data.targetUid].sort().join('_')
    );
    const history = messageHistory.get(chatId) || [];
    socket.emit('chat-history', { chatId, targetUid: data.targetUid, history });
  });

  socket.on('create-group', (groupData) => {
    const groupId = 'group-' + Math.random().toString(36).substring(2, 9);
    const ownerUid = socket.authUser ? socket.authUser.uid : groupData.ownerUid;
    const members = Array.from(new Set([...(groupData.members || []), ownerUid]));

    const newGroup = {
      id: groupId,
      name: groupData.name || 'Новая группа',
      members: members,
      ownerUid: ownerUid
    };

    groups.set(groupId, newGroup);

    for (const [sId, uProfile] of users.entries()) {
      if (members.includes(uProfile.uid)) {
        const memberSocket = io.sockets.sockets.get(sId);
        if (memberSocket) memberSocket.join(groupId);
      }
    }

    io.to(groupId).emit('group-created', newGroup);
  });

  socket.on('delete-chat', (data) => {
    if (data.isGroup) {
      const chatId = data.chatId;
      groups.delete(chatId);
      messageHistory.delete(chatId);
      io.to(chatId).emit('chat-deleted', { chatId, isGroup: true });
    } else {
      const chatId = [data.userUid, data.chatId].sort().join('_');
      messageHistory.delete(chatId);
      socket.emit('chat-deleted', { chatId: data.chatId, isGroup: false });
    }
  });

  socket.on('sync-contacts', (phones) => {
    if (!Array.isArray(phones)) return;
    const matchedContacts = [];
    const cleanPhones = phones.map(p => String(p).replace(/\D/g, ''));

    users.forEach((profile) => {
      if (profile.phone) {
        const userCleanPhone = String(profile.phone).replace(/\D/g, '');
        if (userCleanPhone && cleanPhones.includes(userCleanPhone)) {
          matchedContacts.push({
            uid: profile.uid,
            name: profile.username,
            avatar: profile.avatar,
            phone: profile.phone
          });
        }
      }
    });

    socket.emit('contacts-synced', matchedContacts);
  });

  // WebRTC Сигналинг
  socket.on('call-user', (data) => {
    const senderUid = socket.userData ? socket.userData.uid : data.senderUid;
    const senderName = socket.userData ? socket.userData.username : 'Пользователь';

    io.to(data.targetUid).emit('incoming-call', {
      fromUid: senderUid,
      fromName: senderName,
      offer: data.offer,
      isGroup: data.isGroup,
      targetUid: data.targetUid
    });
  });

  socket.on('make-answer', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    io.to(data.targetUid).emit('call-answered', {
      fromUid: fromUid,
      answer: data.answer
    });
  });

  socket.on('ice-candidate', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    io.to(data.targetUid).emit('ice-candidate', {
      fromUid: fromUid,
      candidate: data.candidate
    });
  });

  // ДОБАВЛЕНО: Обработка события смены камеры во время WebRTC звонка
  socket.on('switch-camera-offer', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (data && data.targetUid) {
      io.to(data.targetUid).emit('switch-camera-offer', {
        fromUid: fromUid,
        offer: data.offer
      });
    }
  });

  socket.on('switch-camera-answer', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (data && data.targetUid) {
      io.to(data.targetUid).emit('switch-camera-answer', {
        fromUid: fromUid,
        answer: data.answer
      });
    }
  });

  socket.on('end-call', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (data.targetUid) {
      io.to(data.targetUid).emit('call-ended', { fromUid });
    }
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
  server.listen(PORT, () => console.log(`Сервер ХРАМ запущен на порту ${PORT}`));
}).catch(error => {
  console.error('Не удалось инициализировать базу аккаунтов:', error.message);
  process.exit(1);
});
