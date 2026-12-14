const crypto = require('crypto');
const { AccessToken } = require('livekit-server-sdk');

function registerLiveKitCalls({ app, io, auth, chatStore }) {
  const calls = new Map();
  const requestWindows = new Map();
  const groupCalls = new Map();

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

  async function isGroupMember(groupId, uid) {
    if (!auth.pool) return false;
    const result = await auth.pool.query(
      'SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2',
      [groupId, uid]
    );
    return result.rowCount > 0;
  }

  async function notifyGroupMembers(groupId, eventName, payload, excludeUid = null) {
    if (!auth.pool) return;
    const result = await auth.pool.query(
      'SELECT user_uid FROM group_members WHERE group_id=$1',
      [groupId]
    );
    for (const row of result.rows) {
      const uid = String(row.user_uid || '');
      if (!uid || uid === excludeUid) continue;
      io.to(uid).emit(eventName, payload);
    }
  }

  async function makeGroupToken(uid, call) {
    const accessToken = new AccessToken(
      process.env.LIVEKIT_API_KEY,
      process.env.LIVEKIT_API_SECRET,
      { identity: uid, ttl: '1h' }
    );
    accessToken.addGrant({
      roomJoin: true,
      room: call.roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false
    });
    return accessToken.toJwt();
  }

  app.post('/api/livekit/group-calls', auth.httpAuth, async (req, res) => {
    if (!configReady()) return res.status(503).json({ error: 'Групповые звонки через сервер пока не настроены.' });
    if (!auth.pool) return res.status(503).json({ error: 'Хранилище групп временно недоступно.' });
    if (!allowRequest(req.authUser.uid)) return res.status(429).json({ error: 'Слишком много попыток. Подождите минуту.' });

    const groupId = String(req.body && req.body.groupId || '').trim();
    if (!groupId || groupId.length > 180) return res.status(400).json({ error: 'Некорректная группа.' });

    try {
      if (!(await isGroupMember(groupId, req.authUser.uid))) {
        return res.status(403).json({ error: 'Нет доступа к групповому звонку.' });
      }
      let call = groupCalls.get(groupId);
      const isNewCall = !call;
      if (!call) {
        call = {
          callId: crypto.randomUUID(),
          roomName: 'khram-group-' + crypto.randomUUID(),
          groupId,
          startedBy: req.authUser.uid,
          participants: new Set()
        };
        groupCalls.set(groupId, call);
      }
      const token = await makeGroupToken(req.authUser.uid, call);
      call.participants.add(req.authUser.uid);
      if (isNewCall) {
        // Notify each member's private socket room. Do not rely only on
        // Socket.IO group-room membership for incoming call invitations.
        await notifyGroupMembers(groupId, 'livekit-group-call-started', {
          groupId, callId: call.callId, fromUid: req.authUser.uid,
          fromName: req.authUser.username
        }, req.authUser.uid);
      }
      res.set('Cache-Control', 'no-store');
      res.status(isNewCall ? 201 : 200).json({
        callId: call.callId, groupId, url: process.env.LIVEKIT_URL, token
      });
    } catch (error) {
      console.warn('Не удалось начать групповой LiveKit-звонок:', error.message);
      res.status(500).json({ error: 'Не удалось подготовить групповой звонок.' });
    }
  });

  app.post('/api/livekit/group-token', auth.httpAuth, async (req, res) => {
    if (!configReady()) return res.status(503).json({ error: 'Групповые звонки через сервер пока не настроены.' });
    const groupId = String(req.body && req.body.groupId || '').trim();
    const callId = String(req.body && req.body.callId || '').trim();
    if (!groupId || !callId || groupId.length > 180) return res.status(400).json({ error: 'Некорректный групповой звонок.' });
    try {
      if (!(await isGroupMember(groupId, req.authUser.uid))) {
        return res.status(403).json({ error: 'Нет доступа к этой группе.' });
      }
      const call = groupCalls.get(groupId);
      if (!call || call.callId !== callId) return res.status(409).json({ error: 'Групповой звонок уже завершён.' });
      const token = await makeGroupToken(req.authUser.uid, call);
      call.participants.add(req.authUser.uid);
      res.set('Cache-Control', 'no-store');
      res.json({ callId, groupId, url: process.env.LIVEKIT_URL, token });
    } catch (error) {
      console.warn('Не удалось выдать токен группового LiveKit-звонка:', error.message);
      res.status(500).json({ error: 'Не удалось подключиться к групповому звонку.' });
    }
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
    socket.on('livekit-group-call-leave', data => {
      if (!socket.authUser || !data || typeof data.groupId !== 'string') return;
      const groupId = data.groupId;
      const call = groupCalls.get(groupId);
      if (!call || !call.participants.delete(socket.authUser.uid)) return;
      socket.to(groupId).emit('livekit-group-call-peer-left', {
        groupId, callId: call.callId, uid: socket.authUser.uid
      });
      if (call.participants.size === 0) {
        groupCalls.delete(groupId);
        io.to(groupId).emit('livekit-group-call-ended', { groupId, callId: call.callId });
      }
    });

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

    socket.on('disconnect', () => {
      if (!socket.authUser) return;
      for (const [groupId, call] of groupCalls) {
        if (!call.participants.delete(socket.authUser.uid)) continue;
        socket.to(groupId).emit('livekit-group-call-peer-left', {
          groupId, callId: call.callId, uid: socket.authUser.uid
        });
        if (call.participants.size === 0) {
          groupCalls.delete(groupId);
          io.to(groupId).emit('livekit-group-call-ended', { groupId, callId: call.callId });
        }
      }
    });
  });
}

module.exports = { registerLiveKitCalls };
