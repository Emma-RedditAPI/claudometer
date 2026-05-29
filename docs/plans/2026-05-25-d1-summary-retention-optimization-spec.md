# Claudometer D1 Summary And Retention Optimization Spec

Date: 2026-05-25

## Purpose

Claudometer is exceeding the Cloudflare D1 free tier because public dashboard requests repeatedly scan raw `posts` and `comments` for keywords and topics. The worst queries read tens of millions of rows over 30 days, mostly from:

- `SELECT keywords, sentiment FROM posts/comments ...`
- `SELECT category, COUNT(*), AVG(sentiment) FROM posts/comments ... GROUP BY category`
- `getTopicColor()` fallback checks that scan raw category values

This plan makes "All Time" truly all-time, reduces D1 row reads, keeps the dashboard fast, and adds raw text retention so the database stays small over time.

## Decisions

- "All Time" means all stored history, not the current 365-day cap.
- All-time chart uses monthly buckets.
- Monthly data is sufficient for now; quarterly can be derived later from monthly rows.
- Historical keyword summaries should be cleaned/normalized immediately during backfill.
- Raw Reddit text retention is 30 days for posts and comments.
- Raw rows remain the source of truth for recent/debug use; summary tables become the read path for analytics.
- Production D1 export, schema migration, backfill, retention, and deploy all require explicit approval before each remote step.

## Current Data Model

Primary tables:

- `posts`: raw Reddit posts, sentiment, category, JSON keywords, platform, timestamps.
- `comments`: raw Reddit comments, sentiment, category, JSON keywords, platform, timestamps.
- `sentiment_hourly`: hourly aggregate by `(hour, platform_id)`.
- `platforms`: platform metadata.
- `topics`: topic metadata and colors.
- `events`: chart annotations.

Current bottleneck:

- Topic and keyword endpoints scan raw tables.
- Keyword aggregation parses JSON blobs inside Worker JavaScript.
- All-time keyword/topic queries have no date filter.
- The frontend performs six API calls per dashboard load.

## Target Data Model

Add summary tables that can be rebuilt from raw data.

```sql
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
```

Recommended indexes:

```sql
CREATE INDEX IF NOT EXISTS idx_sentiment_daily_date_platform
ON summary_sentiment_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_sentiment_monthly_month_platform
ON summary_sentiment_monthly(month, platform_id);

CREATE INDEX IF NOT EXISTS idx_topic_daily_date_platform
ON summary_topic_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_keyword_daily_date_platform
ON summary_keyword_daily(date, platform_id);

CREATE INDEX IF NOT EXISTS idx_posts_retention_processed
ON posts(processed_at);

CREATE INDEX IF NOT EXISTS idx_comments_retention_processed
ON comments(processed_at);
```

Avoid adding many raw-table indexes until summary reads are measured. Extra indexes reduce reads but increase write count and storage.

## Keyword Normalization

Apply deterministic cleanup when writing summaries and during historical backfill. Do not rewrite raw `posts.keywords` or `comments.keywords`.

Rules:

- Trim whitespace.
- Normalize case for comparison.
- Merge variants:
  - `gpt4`, `gpt-4`, `GPT4`, `GPT-4` -> one canonical value.
  - Singular/plural low-risk variants such as `bot` / `bots`.
- Drop platform/self-evident terms:
  - `claude`, `anthropic`, `chatgpt`, `openai`, `gemini`, `google`, `bard`, `palm`
  - `ai`, `assistant`, `model`, `models`, `llm`, `llms`
- Drop current noisy terms unless explicitly kept later:
  - `image`, `images`, `vision`, `bot`, `bots`, `generator`, `generators`
- Drop generic quality/function words already listed in prompts:
  - `good`, `bad`, `better`, `worse`, `general`, `why`, `what`, `how`
- Keep technical/product terms that remain useful after cleanup:
  - model families other than platform names, coding terms, context, latency, pricing, reliability, API, rate limits, memory, tool use.

The denylist should live in code, not the database, for simple review and version control.

## API Target Behavior

### `/hourly-data`

- `period=24h`: keep hourly data from `sentiment_hourly`.
- `period=7d` and `period=30d`: read `summary_sentiment_daily`.
- `period=all`: read `summary_sentiment_monthly` across all history.
- For `period=all`, trim leading months until every active platform has data so the comparative chart starts from a shared coverage window.
- Remove the 365-day cap for `all`.
- Return chronological data.

### `/topics`

