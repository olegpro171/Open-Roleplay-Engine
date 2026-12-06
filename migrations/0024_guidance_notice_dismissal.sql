ALTER TABLE guidance_operations ADD COLUMN notice_dismissed INTEGER NOT NULL DEFAULT 0
  CHECK (notice_dismissed = 0 OR (notice_dismissed = 1 AND status = 'updated'));
