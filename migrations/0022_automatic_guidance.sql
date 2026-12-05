CREATE TABLE guidance_versions (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('manual', 'edit', 'restore')),
  source INTEGER,
  session TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, version),
  CHECK ((kind = 'manual' AND source IS NULL) OR (kind != 'manual' AND source IS NOT NULL AND session IS NULL)),
  CHECK (kind != 'restore' OR (source >= 0 AND source < version)),
  CHECK (kind != 'edit' OR source > 0)
);

CREATE TABLE guidance_operations (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  source_revision INTEGER NOT NULL,
  guide_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','updated','unchanged','cancelled','failed','interrupted','stale')),
  result_version INTEGER,
  request TEXT,
  usage TEXT,
  PRIMARY KEY (chat_id, id)
);
CREATE UNIQUE INDEX one_active_guidance ON guidance_operations(chat_id) WHERE status = 'running';
CREATE INDEX guidance_chat_history ON guidance_operations(chat_id);
