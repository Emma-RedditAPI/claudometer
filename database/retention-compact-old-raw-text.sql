-- Raw text retention maintenance.
-- Purpose: reduce long-term D1 storage after summary tables are populated.
--
-- This is intentionally destructive for old raw text fields only.
-- Do not run against production without a fresh export backup and explicit approval.
--
-- Preserved fields:
-- - IDs, subreddit, created_at, score, sentiment, category, keywords, platform_id,
--   processed_at, and relationship fields.
--
-- Compacted fields after 30 days:
-- - posts.title
-- - posts.content
-- - comments.body

UPDATE posts
SET title = NULL,
    content = NULL
WHERE processed_at < datetime('now', '-30 days')
  AND (title IS NOT NULL OR content IS NOT NULL);

UPDATE comments
SET body = NULL
WHERE processed_at < datetime('now', '-30 days')
  AND body IS NOT NULL;
