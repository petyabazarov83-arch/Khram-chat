const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatStore } = require('../chatStore');

test('saveBotReply stores the bot response in the user's bot chat', async () => {
  let captured;
  const pool = {
    async query(sql, params) {
      captured = { sql, params };
      return { rowCount: 1, rows: [{ id: params[0] }] };
    }
  };
  const store = createChatStore(pool);
  const actor = { uid: 'user-123' };
  const reply = {
    id: 'bot-msg-test-1',
    senderUid: 'bot-assistant',
    senderName: 'ИИ Помощник 🤖',
    targetUid: actor.uid,
    isGroup: false,
    type: 'text',
    content: 'Тестовый ответ'
  };

  const result = await store.saveBotReply(actor, reply);

  assert.equal(result.id, reply.id);
  assert.match(captured.sql, /INSERT INTO messages/);
  assert.match(captured.sql, /RETURNING id/);
  assert.equal(captured.params[0], reply.id);
  assert.equal(captured.params[1], 'bot-assistant_user-123');
  assert.equal(captured.params[2], actor.uid);
  assert.equal(captured.params[3], actor.uid);
  assert.deepEqual(JSON.parse(captured.params[5]), reply);
});

test('saveBotReply reports when PostgreSQL did not insert the response', async () => {
  const pool = { async query() { return { rowCount: 0, rows: [] }; } };
  const store = createChatStore(pool);

  await assert.rejects(
    store.saveBotReply({ uid: 'user-123' }, {
      id: 'bot-msg-duplicate',
      content: 'Ответ'
    }),
    /не был сохранён/
  );
});

test('saveBotReply rejects incomplete replies before writing to PostgreSQL', async () => {
  let called = false;
  const pool = { async query() { called = true; return { rowCount: 1, rows: [{}] }; } };
  const store = createChatStore(pool);

  await assert.rejects(store.saveBotReply({ uid: 'user-123' }, null), /Некорректный ответ/);
  assert.equal(called, false);
});
