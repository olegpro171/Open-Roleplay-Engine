CREATE TABLE cache_events (
  sequence INTEGER PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  started INTEGER NOT NULL,
  finished INTEGER,
  facts TEXT
);
CREATE INDEX cache_events_connection ON cache_events(connection_id, sequence);
CREATE INDEX cache_events_branch ON cache_events(connection_id, chat_id, sequence);