- `period=24h`: either read `summary_topic_daily` for today/yesterday or keep a short raw query temporarily.
- `period=7d` and `period=30d`: aggregate from `summary_topic_daily`.
- `period=all`: read `summary_topic_totals`.
- Keep output shape compatible with the frontend.
- Avoid `getTopicColor()` raw fallback scans; resolve colors from `topics` once and fall back locally.

### `/keywords`

- `period=24h`, `7d`, `30d`: aggregate from `summary_keyword_daily`.
- `period=all`: read `summary_keyword_totals`.
- Return cleaned canonical keywords.
- Keep output shape compatible with the frontend.

### `/dashboard`

Add one combined endpoint after summaries are stable:

- current sentiment
- trend data
- topics
- keywords
- recent posts
- platforms

This reduces six frontend requests to one and improves rate-limit usage. It is not the first fix because summary tables address the larger D1 row-read problem.

## Frontend Target Behavior

- "All Time" label remains "All Time".
- All-time chart renders monthly points.
- Tooltip for all-time shows month and total post/comment count.
- Hide or reduce dots for all-time/monthly chart to reduce SVG node count.
- Preserve platform toggles.
- Preserve the existing 24h/7d/30d controls.
- Once `/dashboard` exists, fetch one endpoint instead of six.
- Remove duplicate initial fetch behavior.

## Retention Target Behavior

After summary tables are proven:

- Keep raw post/comment text for 30 days.
- For posts older than 30 days:
  - Set `content = NULL`.
  - Set `title = NULL`.
- For comments older than 30 days:
  - Set `body = NULL`.
- Preserve:
  - IDs, timestamps, subreddit, score, sentiment, category, keywords, platform_id, processed_at.
- Retention is safe because summary tables preserve analytics.
- Retention should be idempotent and run daily or during a maintenance cron.

Potential retention SQL:

```sql
UPDATE posts
SET title = NULL, content = NULL
WHERE processed_at < datetime('now', '-30 days')
  AND (title IS NOT NULL OR content IS NOT NULL);

UPDATE comments
SET body = NULL
WHERE processed_at < datetime('now', '-30 days')
  AND body IS NOT NULL;
```

The runnable maintenance script is `database/retention-compact-old-raw-text.sql`.

Run retention only after a verified export/backfill and with explicit approval for production.

## Task Batches

### Batch 1: Safe Local Data Copy

Goal: create a realistic local test database without mutating production.

Steps:

1. Confirm Wrangler auth with a harmless command.
2. Export production D1 to a local SQL dump:
   - `wrangler d1 export claudometer-db --remote --output ...`
3. Store dump outside version control.
4. Import dump into local D1 or a separate SQLite test database.
5. Record counts:
   - total posts/comments
   - min/max processed dates
   - current DB size
   - top current query runtimes if available locally

Approval gate:

- Remote export only; no remote writes.

Verification:

- Local counts match production summary.
- Local worker can run against the copied database.

### Batch 2: Summary Schema

Goal: add local-only summary tables and indexes.

Steps:

1. Create migration file for summary schema.
2. Apply locally.
3. Verify table creation.
4. Keep migration idempotent.

Verification:

- `PRAGMA table_info(...)` for each new table.
- Existing app still runs locally before backfill.

### Batch 3: Backfill Summaries Locally

Goal: populate summaries from copied raw rows.

Steps:

1. Build a backfill script or SQL process.
2. Process posts and comments in batches.
3. Apply post weight `3`, comment weight `1`.
4. Populate:
   - `summary_sentiment_daily`
   - `summary_sentiment_monthly`
   - `summary_topic_daily`
   - `summary_topic_totals`
   - `summary_keyword_daily`
   - `summary_keyword_totals`
   - `summary_processed_items`
5. Apply keyword normalization during keyword summary writes.
6. Make backfill repeatable by clearing summary tables first in local only.

Verification:

- Summary counts reconcile with raw counts.
- Sentiment weighted averages match old endpoint for 24h/30d within expected rounding.
- Top cleaned keywords no longer include known noisy/platform terms.
- Backfill runtime is measured.

### Batch 4: API Summary Reads

Goal: replace expensive raw scans with summary reads.

Steps:

1. Update `/topics` to read topic summaries.
2. Update `/keywords` to read keyword summaries.
3. Update `/hourly-data` to use:
   - hourly for 24h
   - daily for 7d/30d
   - monthly for all
4. Remove 365-day cap for all-time.
5. Remove or bypass `getTopicColor()` raw fallback scans in API response generation.
6. Keep response shapes stable.

