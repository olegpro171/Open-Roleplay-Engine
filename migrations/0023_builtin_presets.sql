CREATE TABLE builtin_presets (
  id TEXT PRIMARY KEY NOT NULL,
  installed_version INTEGER CHECK (installed_version >= 0),
  baseline TEXT,
  CHECK (installed_version IS NOT NULL OR baseline IS NULL)
);
