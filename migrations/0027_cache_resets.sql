CREATE TABLE cache_resets (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  revision INTEGER NOT NULL
);

-- Backfill just the chosen estimate from locally indexed schema 26 attempts.
-- Opening Connection statistics never needs to load historical prompts.
UPDATE cache_events AS event SET facts=json_set(facts, '$.predicted', (
  SELECT CASE WHEN json_extract(candidate, '$.fits') = 1
    THEN json_extract(candidate, '$.cachedTokens') END
  FROM (
    SELECT json_extract(request, '$.cacheForecast.candidates[' ||
      json_extract(request, '$.cacheForecast.chosen') || ']') AS candidate
    FROM generations WHERE id=event.attempt_id AND chat_id=event.chat_id
  )
))
WHERE source='generation' AND finished IS NOT NULL AND json_type(facts,'$.observation')='object';
