const crypto = require('crypto');
const { AccessToken } = require('livekit-server-sdk');

function registerLiveKitCalls({ app, io, auth, chatStore }) {
  const calls = new Map();
  const requestWindows = new Map();

  function configReady() {
    return Boolean(
      String(process.env.LIVEKIT_URL || '').startsWith('wss://') &&
      process.env.LIVEKIT_API_KEY &&
      process.env.LIVEKIT_API_SECRET
    );
  }

  function allowRequest(uid) {
    const now = Date.now();
    const previous = requestWindows.get(uid);
    if (!previous || now - previous.startedAt >= 60000) {
      requestWindows.set(uid, { startedAt: now, count: 1 });
      return true;
    }
    previous.count += 1;
    return previous.count <= 5;
  }

  function removeCall(callId, reason, notify = true) {
    const call = calls.get(callId);
    if (!call) return null;
    clearTimeout(call.timer);
    calls.delete(callId);
    if (notify) {
      const otherUid = reason === 'declined'
        ? call.caller.uid
        : (call.caller.uid === reason ? call.targetUid : call.caller.uid);
      if (otherUid) io.to(otherUid).emit('livekit-call-ended', { callId, reason: reason === 'declined' ? 'declined' : 'ended' });
    }
    return call;
  }

  app.get('/api/livekit/config', auth.httpAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      enabled: configReady(),
      url: configReady() ? process.env.LIVEKIT_URL : ''
    });
  });

  app.post('/api/livekit/calls', auth.httpAuth, async (req, res) => {
    if (!configReady()) return res.status(503).json({ error: 'Звонки через сервер пока не настроены.' });
    if (!chatStore) return res.status(503).json({ error: 'Хранилище звонков временно недоступно.' });
    if (!allowRequest(req.authUser.uid)) return res.status(429).json({ error: 'Слишком много попыток. Подождите минуту.' });

    const targetUid = String(req.body && req.body.targetUid || '').trim();
    if (!targetUid || targetUid === req.authUser.uid || targetUid.length > 180) {
      return res.status(400).json({ error: 'Некорректный собеседник.' });
    }

    try {
      if (!(await chatStore.canSignalTarget(req.authUser, targetUid))) {
        return res.status(403).json({ error: 'Нельзя позвонить этому пользователю.' });
      }
      const callId = crypto.randomUUID();
      const call = {
        callId,
        roomName: 'khram-' + callId,
        caller: { uid: req.authUser.uid, username: req.authUser.username },
        targetUid,
        status: 'ringing',
        timer: null
      };
      call.timer = setTimeout(async () => {
        if (calls.get(callId) !== call) return;
        calls.delete(callId);
        try {
          const missed = await chatStore.saveMessage(call.caller, {
            id: 'call-log-' + crypto.randomUUID(),
            targetUid,
            isGroup: false,
            type: 'call_event',
            callStatus: 'missed',
            callId,
            content: 'Пропущенный звонок',
            timestamp: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
          });
          io.to(targetUid).emit('chat message', missed.message);
          io.to(call.caller.uid).emit('chat message', missed.message);
        } catch (error) {
          console.warn('Не удалось сохранить пропущенный LiveKit-звонок:', error.message);
        }
        io.to(call.caller.uid).emit('livekit-call-timeout', { callId, targetUid });
        io.to(targetUid).emit('livekit-call-timeout', { callId, fromUid: call.caller.uid });
      }, 80000);
      if (typeof call.timer.unref === 'function') call.timer.unref();
      calls.set(callId, call);
      io.to(targetUid).emit('livekit-incoming-call', {
        callId,
        fromUid: call.caller.uid,
        fromName: call.caller.username
      });
      res.set('Cache-Control', 'no-store');
      res.status(201).json({ callId, status: 'ringing' });
    } catch (error) {
      console.warn('Не удалось начать LiveKit-звонок:', error.message);
      res.status(500).json({ error: 'Не удалось отправить приглашение на звонок.' });
    }
  });

  app.post('/api/livekit/token', auth.httpAuth, async (req, res) => {
    if (!configReady()) return res.status(503).json({ error: 'Звонки через сервер пока не настроены.' });
    const callId = String(req.body && req.body.callId || '');
    const call = calls.get(callId);
    if (!call || call.status !== 'accepted') return res.status(409).json({ error: 'Звонок ещё не принят или уже завершён.' });
    if (req.authUser.uid !== call.caller.uid && req.authUser.uid !== call.targetUid) {
      return res.status(403).json({ error: 'Нет доступа к этому звонку.' });
    }

    try {
      const accessToken = new AccessToken(
        process.env.LIVEKIT_API_KEY,
        process.env.LIVEKIT_API_SECRET,
        { identity: req.authUser.uid, ttl: '1h' }
      );
      accessToken.addGrant({
        roomJoin: true,
        room: call.roomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false
      });
      const token = await accessToken.toJwt();
      res.set('Cache-Control', 'no-store');
      res.json({ url: process.env.LIVEKIT_URL, token, callId });
    } catch (error) {
      console.error('Не удалось выдать LiveKit-токен:', error.message);
      res.status(500).json({ error: 'Не удалось подготовить защищённое подключение.' });
    }
  });

  io.on('connection', socket => {
    socket.on('livekit-call-accept', data => {
      if (!socket.authUser || !data || typeof data.callId !== 'string') return;
      const call = calls.get(data.callId);
      if (!call || call.targetUid !== socket.authUser.uid || call.status !== 'ringing') return;
      clearTimeout(call.timer);
      call.timer = null;
      call.status = 'accepted';
      io.to(call.caller.uid).emit('livekit-call-accepted', { callId: call.callId, fromUid: socket.authUser.uid });
      socket.emit('livekit-call-accepted', { callId: call.callId, fromUid: call.caller.uid });
    });

    socket.on('livekit-call-decline', data => {
      if (!socket.authUser || !data || typeof data.callId !== 'string') return;
      const call = calls.get(data.callId);
      if (!call || call.targetUid !== socket.authUser.uid) return;
      removeCall(data.callId, 'declined');
    });

    socket.on('livekit-call-end', data => {
      if (!socket.authUser || !data || typeof data.callId !== 'string') return;
      const call = calls.get(data.callId);
      if (!call || (call.caller.uid !== socket.authUser.uid && call.targetUid !== socket.authUser.uid)) return;
      const otherUid = call.caller.uid === socket.authUser.uid ? call.targetUid : call.caller.uid;
      clearTimeout(call.timer);
      calls.delete(data.callId);
      io.to(otherUid).emit('livekit-call-ended', { callId: data.callId, reason: 'ended' });
    });
  });
}

module.exports = { registerLiveKitCalls };
