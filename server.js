const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const crypto = require('crypto');
const { createAuth } = require('./auth');
const { createLocalStorage } = require('./storage');
const { normalizeRoom } = require('./roomData');
const { normalizeChatAtmosphere } = require('./chatAtmosphere');
const { normalizeVoicePreferences } = require('./voicePreferences');
const { normalizeCapsule } = require('./timeCapsule');
const { normalizeBoardItem } = require('./boardItem');
const { normalizeChronicleEntry } = require('./chronicleEntry');
const { QUESTIONS: MINI_QUIZ_QUESTIONS, normalizeAnswer } = require('./miniGame');

const app = express();
app.set('trust proxy', 1);
let initializationPromise = null;
app.use((req, res, next) => {
  if (!initializationPromise) return next();
  initializationPromise.then(() => next()).catch((error) => {
    console.error('ХРАМ не готов к обработке запроса:', error.message);
    if (!res.headersSent) res.status(503).json({ error: 'Сервер временно запускается или не настроен.' });
  });
});
const server = http.createServer(app);

// Настройка папки для загрузки медиафайлов и кружочков
const uploadDir = process.env.VERCEL
  ? path.join('/tmp', 'khram-uploads')
  : path.join(__dirname, 'data', 'uploads');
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
  limits: { fileSize: 50 * 1024 * 1024 } // Лимит 50 МБ для стабильной загрузки с мобильных устройств
});

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '64kb', extended: true }));
app.get('/uploads/:filename', (req, res) => {
  const filename = String(req.params.filename || '');
  const token = String(req.query.token || '');
  if (process.env.VERCEL) return res.status(503).json({ error: 'Загрузка и выдача файлов будут включены после подключения постоянного хранилища.' });
  if (!fileStorage.verify(filename, token)) {
    return res.status(403).json({ error: 'Ссылка на файл недействительна или истекла.' });
  }
  const safeFilename = path.basename(filename);
  if (safeFilename !== filename) return res.sendStatus(404);
  res.sendFile(path.join(uploadDir, safeFilename), (error) => {
    if (error && !res.headersSent) res.sendStatus(error.statusCode === 404 ? 404 : 500);
  });
});

if (!process.env.VERCEL) app.use(express.static(path.join(__dirname, 'public')));

// ICE-конфигурация для WebRTC. TURN подключается через переменные окружения сервера.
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
  if (process.env.VERCEL) return res.status(503).json({ error: 'Загрузка файлов временно отключена до подключения постоянного хранилища.' });
  return auth.httpAuth(req, res, () => {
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
  });
});

const io = new Server(server, {
  maxHttpBufferSize: 2e6, // 2 MB; media files use the authenticated upload route
  pingTimeout: 120000,
  pingInterval: 25000,
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const { createChatStore } = require('./chatStore');
const auth = createAuth({ app, io });
const { createClient } = require('redis');
const { createAdapter } = require('@socket.io/redis-adapter');
let redisClients = null;

async function initializeRuntime() {
  if (process.env.VERCEL) {
    const requiredVariables = ['DATABASE_URL', 'AUTH_JWT_SECRET', 'REDIS_URL'];
    const missingVariables = requiredVariables.filter(name => !process.env[name]);
    if (missingVariables.length) {
      throw new Error('Для запуска ХРАМА на Vercel не заданы обязательные переменные: ' + missingVariables.join(', '));
    }
    if (process.env.REQUIRE_AUTH !== 'true') {
      throw new Error('На Vercel обязательно установите REQUIRE_AUTH=true.');
    }
  }
  await auth.initialize();
  if (process.env.REDIS_URL) {
    const pubClient = createClient({ url: process.env.REDIS_URL });
    const subClient = pubClient.duplicate();
    pubClient.on('error', error => console.error('Redis publisher:', error.message));
    subClient.on('error', error => console.error('Redis subscriber:', error.message));
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
    redisClients = { pubClient, subClient };
  }
}

initializationPromise = initializeRuntime();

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
  const chatId = String(req.params.chatId || '');
  if (!chatId || chatId.length > 120) return res.status(400).json({ error: 'Некорректный идентификатор чата.' });
  try {
    const result = await auth.pool.query(
      'SELECT preferences FROM user_chat_preferences WHERE user_uid=$1 AND chat_id=$2',
      [req.authUser.uid, chatId]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ preferences: result.rows[0]?.preferences || { atmosphere: 'classic' } });
  } catch (error) {
    console.error('Не удалось загрузить атмосферу чата:', error.message);
    res.status(500).json({ error: 'Не удалось загрузить оформление чата.' });
  }
});

app.put('/api/chat-preferences/:chatId', auth.httpAuth, async (req, res) => {
  const chatId = String(req.params.chatId || '');
  if (!chatId || chatId.length > 120) return res.status(400).json({ error: 'Некорректный идентификатор чата.' });
  let preferences;
  try {
    preferences = normalizeChatAtmosphere(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Некорректные настройки оформления.' });
  }
  try {
    await auth.pool.query(
      'INSERT INTO user_chat_preferences (user_uid,chat_id,preferences,updated_at) VALUES ($1,$2,$3::jsonb,NOW()) ' +
      'ON CONFLICT (user_uid,chat_id) DO UPDATE SET preferences=EXCLUDED.preferences,updated_at=NOW()',
      [req.authUser.uid, chatId, JSON.stringify(preferences)]
    );
    res.set('Cache-Control', 'no-store');
    res.json({ preferences });
  } catch (error) {
    console.error('Не удалось сохранить атмосферу чата:', error.message);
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
  }
}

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
    socket.data.profile = profile;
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
    broadcastOnlineUsers();
  });

  async function broadcastOnlineUsers() {
    try {
      const connectedSockets = await io.fetchSockets();
      const onlineUids = Array.from(new Set(
        connectedSockets.map(connectedSocket => connectedSocket.data?.profile?.uid).filter(Boolean)
      ));
      io.emit('online-users-list', onlineUids);
    } catch (error) {
      console.error('Не удалось обновить список пользователей онлайн:', error.message);
    }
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
if (process.env.VERCEL) {
  // Vercel serves this HTTP server as the application entry point; WebSocket
  // connections are pinned to an instance and coordinated through Redis.
  module.exports = server;
} else {
  initializationPromise.then(() => {
    server.listen(PORT, () => console.log(`Сервер ХРАМ запущен на порту ${PORT}`));
    const capsuleTimer = setInterval(() => {
      deliverDueCapsules().catch(error => console.error('Не удалось доставить послания во времени:', error.message));
    }, 30000);
    capsuleTimer.unref();
    deliverDueCapsules().catch(error => console.error('Не удалось доставить послания во времени:', error.message));
  }).catch(error => {
    console.error('Не удалось инициализировать сервер ХРАМ:', error.message);
    process.exit(1);
  });
  module.exports = server;
}
