const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const crypto = require('crypto');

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
    const ext = path.extname(file.originalname).toLowerCase().slice(0, 12) || '.bin';
    cb(null, 'file-' + crypto.randomUUID() + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 50 * 1024 * 1024, files: 1 } // До 50 МБ на один файл
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ limit: '1mb', extended: true }));

app.get('/health', (_req, res) => res.json({ ok: true, service: 'khram' }));

app.get('/api/ice-config', (_req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];
  const turnUrls = (process.env.TURN_URLS || process.env.TURN_URL || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  if (turnUrls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({
      urls: turnUrls,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL
    });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ iceServers, turnConfigured: iceServers.length > 2 });
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(uploadDir));

// Маршрут для загрузки тяжелых файлов, фото и кружочков
app.post('/upload', (req, res, next) => {
  upload.single('file')(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: error.message || 'Ошибка загрузки файла' });
    }
    next();
  });
}, (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Файл не загружен' });
  }
  const fileUrl = '/uploads/' + req.file.filename;
  res.json({ url: fileUrl, fileName: req.file.originalname, fileType: req.file.mimetype });
});

const io = new Server(server, {
  maxHttpBufferSize: 1e6, // Сигналинг и сообщения, не передача самих файлов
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

const BOT_UID = 'bot-assistant';

io.on('connection', (socket) => {

  socket.on('register', (profile) => {
    if (!profile || typeof profile.uid !== 'string' || profile.uid.length < 1 || profile.uid.length > 80) return;
    const safeProfile = {
      uid: profile.uid,
      username: String(profile.username || 'Путник').slice(0, 40),
      avatar: typeof profile.avatar === 'string' ? profile.avatar.slice(0, 500000) : '',
      phone: String(profile.phone || '').slice(0, 30)
    };
    socket.userData = safeProfile;
    users.set(socket.id, safeProfile);
    socket.join(safeProfile.uid);

    groups.forEach((group, groupId) => {
      if (group.members && group.members.includes(safeProfile.uid)) {
        socket.join(groupId);
      }
    });

    broadcastOnlineUsers();
  });

  socket.on('chat message', (msg) => {
    if (!socket.userData || !msg || typeof msg.targetUid !== 'string' || msg.targetUid.length > 100) return;
    msg.senderUid = socket.userData.uid;
    msg.senderName = socket.userData.username;
    if (msg.isGroup) {
      const group = groups.get(msg.targetUid);
      if (!group || !group.members.includes(socket.userData.uid)) return;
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

      setTimeout(() => {
        const botReply = {
          id: 'bot-msg-' + Date.now(),
          senderUid: BOT_UID,
          senderName: 'ИИ Помощник 🤖',
          targetUid: msg.senderUid,
          isGroup: false,
          type: 'text',
          content: generateBotResponse(msg.content),
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };
        history.push(botReply);
        io.to(msg.senderUid).emit('chat message', botReply);
      }, 500);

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
    if (!socket.userData || !data || !data.msgId || !data.targetUid) return;
    data.senderUid = socket.userData.uid;
    const chatId = data.isGroup ? data.targetUid : [data.senderUid, data.targetUid].sort().join('_');
    const history = messageHistory.get(chatId) || [];
    const msg = history.find(m => m.id === data.msgId);
    if (msg && msg.senderUid === socket.userData.uid && typeof data.newContent === 'string' && data.newContent.length <= 10000) {
      msg.content = data.newContent;
      msg.edited = true;
    } else {
      return;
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
    if (!socket.userData || !data || !data.msgId || !data.targetUid) return;
    data.senderUid = socket.userData.uid;
    const chatId = data.isGroup ? data.targetUid : [data.senderUid, data.targetUid].sort().join('_');
    if (messageHistory.has(chatId)) {
      const existing = messageHistory.get(chatId);
      const target = existing.find(m => m.id === data.msgId);
      if (!target || target.senderUid !== socket.userData.uid) return;
      messageHistory.set(chatId, existing.filter(m => m.id !== data.msgId));
    } else return;

    const payload = { msgId: data.msgId };
    if (data.isGroup) {
      io.to(data.targetUid).emit('message-deleted', payload);
    } else {
      io.to(data.targetUid).emit('message-deleted', payload);
      io.to(data.senderUid).emit('message-deleted', payload);
    }
  });

  socket.on('get-chat-history', (data) => {
    if (!socket.userData || !data || !data.targetUid) return;
    data.myUid = socket.userData.uid;
    if (data.isGroup) {
      const group = groups.get(data.targetUid);
      if (!group || !group.members.includes(socket.userData.uid)) return;
    }
    const chatId = data.isGroup ? data.targetUid : (
      [data.myUid, data.targetUid].sort().join('_')
    );
    const history = messageHistory.get(chatId) || [];
    socket.emit('chat-history', { chatId, targetUid: data.targetUid, history });
  });

  socket.on('create-group', (groupData) => {
    if (!socket.userData || !groupData || !Array.isArray(groupData.members)) return;
    const ownerUid = socket.userData.uid;
    const groupId = 'group-' + crypto.randomUUID().slice(0, 12);
    const members = Array.from(new Set([...groupData.members.filter(uid => typeof uid === 'string' && uid.length <= 80), ownerUid])).slice(0, 100);

    const newGroup = {
      id: groupId,
      name: groupData.name || 'Новая группа',
      members: members,
      ownerUid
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
    if (!socket.userData || !data || typeof data.targetUid !== 'string' || !data.offer) return;
    const senderUid = socket.userData.uid;
    const senderName = socket.userData.username;

    io.to(data.targetUid).emit('incoming-call', {
      fromUid: senderUid,
      fromName: senderName,
      offer: data.offer,
      isGroup: data.isGroup,
      targetUid: data.targetUid
    });
  });

  socket.on('make-answer', (data) => {
    if (!socket.userData || !data || typeof data.targetUid !== 'string' || !data.answer) return;
    const fromUid = socket.userData.uid;
    io.to(data.targetUid).emit('call-answered', {
      fromUid: fromUid,
      answer: data.answer
    });
  });

  socket.on('ice-candidate', (data) => {
    if (!socket.userData || !data || typeof data.targetUid !== 'string' || !data.candidate) return;
    const fromUid = socket.userData.uid;
    io.to(data.targetUid).emit('ice-candidate', {
      fromUid: fromUid,
      candidate: data.candidate
    });
  });

  // ДОБАВЛЕНО: Обработка события смены камеры во время WebRTC звонка
  socket.on('switch-camera-offer', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (socket.userData && data && data.targetUid && data.offer) {
      io.to(data.targetUid).emit('switch-camera-offer', {
        fromUid: fromUid,
        offer: data.offer
      });
    }
  });

  socket.on('switch-camera-answer', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (socket.userData && data && data.targetUid && data.answer) {
      io.to(data.targetUid).emit('switch-camera-answer', {
        fromUid: fromUid,
        answer: data.answer
      });
    }
  });

  socket.on('end-call', (data) => {
    const fromUid = socket.userData ? socket.userData.uid : '';
    if (socket.userData && data && data.targetUid) {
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

function generateBotResponse(text) {
  const lower = (text || '').toLowerCase();
  if (lower.includes('привет') || lower.includes('здравствуй')) return 'Приветствую! Чем могу помочь в мессенджере Храм?';
  if (lower.includes('как дела')) return 'Всё отлично, работаю 24/7!';
  return `Вы написали: "${text}". Я ИИ Помощник!`;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер ХРАМ запущен на порту ${PORT}`);
});
