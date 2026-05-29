-- Migration 005: Summary analytics tables
-- Purpose: Pre-aggregate dashboard analytics so public endpoints do not scan
-- raw posts/comments for every request.

CREATE TABLE IF NOT EXISTS summary_sentiment_daily (
  platform_id TEXT NOT NULL,
  date TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  post_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, date)
);

CREATE TABLE IF NOT EXISTS summary_sentiment_monthly (
  platform_id TEXT NOT NULL,
  month TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  post_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, month)
);

CREATE TABLE IF NOT EXISTS summary_topic_daily (
  platform_id TEXT NOT NULL,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  weighted_count INTEGER NOT NULL DEFAULT 0,
  reference_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, date, category)
);

CREATE TABLE IF NOT EXISTS summary_topic_totals (
  platform_id TEXT NOT NULL,
  category TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  weighted_count INTEGER NOT NULL DEFAULT 0,
  reference_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, category)
);

CREATE TABLE IF NOT EXISTS summary_keyword_daily (
  platform_id TEXT NOT NULL,
  date TEXT NOT NULL,
  keyword TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, date, keyword)
);

CREATE TABLE IF NOT EXISTS summary_keyword_totals (
  platform_id TEXT NOT NULL,
  keyword TEXT NOT NULL,
  sentiment_sum REAL NOT NULL DEFAULT 0,
  sentiment_weight REAL NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, keyword)
);

CREATE TABLE IF NOT EXISTS summary_processed_items (
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (item_type, item_id)
);

CREATE INDEX IF NOT EXISTS idx_summary_sentiment_daily_date_platform
ON summary_sentiment_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_summary_sentiment_monthly_month_platform
ON summary_sentiment_monthly(month, platform_id);

CREATE INDEX IF NOT EXISTS idx_summary_topic_daily_date_platform
ON summary_topic_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_summary_keyword_daily_date_platform
ON summary_keyword_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_posts_retention_processed
ON posts(processed_at);

CREATE INDEX IF NOT EXISTS idx_comments_retention_processed
ON comments(processed_at);
