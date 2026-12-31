CREATE TABLE regeneration_drafts (
  chat_id TEXT PRIMARY KEY NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  target_revision INTEGER NOT NULL,
  text TEXT NOT NULL
);
