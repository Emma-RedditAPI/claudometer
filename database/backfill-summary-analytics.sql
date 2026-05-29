-- Backfill summary analytics tables from raw posts/comments.
-- This script is repeatable: it clears only derived summary tables.
-- Do not run against production until it has been tested locally and approved.

DELETE FROM summary_sentiment_daily;
DELETE FROM summary_sentiment_monthly;
DELETE FROM summary_topic_daily;
DELETE FROM summary_topic_totals;
DELETE FROM summary_keyword_daily;
DELETE FROM summary_keyword_totals;
DELETE FROM summary_processed_items;

INSERT INTO summary_sentiment_daily (
  platform_id,
  date,
  sentiment_sum,
  sentiment_weight,
  post_count,
  comment_count
)
SELECT
  platform_id,
  date,
  SUM(sentiment_sum) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  SUM(post_count) AS post_count,
  SUM(comment_count) AS comment_count
FROM (
  SELECT
    COALESCE(platform_id, 'claude') AS platform_id,
    date(processed_at) AS date,
    SUM(COALESCE(sentiment, 0.5) * 3) AS sentiment_sum,
    COUNT(*) * 3 AS sentiment_weight,
    COUNT(*) AS post_count,
    0 AS comment_count
  FROM posts
  WHERE processed_at IS NOT NULL
  GROUP BY COALESCE(platform_id, 'claude'), date(processed_at)

  UNION ALL

  SELECT
    COALESCE(platform_id, 'claude') AS platform_id,
    date(processed_at) AS date,
    SUM(COALESCE(sentiment, 0.5)) AS sentiment_sum,
    COUNT(*) AS sentiment_weight,
    0 AS post_count,
    COUNT(*) AS comment_count
  FROM comments
  WHERE processed_at IS NOT NULL
  GROUP BY COALESCE(platform_id, 'claude'), date(processed_at)
)
WHERE date IS NOT NULL
GROUP BY platform_id, date;

INSERT INTO summary_sentiment_monthly (
  platform_id,
  month,
  sentiment_sum,
  sentiment_weight,
  post_count,
  comment_count
)
SELECT
  platform_id,
  substr(date, 1, 7) AS month,
  SUM(sentiment_sum) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  SUM(post_count) AS post_count,
  SUM(comment_count) AS comment_count
FROM summary_sentiment_daily
GROUP BY platform_id, substr(date, 1, 7);

INSERT INTO summary_topic_daily (
  platform_id,
  date,
  category,
  sentiment_sum,
  sentiment_weight,
  weighted_count,
  reference_count
)
SELECT
  platform_id,
  date,
  category,
  SUM(sentiment_sum) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  SUM(weighted_count) AS weighted_count,
  SUM(reference_count) AS reference_count
FROM (
  SELECT
    COALESCE(platform_id, 'claude') AS platform_id,
    date(processed_at) AS date,
    trim(category) AS category,
    SUM(COALESCE(sentiment, 0.5) * 3) AS sentiment_sum,
    COUNT(*) * 3 AS sentiment_weight,
    COUNT(*) * 3 AS weighted_count,
    COUNT(*) AS reference_count
  FROM posts
  WHERE processed_at IS NOT NULL
    AND category IS NOT NULL
    AND trim(category) != ''
  GROUP BY COALESCE(platform_id, 'claude'), date(processed_at), trim(category)

  UNION ALL

  SELECT
    COALESCE(platform_id, 'claude') AS platform_id,
    date(processed_at) AS date,
    trim(category) AS category,
    SUM(COALESCE(sentiment, 0.5)) AS sentiment_sum,
    COUNT(*) AS sentiment_weight,
    COUNT(*) AS weighted_count,
    COUNT(*) AS reference_count
  FROM comments
  WHERE processed_at IS NOT NULL
    AND category IS NOT NULL
    AND trim(category) != ''
  GROUP BY COALESCE(platform_id, 'claude'), date(processed_at), trim(category)
)
WHERE date IS NOT NULL
GROUP BY platform_id, date, category;