Verification:

- Local endpoint output is compatible with frontend.
- Query plans avoid raw table scans for topics/keywords.
- Local response time improves.
- D1 row reads are materially lower in local/query metadata where available.

### Batch 5: Incremental Summary Writes

Goal: keep summaries fresh after each collection.

Steps:

1. Update `storeInDatabase()` to update summaries after storing posts/comments.
2. Reuse the same aggregation/normalization helpers used by backfill.
3. Use `summary_processed_items` to ensure repeated `INSERT OR REPLACE` raw rows are not double-counted.
4. Ensure summary updates happen after raw rows are stored.

Important risk:

- Current raw writes use `INSERT OR REPLACE`, so reprocessing an existing Reddit ID would double-count if summaries were naively incremented. The implementation must check `summary_processed_items` before incrementing summaries.

Verification:

- Local collection or fixture ingestion updates summary rows exactly once.
- Re-running the same fixture does not double-count.

### Batch 6: Frontend All-Time Chart

Goal: make all-time readable and fast.

Steps:

1. Treat all-time data as monthly points.
2. Format X-axis as month/year.
3. Hide dots or use sparse dots for all-time.
4. Adjust tooltip copy for monthly buckets.
5. Remove duplicate initial fetch.
6. Later, switch to `/dashboard` once available.

Verification:

- Browser test at desktop and mobile widths.
- Chart is readable.
- Platform toggles still work.
- Loading behavior is improved.

### Batch 7: Dashboard Endpoint

Goal: reduce public request count per page load.

Steps:

1. Add `/dashboard?period=...`.
2. Compose existing summary-backed handlers or shared service functions.
3. Cache the combined result.
4. Update frontend to fetch one endpoint.

Verification:

- One dashboard network request plus static assets.
- Same visible data as separate endpoints.
- Cache keys and TTL remain sensible.

### Batch 8: Raw Text Retention

Goal: reduce database size after summaries are proven.

Steps:

1. Add local retention script or dev-only endpoint.
2. Compact rows older than 30 days.
3. Measure DB size before/after locally.
4. Add daily maintenance path after production confidence.

Approval gate:

- Production retention requires explicit approval and a fresh export backup.

Verification:

- Recent posts still render.
- Analytics unchanged.
- DB size decreases.
- No raw rows are deleted.

### Batch 9: Production Rollout

Goal: apply proven local changes safely.

Order:

1. Fresh remote D1 export backup.
2. Apply schema migration remotely.
3. Run production backfill in controlled batches.
4. Verify production summary counts.
5. Deploy Worker API changes.
6. Clear/warm cache.
7. Deploy frontend changes.
8. Monitor D1 query insights.
9. Run retention only after the new read path is stable.

Approval gates:

- Remote schema migration.
- Remote backfill.
- Worker deploy.
- Frontend deploy.
- Remote retention.

Rollback:

- Keep raw tables untouched during summary rollout.
- API can fall back to old raw queries if summary tables are missing or empty.
- Summary tables can be dropped/rebuilt because they are derived data.
- Retention should not run until rollback confidence is high, because it removes old text fields.

## Testing Plan

Local backend:

- `wrangler dev` against local D1.
- Endpoint smoke tests for each period.
- Compare old vs new outputs for 24h/30d.
- Test empty summary fallback.
- Test bad keyword JSON fallback.

Local database:

- Row counts before/after backfill.
- Query plans for summary reads.
- Runtime comparison for top current expensive queries.
- Retention size comparison.

Frontend:

- Local React app against local Worker.
- All time chart desktop/mobile.
- Platform toggles.
- Keywords and topics for 24h/7d/30d/all.
- Recent posts after retention fixture.

Production monitoring after rollout:

- D1 rows read over 24h and 7d.
- Top query list should no longer be dominated by raw keyword/topic scans.
- Worker error logs.
- Dashboard load behavior.

## Open Implementation Details

- Whether 24h topics/keywords should use summaries immediately or temporarily keep raw recent queries. Recommendation: use summaries for consistency once incremental writes are correct.
- Whether a repair cron should run daily. Recommendation: add a maintenance function after initial summary rollout, but do not rely on it for normal freshness.

## Non-Goals

- No OpenAI reevaluation.
- No raw sentiment/category/keyword rewrites.
- No production database mutation without explicit approval.
- No Cloudflare deploy without explicit approval.
- No deletion of raw rows in the first rollout.
