-- ХРАМ: схема аккаунтов, групп, сообщений и локально скрытых чатов.
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  phone TEXT UNIQUE,
  username TEXT NOT NULL DEFAULT 'Путник',
  username_norm TEXT,
  password_hash TEXT,
  recovery_code_hash TEXT,
  phone_search_enabled BOOLEAN NOT NULL DEFAULT false,
  avatar TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'owner', 'test')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner
  ON users (role) WHERE role = 'owner';
CREATE UNIQUE INDEX IF NOT EXISTS users_username_norm_unique
  ON users (username_norm) WHERE username_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_phone_search
  ON users (phone) WHERE phone_search_enabled = true;

CREATE TABLE IF NOT EXISTS auth_audit (
  id BIGSERIAL PRIMARY KEY,
  actor_uid TEXT,
  action TEXT NOT NULL,
  target_uid TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_uid TEXT NOT NULL REFERENCES users(uid),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (group_id, user_uid)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  sender_uid TEXT NOT NULL REFERENCES users(uid),
  target_uid TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS messages_chat_created
  ON messages (chat_id, created_at);

CREATE TABLE IF NOT EXISTS hidden_chats (
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_uid, chat_id)
);


-- Personal rooms are private by default and only public when the owner opts in.
CREATE TABLE IF NOT EXISTS user_rooms (
  user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  room_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- Per-account chat appearance; does not alter other participants' view.
CREATE TABLE IF NOT EXISTS user_chat_preferences (
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_uid, chat_id)
);


-- Private per-account interface preferences, including voice message appearance.
CREATE TABLE IF NOT EXISTS user_preferences (
  user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- Scheduled messages are delivered by the server when their release time arrives.
CREATE TABLE IF NOT EXISTS time_capsules (
  id TEXT PRIMARY KEY,
  sender_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  target_uid TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  content TEXT NOT NULL,
  open_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'canceled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS time_capsules_due
  ON time_capsules (open_at) WHERE status = 'pending';


-- Shared checklist / idea board items scoped to a direct or group chat.
CREATE TABLE IF NOT EXISTS chat_board_items (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  creator_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  creator_name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '📌',
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  done BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_board_scope ON chat_board_items (chat_id, is_group, created_at);


-- Shared timeline entries for group and direct chats.
CREATE TABLE IF NOT EXISTS chat_chronicle (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  creator_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  creator_name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '📖',
  kind TEXT NOT NULL DEFAULT 'memory' CHECK (kind IN ('memory', 'event', 'milestone')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  event_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_chronicle_scope
  ON chat_chronicle (chat_id, is_group, event_date, created_at);


-- One-question mini quiz sessions scoped to a chat.
CREATE TABLE IF NOT EXISTS chat_games (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  host_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  question TEXT NOT NULL,
  options JSONB NOT NULL,
  answer_index INTEGER NOT NULL CHECK (answer_index BETWEEN 0 AND 3),
  scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_games_scope ON chat_games (chat_id, is_group, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS chat_games_one_active
  ON chat_games (chat_id, is_group) WHERE status = 'active';