INSERT INTO summary_topic_totals (
  platform_id,
  category,
  sentiment_sum,
  sentiment_weight,
  weighted_count,
  reference_count
)
SELECT
  platform_id,
  category,
  SUM(sentiment_sum) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  SUM(weighted_count) AS weighted_count,
  SUM(reference_count) AS reference_count
FROM summary_topic_daily
GROUP BY platform_id, category;

INSERT INTO summary_keyword_daily (
  platform_id,
  date,
  keyword,
  sentiment_sum,
  sentiment_weight,
  count
)
WITH raw_keywords AS (
  SELECT
    COALESCE(posts.platform_id, 'claude') AS platform_id,
    date(posts.processed_at) AS date,
    COALESCE(posts.sentiment, 0.5) AS sentiment,
    3 AS sentiment_weight,
    lower(trim(json_each.value)) AS raw_keyword
  FROM posts, json_each(posts.keywords)
  WHERE posts.processed_at IS NOT NULL
    AND posts.keywords IS NOT NULL
    AND posts.keywords != ''
    AND json_valid(posts.keywords)

  UNION ALL

  SELECT
    COALESCE(comments.platform_id, 'claude') AS platform_id,
    date(comments.processed_at) AS date,
    COALESCE(comments.sentiment, 0.5) AS sentiment,
    1 AS sentiment_weight,
    lower(trim(json_each.value)) AS raw_keyword
  FROM comments, json_each(comments.keywords)
  WHERE comments.processed_at IS NOT NULL
    AND comments.keywords IS NOT NULL
    AND comments.keywords != ''
    AND json_valid(comments.keywords)
),
canonical_keywords AS (
  SELECT
    platform_id,
    date,
    sentiment,
    sentiment_weight,
    CASE
      WHEN replace(replace(raw_keyword, '-', ''), ' ', '') IN ('gpt4', 'gpt40', 'gpt4o') THEN 'GPT-4'
      WHEN raw_keyword IN ('api', 'apis') THEN 'API'
      WHEN raw_keyword = 'mcp' THEN 'MCP'
      WHEN raw_keyword = 'tdd' THEN 'TDD'
      ELSE raw_keyword
    END AS keyword
  FROM raw_keywords
  WHERE raw_keyword IS NOT NULL
    AND raw_keyword != ''
)
SELECT
  platform_id,
  date,
  keyword,
  SUM(sentiment * sentiment_weight) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  COUNT(*) AS count
FROM canonical_keywords
WHERE date IS NOT NULL
  AND length(keyword) > 1
  AND keyword NOT IN (
    'ai', 'assistant', 'assistants', 'model', 'models', 'llm', 'llms',
    'general', 'good', 'bad', 'better', 'worse', 'why', 'what', 'how',
    'image', 'images', 'vision', 'bot', 'bots', 'generator', 'generators'
  )
  AND keyword NOT LIKE '%gpt%'
  AND keyword NOT LIKE '%image%'
  AND keyword NOT LIKE '%vision%'
  AND keyword NOT LIKE '%bot%'
  AND keyword NOT LIKE '%generator%'
  AND keyword NOT LIKE '%dall-e%'
  AND keyword NOT LIKE '%claude%'
  AND keyword NOT LIKE '%anthropic%'
  AND keyword NOT LIKE '%chatgpt%'
  AND keyword NOT LIKE '%openai%'
  AND keyword NOT LIKE '%gemini%'
  AND keyword NOT LIKE '%google%'
  AND keyword NOT LIKE '%bard%'
  AND keyword NOT LIKE '%palm%'
GROUP BY platform_id, date, keyword;

INSERT INTO summary_keyword_totals (
  platform_id,
  keyword,
  sentiment_sum,
  sentiment_weight,
  count
)
SELECT
  platform_id,
  keyword,
  SUM(sentiment_sum) AS sentiment_sum,
  SUM(sentiment_weight) AS sentiment_weight,
  SUM(count) AS count
FROM summary_keyword_daily
GROUP BY platform_id, keyword;

INSERT OR IGNORE INTO summary_processed_items (item_type, item_id, processed_at)
SELECT 'post', id, datetime('now')
FROM posts;

INSERT OR IGNORE INTO summary_processed_items (item_type, item_id, processed_at)
SELECT 'comment', id, datetime('now')
FROM comments;
