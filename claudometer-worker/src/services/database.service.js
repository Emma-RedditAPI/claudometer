/**
 * Database Service - Cloudflare D1 database operations
 * Handles data persistence, topic management, and sentiment aggregation
 */

/**
 * Stores analyzed posts and comments in database with sentiment aggregation
 * @param {Array} posts - Array of analyzed post objects
 * @param {Array} comments - Array of analyzed comment objects
 * @param {Object} env - Cloudflare Workers environment
 * @param {string} platformId - Platform identifier (default: 'claude')
 */
export async function storeInDatabase(posts, comments, env, platformId = 'claude') {
  if (env.DEBUG_LOGS === 'true') {
    console.log(`storeInDatabase called with ${posts.length} posts, ${comments.length} comments for platform: ${platformId}`);
  }
  
  if (!env.DB) {
    console.error('CRITICAL: Database not available');
    throw new Error('Database not available');
  }

  try {
    // Store posts with platform_id
    for (const post of posts) {
      const stmt = env.DB.prepare(`
        INSERT OR REPLACE INTO posts 
        (id, title, content, subreddit, created_at, score, sentiment, category, keywords, platform_id, processed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `);
      
      await stmt.bind(
        post.id,
        post.title,
        post.content,
        post.subreddit,
        post.created_at,
        post.score,
        post.sentiment,
        post.category,
        post.keywords,
        platformId
      ).run();

      await summarizeItemOnce(post, 'post', env, platformId);
    }

    // Store comments with platform_id
    for (const comment of comments) {
      const stmt = env.DB.prepare(`
        INSERT OR REPLACE INTO comments 
        (id, post_id, body, subreddit, score, sentiment, category, keywords, created_at, platform_id, processed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `);
      
      await stmt.bind(
        comment.id,
        comment.post_id,
        comment.content,
        comment.subreddit,
        comment.score,
        comment.sentiment,
        comment.category,
        comment.keywords,
        comment.created_at,
        platformId
      ).run();

      await summarizeItemOnce(comment, 'comment', env, platformId);
    }

    // Calculate weighted sentiment (posts = 3x weight, comments = 1x weight)
    const totalPostSentiment = posts.reduce((sum, p) => sum + (p.sentiment * 3), 0);
    const totalCommentSentiment = comments.reduce((sum, c) => sum + c.sentiment, 0);
    const totalWeight = (posts.length * 3) + comments.length;
    
    const weightedAvgSentiment = totalWeight > 0 ? 
      (totalPostSentiment + totalCommentSentiment) / totalWeight : 0.5;

    // Store hourly aggregation with weighted sentiment
    const now = new Date();
    const currentHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours()).toISOString();

    const hourlyStmt = env.DB.prepare(`
      INSERT OR REPLACE INTO sentiment_hourly 
      (hour, platform_id, avg_sentiment, post_count, comment_count, weighted_sentiment)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    await hourlyStmt.bind(
      currentHour,
      platformId,
      posts.reduce((sum, p) => sum + p.sentiment, 0) / posts.length || 0.5,
      posts.length,
      comments.length,
      weightedAvgSentiment
    ).run();

    console.log(`Stored ${posts.length} posts and ${comments.length} comments for ${platformId}`);
    if (env.DEBUG_LOGS === 'true') {
      console.log('Weighted sentiment calculated:', weightedAvgSentiment);
    }
  } catch (error) {
    console.error('Database storage error:', {
      error: error.message,
      stack: error.stack,
      postsCount: posts.length,
      commentsCount: comments.length
    });
    throw error;
  }
}

async function summarizeItemOnce(item, itemType, env, platformId) {
  try {
    const itemId = item.id;
    if (!itemId) return;

    const existing = await env.DB.prepare(`
      SELECT 1 FROM summary_processed_items
      WHERE item_type = ? AND item_id = ?
      LIMIT 1
    `).bind(itemType, itemId).first();

    if (existing) return;

    const weight = itemType === 'post' ? 3 : 1;
    const sentiment = typeof item.sentiment === 'number' ? item.sentiment : 0.5;
    const date = new Date().toISOString().slice(0, 10);
    const month = date.slice(0, 7);
    const category = typeof item.category === 'string' ? item.category.trim() : '';

    await incrementSentimentSummaries(env, platformId, date, month, sentiment, weight, itemType);

    if (category) {
      await incrementTopicSummaries(env, platformId, date, category, sentiment, weight);
    }

    for (const keyword of extractSummaryKeywords(item.keywords)) {
      await incrementKeywordSummaries(env, platformId, date, keyword, sentiment, weight);
    }

    await env.DB.prepare(`
      INSERT OR IGNORE INTO summary_processed_items (item_type, item_id)
      VALUES (?, ?)
    `).bind(itemType, itemId).run();
  } catch (error) {
    console.error('Summary update error:', {
      itemType,
      itemId: item?.id,
      error: error.message
    });
  }
}

async function incrementSentimentSummaries(env, platformId, date, month, sentiment, weight, itemType) {
  const postCount = itemType === 'post' ? 1 : 0;
  const commentCount = itemType === 'comment' ? 1 : 0;

  await env.DB.prepare(`
    INSERT INTO summary_sentiment_daily
      (platform_id, date, sentiment_sum, sentiment_weight, post_count, comment_count)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_id, date) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      post_count = post_count + excluded.post_count,
      comment_count = comment_count + excluded.comment_count
  `).bind(platformId, date, sentiment * weight, weight, postCount, commentCount).run();

  await env.DB.prepare(`
    INSERT INTO summary_sentiment_monthly
      (platform_id, month, sentiment_sum, sentiment_weight, post_count, comment_count)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_id, month) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      post_count = post_count + excluded.post_count,
      comment_count = comment_count + excluded.comment_count
  `).bind(platformId, month, sentiment * weight, weight, postCount, commentCount).run();
}

async function incrementTopicSummaries(env, platformId, date, category, sentiment, weight) {
  await env.DB.prepare(`
    INSERT INTO summary_topic_daily
      (platform_id, date, category, sentiment_sum, sentiment_weight, weighted_count, reference_count)
    VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(platform_id, date, category) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      weighted_count = weighted_count + excluded.weighted_count,
      reference_count = reference_count + excluded.reference_count
  `).bind(platformId, date, category, sentiment * weight, weight, weight).run();

  await env.DB.prepare(`
    INSERT INTO summary_topic_totals
      (platform_id, category, sentiment_sum, sentiment_weight, weighted_count, reference_count)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(platform_id, category) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      weighted_count = weighted_count + excluded.weighted_count,
      reference_count = reference_count + excluded.reference_count
  `).bind(platformId, category, sentiment * weight, weight, weight).run();
}

async function incrementKeywordSummaries(env, platformId, date, keyword, sentiment, weight) {
  await env.DB.prepare(`
    INSERT INTO summary_keyword_daily
      (platform_id, date, keyword, sentiment_sum, sentiment_weight, count)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(platform_id, date, keyword) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      count = count + excluded.count
  `).bind(platformId, date, keyword, sentiment * weight, weight).run();

  await env.DB.prepare(`
    INSERT INTO summary_keyword_totals
      (platform_id, keyword, sentiment_sum, sentiment_weight, count)
    VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(platform_id, keyword) DO UPDATE SET
      sentiment_sum = sentiment_sum + excluded.sentiment_sum,
      sentiment_weight = sentiment_weight + excluded.sentiment_weight,
      count = count + excluded.count
  `).bind(platformId, keyword, sentiment * weight, weight).run();
}

function extractSummaryKeywords(keywordsValue) {
  if (!keywordsValue) return [];

  let keywords;
  try {
    keywords = Array.isArray(keywordsValue) ? keywordsValue : JSON.parse(keywordsValue);
  } catch (error) {
    keywords = String(keywordsValue).split(',');
  }

  if (!Array.isArray(keywords)) return [];

  const normalized = keywords
    .map(normalizeSummaryKeyword)
    .filter(Boolean);

  return [...new Set(normalized)];
}

function normalizeSummaryKeyword(keyword) {
  if (typeof keyword !== 'string') return null;

  const raw = keyword.trim().toLowerCase();
  if (!raw || raw.length <= 1) return null;

  const compact = raw.replace(/[-\s]/g, '');
  let canonical = raw;
  if (['gpt4', 'gpt40', 'gpt4o'].includes(compact)) canonical = 'GPT-4';
  if (['api', 'apis'].includes(raw)) canonical = 'API';
  if (raw === 'mcp') canonical = 'MCP';
  if (raw === 'tdd') canonical = 'TDD';

  const blockedExact = new Set([
    'ai', 'assistant', 'assistants', 'model', 'models', 'llm', 'llms',
    'general', 'good', 'bad', 'better', 'worse', 'why', 'what', 'how',
    'image', 'images', 'vision', 'bot', 'bots', 'generator', 'generators'
  ]);
  const blockedParts = [
    'gpt', 'image', 'vision', 'bot', 'generator', 'dall-e',
    'claude', 'anthropic', 'chatgpt', 'openai', 'gemini', 'google', 'bard', 'palm'
  ];

  const comparable = canonical.toLowerCase();
  if (blockedExact.has(comparable)) return null;
  if (blockedParts.some(part => comparable.includes(part))) return null;

  return canonical;
}

/**
 * Gets or creates a topic color for sentiment visualization
 * @param {string} topicName - Name of the topic/category
 * @param {Object} env - Cloudflare Workers environment
 * @returns {string} Hex color code for the topic
 */
export async function getTopicColor(topicName, env) {
  try {
    // Check if topic exists in topics table (hardcoded topics)
    const existingTopic = await env.DB.prepare('SELECT color FROM topics WHERE name = ?').bind(topicName).first();
    
    if (existingTopic) {
      return existingTopic.color;
    }
    
    // Check if this is an old topic that exists in posts/comments but not in topics table
    const oldTopicExists = await env.DB.prepare(`
      SELECT 1 FROM (
        SELECT category FROM posts WHERE category = ? 
        UNION 
        SELECT category FROM comments WHERE category = ?
      ) LIMIT 1
    `).bind(topicName, topicName).first();
    
    if (oldTopicExists) {
      // Old topic - return black color
      return '#000000';
    }
    
    // New topic created by AI - assign next available color from palette
    const colorPalette = [
      '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FECA57', 
      '#FF9FF3', '#54A0FF', '#5F27CD', '#00D2D3', '#FF9F43',
      '#EE5A24', '#0ABDE3', '#006BA6', '#A55EEA', '#26DE81',
      '#FD79A8', '#FDCB6E', '#6C5CE7', '#A29BFE', '#74B9FF',
      '#FD79A8', '#FDCB6E', '#55A3FF', '#26C281', '#FF7675',
      '#6C5CE7', '#A29BFE', '#FDCB6E', '#00B894', '#E17055'
    ];
    
    // Get all existing colors from topics table
    const existingColors = await env.DB.prepare('SELECT color FROM topics').all();
    const usedColors = new Set(existingColors.results.map(row => row.color));
    
    // Find first unused color from palette
    let selectedColor = '#CCCCCC'; // fallback gray
    for (const color of colorPalette) {
      if (!usedColors.has(color)) {
        selectedColor = color;
        break;
      }
    }
    
    // Store the new topic with its assigned color
    await env.DB.prepare('INSERT INTO topics (name, color) VALUES (?, ?)')
      .bind(topicName, selectedColor)
      .run();
    
    return selectedColor;
  } catch (error) {
    console.error('Error getting topic color:', error);
    return '#CCCCCC'; // Fallback gray
  }
}
