const crypto = require('crypto');

function createChatStore(pool, objectStorage = null) {
  if (!pool) throw new Error('Для постоянного хранения нужна PostgreSQL.');
  const directChatId = (a, b) => [String(a), String(b)].sort().join('_');

  async function saveMessage(actor, message) {
    if (!actor || !message) throw new Error('Не удалось определить отправителя.');
    const isGroup = Boolean(message.isGroup);
    const targetUid = String(message.targetUid || '');
    if (!targetUid || targetUid.length > 180) throw new Error('Некорректный получатель.');
    if (typeof message.content !== 'string' || message.content.length > 100000) throw new Error('Сообщение слишком большое.');
    if (isGroup) {
      const membership = await pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [targetUid, actor.uid]);
      if (!membership.rowCount) throw new Error('Вы не состоите в этой группе.');
    } else if (targetUid !== 'bot-assistant') {
      const recipient = await pool.query('SELECT 1 FROM users WHERE uid=$1', [targetUid]);
      if (!recipient.rowCount) throw new Error('Получатель не найден.');
    }
    const chatId = isGroup ? targetUid : directChatId(actor.uid, targetUid);
    const payload = {
      ...message,
      id: String(message.id || ('msg-' + crypto.randomUUID())).slice(0, 180),
      senderUid: actor.uid,
      senderName: actor.username,
      targetUid,
      isGroup,
      status: message.type === 'call_event' ? undefined : (message.status || 'sent'),
      timestamp: typeof message.timestamp === 'string' ? message.timestamp.slice(0, 8) : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      sentAt: new Date().toISOString()
    };
    if (payload.storageKey) {
      if (!objectStorage || !/^uploads\/[a-f0-9-]+[.a-z0-9]*$/i.test(payload.storageKey)) throw new Error('Файл не привязан к постоянному хранилищу.');
      payload.content = await objectStorage.signedUrl(payload.storageKey);
    }
    const result = await pool.query(
      'INSERT INTO messages (id,chat_id,sender_uid,target_uid,is_group,payload) VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (id) DO NOTHING RETURNING payload',
      [payload.id, chatId, actor.uid, targetUid, isGroup, JSON.stringify(payload)]
    );
    if (!result.rowCount) throw new Error('Сообщение с таким идентификатором уже существует.');
    await pool.query('DELETE FROM hidden_chats WHERE user_uid = ANY($1::text[]) AND chat_id=$2', [[actor.uid, ...(isGroup ? [] : [targetUid])], chatId]);
    return { chatId, message: payload };
  }

  async function updateMessageStatus(actor, data, status) {
    if (!actor || !data || !data.msgId || !data.targetUid || !['delivered', 'read'].includes(status)) return null;
    if (data.isGroup) return null;
    const chatId = directChatId(actor.uid, String(data.targetUid));
    const result = await pool.query(
      "UPDATE messages SET payload=jsonb_set(payload, '{status}', to_jsonb(CASE WHEN $1='read' OR payload->>'status'='read' THEN 'read' ELSE 'delivered' END), true) WHERE id=$2 AND chat_id=$3 AND sender_uid=$4 AND target_uid=$5 RETURNING id, sender_uid, payload",
      [status, String(data.msgId), chatId, String(data.targetUid), actor.uid]
    );
    if (!result.rowCount) return null;
    return { id: result.rows[0].id, senderUid: result.rows[0].sender_uid, status: result.rows[0].payload.status };
  }

  async function saveBotReply(actor, reply) {
    const chatId = directChatId(actor.uid, 'bot-assistant');
    await pool.query(
      'INSERT INTO messages (id,chat_id,sender_uid,target_uid,is_group,payload) VALUES ($1,$2,$3,$4,false,$5::jsonb) ON CONFLICT (id) DO NOTHING',
      [reply.id, chatId, actor.uid, actor.uid, JSON.stringify(reply)]
    );
  }

  async function getHistory(actor, targetUid, isGroup) {
    if (!actor || !targetUid) throw new Error('Не удалось определить чат.');
    let chatId;
    if (isGroup) {
      const membership = await pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [targetUid, actor.uid]);
      if (!membership.rowCount) throw new Error('У вас нет доступа к этой группе.');
      chatId = targetUid;
    } else {
      if (targetUid !== 'bot-assistant') {
        const recipient = await pool.query('SELECT 1 FROM users WHERE uid=$1', [targetUid]);
        if (!recipient.rowCount) throw new Error('Пользователь не найден.');
      }
      chatId = directChatId(actor.uid, targetUid);
      const hidden = await pool.query('SELECT 1 FROM hidden_chats WHERE user_uid=$1 AND chat_id=$2', [actor.uid, chatId]);
      if (hidden.rowCount) return [];
    }
    const result = await pool.query('SELECT payload, created_at FROM messages WHERE chat_id=$1 ORDER BY created_at ASC LIMIT 500', [chatId]);
    const messages = result.rows.map(row => ({
      ...row.payload,
      sentAt: row.payload.sentAt || (row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString())
    }));
    if (objectStorage) {
      for (const message of messages) {
        if (message && message.storageKey) {
          try { message.content = await objectStorage.signedUrl(message.storageKey); }
          catch { message.content = ''; message.fileUnavailable = true; }
        }
      }
    }
    return messages;
  }

  async function editMessage(actor, data) {
    if (!actor || !data || !data.msgId || !data.targetUid || typeof data.newContent !== 'string' || data.newContent.length > 100000) return null;
    const chatId = data.isGroup ? String(data.targetUid) : directChatId(actor.uid, data.targetUid);
    if (data.isGroup) {
      const membership = await pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [chatId, actor.uid]);
      if (!membership.rowCount) return null;
    }
    const result = await pool.query(
      "UPDATE messages SET payload=jsonb_set(payload, '{content}', to_jsonb($1::text), true) || jsonb_build_object('edited', true), edited_at=NOW() WHERE id=$2 AND chat_id=$3 AND sender_uid=$4 RETURNING id",
      [data.newContent, data.msgId, chatId, actor.uid]
    );
    return result.rowCount > 0 ? chatId : null;
  }

  async function deleteMessage(actor, data) {
    if (!actor || !data || !data.msgId || !data.targetUid) return null;
    const chatId = data.isGroup ? String(data.targetUid) : directChatId(actor.uid, data.targetUid);
    if (data.isGroup) {
      const membership = await pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND user_uid=$2', [chatId, actor.uid]);
      if (!membership.rowCount) return null;
    }
    const result = await pool.query('DELETE FROM messages WHERE id=$1 AND chat_id=$2 AND sender_uid=$3 RETURNING id', [data.msgId, chatId, actor.uid]);
    return result.rowCount > 0 ? chatId : null;
  }

  function normalizeGroupSettings(value) {
    const input = value && typeof value === 'object' ? value : {};
    const permission = (key, fallback) => ['admins', 'all'].includes(input[key]) ? input[key] : fallback;
    return { photo: permission('photo', 'admins'), info: permission('info', 'admins'), addMembers: permission('addMembers', 'admins') };
  }

  async function createGroup(actor, data) {
    if (!actor) throw new Error('Требуется авторизация.');
    const name = String(data && data.name || 'Новая группа').trim().slice(0, 80) || 'Новая группа';
    const avatar = String(data && data.avatar || '');
    if (avatar.length > 250000 || (avatar && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar))) throw new Error('Недопустимый формат фотографии группы.');
    const settings = normalizeGroupSettings(data && data.settings);
    const requested = Array.isArray(data && data.members) ? data.members.map(String) : [];
    const members = Array.from(new Set([...requested, actor.uid])).slice(0, 100);
    const found = await pool.query('SELECT uid FROM users WHERE uid = ANY($1::text[])', [members]);
    if (found.rowCount !== members.length) throw new Error('В списке есть неизвестный пользователь.');
    const groupId = 'group-' + crypto.randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO chat_groups (id,name,owner_uid,avatar,settings) VALUES ($1,$2,$3,$4,$5::jsonb)', [groupId, name, actor.uid, avatar, JSON.stringify(settings)]);
      for (const uid of members) await client.query('INSERT INTO group_members (group_id,user_uid,role) VALUES ($1,$2,$3)', [groupId, uid, uid === actor.uid ? 'owner' : 'member']);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    return { id: groupId, name, avatar, settings, members, ownerUid: actor.uid, myRole: 'owner' };
  }

  async function getGroupDetails(actor, groupId) {
    const groupResult = await pool.query(
      'SELECT g.id,g.name,g.owner_uid,g.avatar,g.settings,gm.role AS my_role FROM chat_groups g JOIN group_members gm ON gm.group_id=g.id AND gm.user_uid=$2 WHERE g.id=$1',
      [String(groupId), actor.uid]
    );
    if (!groupResult.rowCount) throw new Error('Группа не найдена или у вас нет доступа.');
    const group = groupResult.rows[0];
    const memberResult = await pool.query(
      'SELECT u.uid,u.username AS name,u.avatar,gm.role FROM group_members gm JOIN users u ON u.uid=gm.user_uid WHERE gm.group_id=$1 ORDER BY CASE gm.role WHEN \'owner\' THEN 0 WHEN \'admin\' THEN 1 ELSE 2 END,u.username',
      [group.id]
    );
    return { id: group.id, name: group.name, ownerUid: group.owner_uid, avatar: group.avatar || '', settings: normalizeGroupSettings(group.settings), myRole: group.my_role, members: memberResult.rows };
  }

  async function addGroupMembers(actor, groupId, memberUids) {
    const details = await getGroupDetails(actor, groupId);
    if (!['owner', 'admin'].includes(details.myRole) && details.settings.addMembers !== 'all') throw new Error('Добавлять участников могут только администраторы.');
    const ids = [...new Set((Array.isArray(memberUids) ? memberUids : []).map(String).filter(uid => uid && uid !== actor.uid))].slice(0, 100);
    if (!ids.length) return details;
    const found = await pool.query('SELECT uid FROM users WHERE uid=ANY($1::text[])', [ids]);
    if (found.rowCount !== ids.length) throw new Error('Некоторые пользователи не найдены.');
    await pool.query('INSERT INTO group_members (group_id,user_uid,role) SELECT $1,uid,\'member\' FROM users WHERE uid=ANY($2::text[]) ON CONFLICT (group_id,user_uid) DO NOTHING', [groupId, ids]);
    return getGroupDetails(actor, groupId);
  }

  async function removeGroupMember(actor, groupId, memberUid) {
    const details = await getGroupDetails(actor, groupId);
    const target = details.members.find(member => member.uid === String(memberUid));
    if (!target) throw new Error('Участник не найден.');
    if (target.role === 'owner') throw new Error('Владельца группы нельзя удалить.');
    const actorRole = details.myRole;
    if (actorRole === 'owner') {
      // Владелец может удалять администраторов и обычных участников.
    } else if (actorRole === 'admin' && target.role === 'member') {
      // Администратор может удалять только обычных участников.
    } else {
      throw new Error('Недостаточно прав для удаления этого участника.');
    }
    await pool.query('DELETE FROM group_members WHERE group_id=$1 AND user_uid=$2', [groupId, String(memberUid)]);
    return getGroupDetails(actor, groupId);
  }

  async function setGroupAdmin(actor, groupId, memberUid, isAdmin) {
    const details = await getGroupDetails(actor, groupId);
    if (details.myRole !== 'owner') throw new Error('Назначать администраторов может только владелец.');
    const target = details.members.find(member => member.uid === String(memberUid));
    if (!target || target.role === 'owner') throw new Error('Нельзя изменить роль этого участника.');
    await pool.query('UPDATE group_members SET role=$1 WHERE group_id=$2 AND user_uid=$3', [isAdmin ? 'admin' : 'member', groupId, String(memberUid)]);
    return getGroupDetails(actor, groupId);
  }

  async function updateGroup(actor, groupId, data) {
    const details = await getGroupDetails(actor, groupId);
    const input = data && typeof data === 'object' ? data : {};
    const next = {};
    if (Object.prototype.hasOwnProperty.call(input, 'avatar')) {
      if (!['owner', 'admin'].includes(details.myRole) && details.settings.photo !== 'all') throw new Error('Менять фотографию группы могут только администраторы.');
      const avatar = String(input.avatar || '');
      if (avatar.length > 250000 || (avatar && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar))) throw new Error('Недопустимый формат фотографии группы.');
      next.avatar = avatar;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'name')) {
      if (!['owner', 'admin'].includes(details.myRole) && details.settings.info !== 'all') throw new Error('Менять название группы могут только администраторы.');
      next.name = String(input.name || '').trim().slice(0, 80);
      if (!next.name) throw new Error('Название группы не может быть пустым.');
    }
    if (Object.prototype.hasOwnProperty.call(input, 'settings')) {
      if (details.myRole !== 'owner') throw new Error('Настройки прав группы может менять только владелец.');
      next.settings = normalizeGroupSettings(input.settings);
    }
    if (Object.keys(next).length) {
      const sets = [], values = [groupId]; let n = 2;
      if (Object.prototype.hasOwnProperty.call(next, 'name')) { sets.push('name=

  async function canSignalTarget(actor, targetUid) {
    if (!actor || !targetUid || typeof targetUid !== 'string' || targetUid.length > 180 || targetUid === actor.uid) return false;
    const result = await pool.query('SELECT 1 FROM users WHERE uid=$1 LIMIT 1', [targetUid]);
    return result.rowCount > 0;
  }

  async function getGroups(actor) {
    const result = await pool.query(
      'SELECT g.id,g.name,g.owner_uid,g.avatar,g.settings,ARRAY_AGG(gm.user_uid ORDER BY gm.user_uid) AS members,MAX(CASE WHEN gm.user_uid=$1 THEN gm.role END) AS my_role FROM chat_groups g JOIN group_members gm ON gm.group_id=g.id WHERE EXISTS (SELECT 1 FROM group_members mine WHERE mine.group_id=g.id AND mine.user_uid=$1) GROUP BY g.id ORDER BY g.created_at DESC',
      [actor.uid]
    );
    return result.rows.map(row => ({ id: row.id, name: row.name, avatar: row.avatar || '', settings: normalizeGroupSettings(row.settings), ownerUid: row.owner_uid, myRole: row.my_role, members: row.members || [] }));
  }

  async function deleteGroup(actor, groupId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('DELETE FROM chat_groups WHERE id=$1 AND owner_uid=$2 RETURNING id', [groupId, actor.uid]);
      if (result.rowCount) await client.query('DELETE FROM messages WHERE chat_id=$1', [groupId]);
      await client.query('COMMIT');
      return result.rowCount > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function getContacts(actor) {
    if (!actor || !actor.uid) return [];
    const result = await pool.query(
      'WITH peer_ids AS (' +
      ' SELECT contact_uid AS peer_uid FROM user_contacts WHERE user_uid=$1' +
      ' UNION SELECT CASE WHEN sender_uid=$1 THEN target_uid ELSE sender_uid END AS peer_uid' +
      ' FROM messages WHERE is_group=false AND ((sender_uid=$1 AND target_uid<>$1 AND target_uid<>\'bot-assistant\') OR (target_uid=$1 AND sender_uid<>$1 AND sender_uid<>\'bot-assistant\'))' +
      ') SELECT u.uid,u.username AS name,u.avatar FROM peer_ids p JOIN users u ON u.uid=p.peer_uid' +
      ' LEFT JOIN hidden_chats h ON h.user_uid=$1 AND h.chat_id=LEAST($1,p.peer_uid)||\'_\'||GREATEST($1,p.peer_uid)' +
      ' WHERE p.peer_uid<>$1 AND h.chat_id IS NULL ORDER BY u.username',
      [actor.uid]
    );
    return result.rows;
  }

  async function addContacts(actor, contactUids) {
    if (!actor || !Array.isArray(contactUids)) return [];
    const ids = [...new Set(contactUids.map(value => String(value || '').trim()).filter(value => value && value !== actor.uid && value.length <= 180))].slice(0, 500);
    if (ids.length) {
      await pool.query(
        'INSERT INTO user_contacts (user_uid,contact_uid) SELECT $1,uid FROM users WHERE uid=ANY($2::text[]) AND uid<>$1 ON CONFLICT (user_uid,contact_uid) DO NOTHING',
        [actor.uid, ids]
      );
      await pool.query(
        'DELETE FROM hidden_chats h USING users u WHERE h.user_uid=$1 AND u.uid=ANY($2::text[]) AND h.chat_id=LEAST($1,u.uid)||\'_\'||GREATEST($1,u.uid)',
        [actor.uid, ids]
      );
    }
    return getContacts(actor);
  }

  async function removeContact(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('DELETE FROM user_contacts WHERE user_uid=$1 AND contact_uid=$2', [actor.uid, String(otherUid)]);
  }

  async function hideDirectChat(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('INSERT INTO hidden_chats (user_uid,chat_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [actor.uid, directChatId(actor.uid, otherUid)]);
  }

  return { saveMessage, updateMessageStatus, saveBotReply, getHistory, editMessage, deleteMessage, createGroup, getGroups, getGroupDetails, addGroupMembers, removeGroupMember, setGroupAdmin, updateGroup, deleteGroup, hideDirectChat, canSignalTarget, getContacts, addContacts, removeContact };
}
module.exports = { createChatStore };
 + n++); values.push(next.name); }
      if (Object.prototype.hasOwnProperty.call(next, 'avatar')) { sets.push('avatar=

  async function canSignalTarget(actor, targetUid) {
    if (!actor || !targetUid || typeof targetUid !== 'string' || targetUid.length > 180 || targetUid === actor.uid) return false;
    const result = await pool.query('SELECT 1 FROM users WHERE uid=$1 LIMIT 1', [targetUid]);
    return result.rowCount > 0;
  }

  async function getGroups(actor) {
    const result = await pool.query(
      'SELECT g.id,g.name,g.owner_uid,ARRAY_AGG(gm.user_uid ORDER BY gm.user_uid) AS members FROM chat_groups g JOIN group_members gm ON gm.group_id=g.id WHERE EXISTS (SELECT 1 FROM group_members mine WHERE mine.group_id=g.id AND mine.user_uid=$1) GROUP BY g.id ORDER BY g.created_at DESC',
      [actor.uid]
    );
    return result.rows.map(row => ({ id: row.id, name: row.name, ownerUid: row.owner_uid, members: row.members || [] }));
  }

  async function deleteGroup(actor, groupId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('DELETE FROM chat_groups WHERE id=$1 AND owner_uid=$2 RETURNING id', [groupId, actor.uid]);
      if (result.rowCount) await client.query('DELETE FROM messages WHERE chat_id=$1', [groupId]);
      await client.query('COMMIT');
      return result.rowCount > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function getContacts(actor) {
    if (!actor || !actor.uid) return [];
    const result = await pool.query(
      'WITH peer_ids AS (' +
      ' SELECT contact_uid AS peer_uid FROM user_contacts WHERE user_uid=$1' +
      ' UNION SELECT CASE WHEN sender_uid=$1 THEN target_uid ELSE sender_uid END AS peer_uid' +
      ' FROM messages WHERE is_group=false AND ((sender_uid=$1 AND target_uid<>$1 AND target_uid<>\'bot-assistant\') OR (target_uid=$1 AND sender_uid<>$1 AND sender_uid<>\'bot-assistant\'))' +
      ') SELECT u.uid,u.username AS name,u.avatar FROM peer_ids p JOIN users u ON u.uid=p.peer_uid' +
      ' LEFT JOIN hidden_chats h ON h.user_uid=$1 AND h.chat_id=LEAST($1,p.peer_uid)||\'_\'||GREATEST($1,p.peer_uid)' +
      ' WHERE p.peer_uid<>$1 AND h.chat_id IS NULL ORDER BY u.username',
      [actor.uid]
    );
    return result.rows;
  }

  async function addContacts(actor, contactUids) {
    if (!actor || !Array.isArray(contactUids)) return [];
    const ids = [...new Set(contactUids.map(value => String(value || '').trim()).filter(value => value && value !== actor.uid && value.length <= 180))].slice(0, 500);
    if (ids.length) {
      await pool.query(
        'INSERT INTO user_contacts (user_uid,contact_uid) SELECT $1,uid FROM users WHERE uid=ANY($2::text[]) AND uid<>$1 ON CONFLICT (user_uid,contact_uid) DO NOTHING',
        [actor.uid, ids]
      );
      await pool.query(
        'DELETE FROM hidden_chats h USING users u WHERE h.user_uid=$1 AND u.uid=ANY($2::text[]) AND h.chat_id=LEAST($1,u.uid)||\'_\'||GREATEST($1,u.uid)',
        [actor.uid, ids]
      );
    }
    return getContacts(actor);
  }

  async function removeContact(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('DELETE FROM user_contacts WHERE user_uid=$1 AND contact_uid=$2', [actor.uid, String(otherUid)]);
  }

  async function hideDirectChat(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('INSERT INTO hidden_chats (user_uid,chat_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [actor.uid, directChatId(actor.uid, otherUid)]);
  }

  return { saveMessage, updateMessageStatus, saveBotReply, getHistory, editMessage, deleteMessage, createGroup, getGroups, deleteGroup, hideDirectChat, canSignalTarget, getContacts, addContacts, removeContact };
}
module.exports = { createChatStore };
 + n++); values.push(next.avatar); }
      if (Object.prototype.hasOwnProperty.call(next, 'settings')) { sets.push('settings=

  async function canSignalTarget(actor, targetUid) {
    if (!actor || !targetUid || typeof targetUid !== 'string' || targetUid.length > 180 || targetUid === actor.uid) return false;
    const result = await pool.query('SELECT 1 FROM users WHERE uid=$1 LIMIT 1', [targetUid]);
    return result.rowCount > 0;
  }

  async function getGroups(actor) {
    const result = await pool.query(
      'SELECT g.id,g.name,g.owner_uid,ARRAY_AGG(gm.user_uid ORDER BY gm.user_uid) AS members FROM chat_groups g JOIN group_members gm ON gm.group_id=g.id WHERE EXISTS (SELECT 1 FROM group_members mine WHERE mine.group_id=g.id AND mine.user_uid=$1) GROUP BY g.id ORDER BY g.created_at DESC',
      [actor.uid]
    );
    return result.rows.map(row => ({ id: row.id, name: row.name, ownerUid: row.owner_uid, members: row.members || [] }));
  }

  async function deleteGroup(actor, groupId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('DELETE FROM chat_groups WHERE id=$1 AND owner_uid=$2 RETURNING id', [groupId, actor.uid]);
      if (result.rowCount) await client.query('DELETE FROM messages WHERE chat_id=$1', [groupId]);
      await client.query('COMMIT');
      return result.rowCount > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function getContacts(actor) {
    if (!actor || !actor.uid) return [];
    const result = await pool.query(
      'WITH peer_ids AS (' +
      ' SELECT contact_uid AS peer_uid FROM user_contacts WHERE user_uid=$1' +
      ' UNION SELECT CASE WHEN sender_uid=$1 THEN target_uid ELSE sender_uid END AS peer_uid' +
      ' FROM messages WHERE is_group=false AND ((sender_uid=$1 AND target_uid<>$1 AND target_uid<>\'bot-assistant\') OR (target_uid=$1 AND sender_uid<>$1 AND sender_uid<>\'bot-assistant\'))' +
      ') SELECT u.uid,u.username AS name,u.avatar FROM peer_ids p JOIN users u ON u.uid=p.peer_uid' +
      ' LEFT JOIN hidden_chats h ON h.user_uid=$1 AND h.chat_id=LEAST($1,p.peer_uid)||\'_\'||GREATEST($1,p.peer_uid)' +
      ' WHERE p.peer_uid<>$1 AND h.chat_id IS NULL ORDER BY u.username',
      [actor.uid]
    );
    return result.rows;
  }

  async function addContacts(actor, contactUids) {
    if (!actor || !Array.isArray(contactUids)) return [];
    const ids = [...new Set(contactUids.map(value => String(value || '').trim()).filter(value => value && value !== actor.uid && value.length <= 180))].slice(0, 500);
    if (ids.length) {
      await pool.query(
        'INSERT INTO user_contacts (user_uid,contact_uid) SELECT $1,uid FROM users WHERE uid=ANY($2::text[]) AND uid<>$1 ON CONFLICT (user_uid,contact_uid) DO NOTHING',
        [actor.uid, ids]
      );
      await pool.query(
        'DELETE FROM hidden_chats h USING users u WHERE h.user_uid=$1 AND u.uid=ANY($2::text[]) AND h.chat_id=LEAST($1,u.uid)||\'_\'||GREATEST($1,u.uid)',
        [actor.uid, ids]
      );
    }
    return getContacts(actor);
  }

  async function removeContact(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('DELETE FROM user_contacts WHERE user_uid=$1 AND contact_uid=$2', [actor.uid, String(otherUid)]);
  }

  async function hideDirectChat(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('INSERT INTO hidden_chats (user_uid,chat_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [actor.uid, directChatId(actor.uid, otherUid)]);
  }

  return { saveMessage, updateMessageStatus, saveBotReply, getHistory, editMessage, deleteMessage, createGroup, getGroups, deleteGroup, hideDirectChat, canSignalTarget, getContacts, addContacts, removeContact };
}
module.exports = { createChatStore };
 + n++ + '::jsonb'); values.push(JSON.stringify(next.settings)); }
      await pool.query('UPDATE chat_groups SET ' + sets.join(',') + ' WHERE id=$1', values);
    }
    return getGroupDetails(actor, groupId);
  }

  async function canSignalTarget(actor, targetUid) {
    if (!actor || !targetUid || typeof targetUid !== 'string' || targetUid.length > 180 || targetUid === actor.uid) return false;
    const result = await pool.query('SELECT 1 FROM users WHERE uid=$1 LIMIT 1', [targetUid]);
    return result.rowCount > 0;
  }

  async function getGroups(actor) {
    const result = await pool.query(
      'SELECT g.id,g.name,g.owner_uid,ARRAY_AGG(gm.user_uid ORDER BY gm.user_uid) AS members FROM chat_groups g JOIN group_members gm ON gm.group_id=g.id WHERE EXISTS (SELECT 1 FROM group_members mine WHERE mine.group_id=g.id AND mine.user_uid=$1) GROUP BY g.id ORDER BY g.created_at DESC',
      [actor.uid]
    );
    return result.rows.map(row => ({ id: row.id, name: row.name, ownerUid: row.owner_uid, members: row.members || [] }));
  }

  async function deleteGroup(actor, groupId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('DELETE FROM chat_groups WHERE id=$1 AND owner_uid=$2 RETURNING id', [groupId, actor.uid]);
      if (result.rowCount) await client.query('DELETE FROM messages WHERE chat_id=$1', [groupId]);
      await client.query('COMMIT');
      return result.rowCount > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function getContacts(actor) {
    if (!actor || !actor.uid) return [];
    const result = await pool.query(
      'WITH peer_ids AS (' +
      ' SELECT contact_uid AS peer_uid FROM user_contacts WHERE user_uid=$1' +
      ' UNION SELECT CASE WHEN sender_uid=$1 THEN target_uid ELSE sender_uid END AS peer_uid' +
      ' FROM messages WHERE is_group=false AND ((sender_uid=$1 AND target_uid<>$1 AND target_uid<>\'bot-assistant\') OR (target_uid=$1 AND sender_uid<>$1 AND sender_uid<>\'bot-assistant\'))' +
      ') SELECT u.uid,u.username AS name,u.avatar FROM peer_ids p JOIN users u ON u.uid=p.peer_uid' +
      ' LEFT JOIN hidden_chats h ON h.user_uid=$1 AND h.chat_id=LEAST($1,p.peer_uid)||\'_\'||GREATEST($1,p.peer_uid)' +
      ' WHERE p.peer_uid<>$1 AND h.chat_id IS NULL ORDER BY u.username',
      [actor.uid]
    );
    return result.rows;
  }

  async function addContacts(actor, contactUids) {
    if (!actor || !Array.isArray(contactUids)) return [];
    const ids = [...new Set(contactUids.map(value => String(value || '').trim()).filter(value => value && value !== actor.uid && value.length <= 180))].slice(0, 500);
    if (ids.length) {
      await pool.query(
        'INSERT INTO user_contacts (user_uid,contact_uid) SELECT $1,uid FROM users WHERE uid=ANY($2::text[]) AND uid<>$1 ON CONFLICT (user_uid,contact_uid) DO NOTHING',
        [actor.uid, ids]
      );
      await pool.query(
        'DELETE FROM hidden_chats h USING users u WHERE h.user_uid=$1 AND u.uid=ANY($2::text[]) AND h.chat_id=LEAST($1,u.uid)||\'_\'||GREATEST($1,u.uid)',
        [actor.uid, ids]
      );
    }
    return getContacts(actor);
  }

  async function removeContact(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('DELETE FROM user_contacts WHERE user_uid=$1 AND contact_uid=$2', [actor.uid, String(otherUid)]);
  }

  async function hideDirectChat(actor, otherUid) {
    if (!actor || !otherUid || otherUid === actor.uid) return;
    await pool.query('INSERT INTO hidden_chats (user_uid,chat_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [actor.uid, directChatId(actor.uid, otherUid)]);
  }

  return { saveMessage, updateMessageStatus, saveBotReply, getHistory, editMessage, deleteMessage, createGroup, getGroups, deleteGroup, hideDirectChat, canSignalTarget, getContacts, addContacts, removeContact };
}
module.exports = { createChatStore };
