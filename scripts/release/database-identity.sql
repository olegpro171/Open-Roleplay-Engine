-- These tables and columns originate in schema 1 and survive every ORE migration.
-- Inspect only schema metadata. A SQLite user_version alone cannot identify its owner.
WITH required(table_name, column_name) AS (VALUES
  ('chats', 'settings'),
  ('credentials', 'api_key'),
  ('generations', 'request_id'),
  ('owners', 'hash'),
  ('runtime_owner', 'token'),
  ('turns', 'assistant_text')
)
SELECT NOT EXISTS (
  SELECT 1 FROM required
  WHERE NOT EXISTS (
    SELECT 1 FROM sqlite_schema AS object
    WHERE object.name = required.table_name AND object.type = 'table'
      AND object.sql LIKE 'CREATE TABLE %'
      AND EXISTS (
        SELECT 1 FROM pragma_table_info(object.name) WHERE name = required.column_name
      )
  )
);
