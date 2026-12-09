ALTER TABLE context_steps ADD COLUMN reasoning_text TEXT NOT NULL DEFAULT '';
ALTER TABLE guidance_operations ADD COLUMN reasoning_text TEXT NOT NULL DEFAULT '';
