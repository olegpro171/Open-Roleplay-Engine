-- Foreign-key lookups during cascading deletes must stay local to the parent.
CREATE INDEX generations_turn ON generations(turn_id);
CREATE INDEX response_variants_generation ON response_variants(generation_id);
CREATE INDEX suggestion_sessions_generation ON composer_suggestion_sessions(generation_id);
CREATE INDEX lore_states_book ON lore_states(book_id, chat_id);
DROP INDEX cache_events_branch;
CREATE INDEX cache_events_branch ON cache_events(chat_id, connection_id, sequence);

-- Operator waits start with the operation ID, before the branch is known.
CREATE INDEX guidance_operation_id ON guidance_operations(id);
-- Include the job ID so paging through step history doesn't read each job's JSON.
CREATE INDEX context_jobs_status ON context_jobs(chat_id, json_extract(data, '$.status'), id);

-- Cleanup marks every matching result, including steps without a request.
DROP INDEX context_step_source_request;
CREATE INDEX context_step_result ON context_steps(json_extract(data, '$.result.id'), json_extract(data, '$.result.revision'));

-- Match the inspector's sort keys, including the fallback for older generations.
CREATE INDEX generation_request_history ON generations(chat_id, coalesce(json_extract(request, '$.recordedAt'), created_at));
CREATE INDEX guidance_request_history ON guidance_operations(chat_id, json_extract(request, '$.recordedAt'))
  WHERE request IS NOT NULL;
CREATE INDEX context_step_request_history ON context_steps(job_id, json_extract(data, '$.createdAt'))
  WHERE json_type(data, '$.request') = 'object';
