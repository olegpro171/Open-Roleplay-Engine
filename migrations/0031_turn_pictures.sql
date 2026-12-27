CREATE INDEX picture_assets_digest ON picture_assets(digest);
CREATE UNIQUE INDEX response_variants_owner ON response_variants(id, turn_id);
CREATE TABLE turn_picture_refs (
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  variant_id TEXT,
  key TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES picture_assets(id),
  FOREIGN KEY(variant_id, turn_id) REFERENCES response_variants(id, turn_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX turn_picture_owner ON turn_picture_refs(turn_id, variant_id, key);
-- NULL identifies the player message and is distinct in SQLite UNIQUE constraints.
CREATE UNIQUE INDEX turn_picture_player ON turn_picture_refs(turn_id, key) WHERE variant_id IS NULL;
CREATE INDEX turn_picture_asset ON turn_picture_refs(asset_id);
