/**
 * API Handlers - Main public API endpoint handlers
 * Handles sentiment data, time series, topics, keywords, and recent posts
 */

// Import service functions
import { getCacheKey, getFromCache, setCache, addCacheHeaders } from '../services/cache.service.js';
import { getCorsHeaders } from '../utils/cors.js';
import { getTimeAgo } from '../utils/helpers.js';

/**
 * Gets current sentiment data for specified time period across all platforms
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with multi-platform current sentiment metrics
 */
export async function getCurrentSentiment(env, url) {
  try {
    const period = url?.searchParams?.get('period') || '24h';
    const validPeriods = ['24h', '7d', '30d', 'all'];
    
    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }
    
    // Check cache first (now platform-aware)
    const cacheKey = getCacheKey('current-sentiment', { period });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }
    
    // Get available platforms
    const platformsResult = await env.DB.prepare('SELECT id, display_name, color FROM platforms WHERE active = 1 ORDER BY id').all();
    const platforms = platformsResult.results;
    
    const data = {};
    
    // Get sentiment data for each platform
    for (const platform of platforms) {
      const platformId = platform.id;
      
      // Get latest sentiment (most recent data point for this platform)
      const latestStmt = env.DB.prepare(`
        SELECT weighted_sentiment, post_count, comment_count 
        FROM sentiment_hourly 
        WHERE platform_id = ? 
        ORDER BY hour DESC 
        LIMIT 1
      `);
      const latestResult = await latestStmt.bind(platformId).first();
      
      const daysBack = period === '24h' ? 1 : period === '7d' ? 7 : period === '30d' ? 30 : null;
      const avgStmt = env.DB.prepare(`
        SELECT AVG(weighted_sentiment) as avg_sentiment, SUM(post_count) as total_posts, SUM(comment_count) as total_comments
        FROM sentiment_hourly
        WHERE platform_id = ?${daysBack ? ` AND hour >= datetime('now', '-${daysBack} days')` : ''}
      `);
      const avgResult = await avgStmt.bind(platformId).first();
      
      data[platformId] = {
        display_name: platform.display_name,
        color: platform.color,
        latest_sentiment: latestResult ? latestResult.weighted_sentiment : 0.5,
        avg_sentiment: avgResult ? avgResult.avg_sentiment || 0.5 : 0.5,
        latest_post_count: latestResult ? latestResult.post_count || 0 : 0,
        latest_comment_count: latestResult ? latestResult.comment_count || 0 : 0,
        avg_post_count: avgResult ? avgResult.total_posts || 0 : 0,
        avg_comment_count: avgResult ? avgResult.total_comments || 0 : 0
      };
    }
    
    // Cache the result
    await setCache(cacheKey, data, env);
    
    return new Response(JSON.stringify(data), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('getCurrentSentiment error:', error);
    // Return fallback data for all platforms
    const fallbackData = {
      claude: { 
        display_name: 'Claude AI',
        color: '#8B4513',
        latest_sentiment: 0.5, 
        avg_sentiment: 0.5, 
        latest_post_count: 0,
        latest_comment_count: 0,
        avg_post_count: 0, 
        avg_comment_count: 0 
      },
      chatgpt: {
        display_name: 'ChatGPT',
        color: '#10A37F',
        latest_sentiment: 0.5, 
        avg_sentiment: 0.5, 
        latest_post_count: 0,
        latest_comment_count: 0,
        avg_post_count: 0, 
        avg_comment_count: 0 
      },
      gemini: {
        display_name: 'Google Gemini',
        color: '#4285F4',
        latest_sentiment: 0.5, 
        avg_sentiment: 0.5, 
        latest_post_count: 0,
        latest_comment_count: 0,
        avg_post_count: 0, 
        avg_comment_count: 0 
      }
    };
    return new Response(JSON.stringify(fallbackData), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

/**
 * Gets time series sentiment data with events across all platforms
 * @param {Object} env - Cloudflare Workers environment  
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with multi-platform hourly or daily sentiment data
 */
export async function getTimeSeriesData(env, url) {
  try {
    const period = url.searchParams.get('period') || '24h';
    const validPeriods = ['24h', '7d', '30d', 'all'];
    
    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }
    
    // Check cache first
    const cacheKey = getCacheKey('hourly-data', { period });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }
    
    let data;
    if (period === '24h') {
      data = await getMultiPlatformHourlyDataUncached(env);
    } else {
      data = await getMultiPlatformDailyAggregatedDataUncached(env, period);
    }
    
    // Cache the result
    await setCache(cacheKey, data, env);
    
    return new Response(JSON.stringify(data), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('getTimeSeriesData error:', error);
    return new Response(JSON.stringify({ 
      data: [], 
      events: [], 
      platforms: [] 
    }), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

/**
 * Gets all dashboard data in one response.
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with all dashboard datasets
 */
export async function getDashboardData(env, url) {
  try {
    const period = url?.searchParams?.get('period') || '24h';
    const validPeriods = ['24h', '7d', '30d', 'all'];

    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }

    const cacheKey = getCacheKey('dashboard', { period });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }

    const endpointUrl = endpoint => new URL(`${endpoint}?period=${period}`, url.origin);
    const platformsUrl = new URL('/platforms', url.origin);

    const [
      currentRes,
      hourlyRes,
      topicsRes,
      keywordsRes,
      postsRes,
      platformsRes
    ] = await Promise.all([
      getCurrentSentiment(env, endpointUrl('/current-sentiment')),
      getTimeSeriesData(env, endpointUrl('/hourly-data')),
      getTopicData(env, endpointUrl('/topics')),
      getKeywordData(env, endpointUrl('/keywords')),
      getRecentPosts(env, endpointUrl('/recent-posts')),
      getPlatformData(env, platformsUrl)
    ]);

    const dashboardData = {
      current_sentiment: await currentRes.json(),
      hourly_data: await hourlyRes.json(),
      topics: await topicsRes.json(),
      keywords: await keywordsRes.json(),
      recent_posts: await postsRes.json(),
      platforms: await platformsRes.json(),
      metadata: {
        period,
        generated_at: new Date().toISOString()
      }
    };

    await setCache(cacheKey, dashboardData, env);

    return new Response(JSON.stringify(dashboardData), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('getDashboardData error:', error);
    return new Response(JSON.stringify({ error: 'Failed to load dashboard data' }), {
      status: 500,
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

/**
 * Gets topic distribution data - grouped by platform by default, single platform if specified
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with topic breakdown by platform or single platform array
 */
export async function getTopicData(env, url) {
  try {
    const period = url?.searchParams?.get('period') || '24h';
    const platform = url?.searchParams?.get('platform'); // Optional platform filter
    const validPeriods = ['24h', '7d', '30d', 'all'];
    
    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }
    
    // Check cache first (include platform in cache key if specified)
    const cacheKey = getCacheKey('topics', { period, platform });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }

    const topicColors = await getTopicColorMap(env);
    const platformData = {};

    if (platform) {
      const topicData = await getSummaryTopicsForPlatform(env, period, platform, topicColors, null);
      await setCache(cacheKey, topicData, env);

      return new Response(JSON.stringify(topicData), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }

    const platformsResult = await env.DB.prepare('SELECT id FROM platforms WHERE active = 1 ORDER BY id').all();
    const platforms = platformsResult.results.map(p => p.id);

    for (const platformId of platforms) {
      platformData[platformId] = await getSummaryTopicsForPlatform(env, period, platformId, topicColors, 10);
    }

    await setCache(cacheKey, platformData, env);

    return new Response(JSON.stringify(platformData), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('Error in getTopicData:', error);
    // Return empty platform structure for fallback
    const fallback = url?.searchParams?.get('platform') ? [] : { claude: [], chatgpt: [], gemini: [] };
    return new Response(JSON.stringify(fallback), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

/**
 * Gets trending keywords data - grouped by platform by default, single platform if specified
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with keyword analysis by platform or single platform array
 */
export async function getKeywordData(env, url) {
  try {
    const period = url?.searchParams?.get('period') || '24h';
    const platform = url?.searchParams?.get('platform'); // Optional platform filter
    const validPeriods = ['24h', '7d', '30d', 'all'];
    
    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }
    
    // Check cache first (include platform in cache key if specified)
    const cacheKey = getCacheKey('keywords', { period, platform });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }

    if (platform) {
      const keywordData = await getSummaryKeywordsForPlatform(env, period, platform, 20);
      await setCache(cacheKey, keywordData, env);

      return new Response(JSON.stringify(keywordData), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }

    const platformsResult = await env.DB.prepare('SELECT id FROM platforms WHERE active = 1 ORDER BY id').all();
    const platforms = platformsResult.results.map(p => p.id);
    const platformData = {};

    for (const platformId of platforms) {
      platformData[platformId] = await getSummaryKeywordsForPlatform(env, period, platformId, 15);
    }

    await setCache(cacheKey, platformData, env);

    return new Response(JSON.stringify(platformData), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('Error in getKeywordData:', error);
    // Return empty platform structure for fallback
    const fallback = url?.searchParams?.get('platform') ? [] : { claude: [], chatgpt: [], gemini: [] };
    return new Response(JSON.stringify(fallback), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

function getSummaryDateCondition(period) {
  if (period === '24h') return "date >= date('now', '-1 day')";
  if (period === '7d') return "date >= date('now', '-6 days')";
  if (period === '30d') return "date >= date('now', '-29 days')";
  return null;
}

async function getTopicColorMap(env) {
  try {
    const results = await env.DB.prepare('SELECT name, color FROM topics').all();
    return Object.fromEntries(results.results.map(row => [row.name, row.color]));
  } catch (error) {
    console.error('Error loading topic colors:', error);
    return {};
  }
}

async function getSummaryTopicsForPlatform(env, period, platformId, topicColors, limit = null) {
  const dateCondition = getSummaryDateCondition(period);
  const query = period === 'all'
    ? `
      SELECT category, sentiment_sum, sentiment_weight, weighted_count, reference_count
      FROM summary_topic_totals
      WHERE platform_id = ?
      ORDER BY weighted_count DESC
      ${limit ? 'LIMIT ?' : ''}
    `
    : `
      SELECT
        category,
        SUM(sentiment_sum) as sentiment_sum,
        SUM(sentiment_weight) as sentiment_weight,
        SUM(weighted_count) as weighted_count,
        SUM(reference_count) as reference_count
      FROM summary_topic_daily
      WHERE platform_id = ? AND ${dateCondition}
      GROUP BY category
      ORDER BY weighted_count DESC
      ${limit ? 'LIMIT ?' : ''}
    `;

  const stmt = env.DB.prepare(query);
  const results = limit ? await stmt.bind(platformId, limit).all() : await stmt.bind(platformId).all();
  const total = results.results.reduce((sum, row) => sum + (row.weighted_count || 0), 0);

  return results.results.map(row => ({
    name: row.category,
    value: total > 0 ? Math.round(((row.weighted_count || 0) / total) * 100) : 0,
    sentiment: row.sentiment_weight > 0 ? row.sentiment_sum / row.sentiment_weight : 0.5,
    color: topicColors[row.category] || '#CCCCCC',
    referenceCount: row.reference_count || 0
  }));
}

async function getSummaryKeywordsForPlatform(env, period, platformId, limit) {
  const dateCondition = getSummaryDateCondition(period);
  const query = period === 'all'
    ? `
      SELECT keyword, sentiment_sum, sentiment_weight, count
      FROM summary_keyword_totals
      WHERE platform_id = ?
      ORDER BY count DESC
      LIMIT ?
    `
    : `
      SELECT
        keyword,
        SUM(sentiment_sum) as sentiment_sum,
        SUM(sentiment_weight) as sentiment_weight,
        SUM(count) as count
      FROM summary_keyword_daily
      WHERE platform_id = ? AND ${dateCondition}
      GROUP BY keyword
      ORDER BY count DESC
      LIMIT ?
    `;

  const results = await env.DB.prepare(query).bind(platformId, limit).all();
  return results.results.map(row => ({
    keyword: row.keyword,
    count: row.count || 0,
    sentiment: row.sentiment_weight > 0 ? row.sentiment_sum / row.sentiment_weight : 0.5
  }));
}

/**
 * Gets recent posts feed with platform information
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters  
 * @returns {Response} JSON response with recent posts including platform info
 */
export async function getRecentPosts(env, url) {
  try {
    const period = url?.searchParams?.get('period') || '24h';
    const platform = url?.searchParams?.get('platform'); // Optional platform filter
    const validPeriods = ['24h', '7d', '30d', 'all'];
    
    if (!validPeriods.includes(period)) {
      return new Response(JSON.stringify({ error: 'Invalid period. Use: 24h, 7d, 30d, all' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env) }
      });
    }
    
    // Check cache first (include platform in cache key if specified)
    const cacheKey = getCacheKey('recent-posts', { period, platform });
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }
    
    // Calculate date filter based on period
    const daysBack = period === '24h' ? 1 : period === '7d' ? 7 : period === '30d' ? 30 : 365;
    const dateFilter = period === 'all' ? '' : `processed_at > datetime("now", "-${daysBack} days")`;
    
    // Build WHERE clause dynamically
    let whereClause = '';
    let bindings = [];
    
    if (dateFilter && platform) {
      whereClause = `WHERE ${dateFilter} AND platform_id = ?`;
      bindings = [platform];
    } else if (dateFilter) {
      whereClause = `WHERE ${dateFilter}`;
    } else if (platform) {
      whereClause = `WHERE platform_id = ?`;
      bindings = [platform];
    }
    
    const stmt = env.DB.prepare(`
      SELECT posts.id, posts.title, posts.subreddit, posts.sentiment, posts.created_at, posts.category, posts.platform_id,
             platforms.display_name as platform_name, platforms.color as platform_color
      FROM posts 
      LEFT JOIN platforms ON posts.platform_id = platforms.id
      ${whereClause}
      ORDER BY posts.processed_at DESC LIMIT 10
    `);
    const results = bindings.length > 0 ? await stmt.bind(...bindings).all() : await stmt.all();
    
    const recentPosts = results.results.map((row, index) => ({
      id: row.id,
      subreddit: row.subreddit, // Remove the hardcoded r/ prefix since frontend now handles this
      title: row.title,
      sentiment: row.sentiment || 0.5,
      category: row.category || 'Features',
      time: getTimeAgo(row.created_at),
      platform: {
        id: row.platform_id,
        name: row.platform_name || 'Unknown',
        color: row.platform_color || '#CCCCCC'
      }
    }));
    
    // Cache the result
    await setCache(cacheKey, recentPosts, env);
    
    return new Response(JSON.stringify(recentPosts), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    return new Response(JSON.stringify([]), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

/**
 * Gets platform metadata and configuration
 * @param {Object} env - Cloudflare Workers environment
 * @param {URL} url - Request URL with query parameters
 * @returns {Response} JSON response with platform information
 */
export async function getPlatformData(env, url) {
  try {
    // Check cache first
    const cacheKey = getCacheKey('platforms', {});
    const cached = await getFromCache(cacheKey, env);
    if (cached) {
      return new Response(JSON.stringify(cached), {
        headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
      });
    }
    
    // Get platform data from database
    const stmt = env.DB.prepare('SELECT id, display_name, color, description, subreddits, active, icon FROM platforms ORDER BY id');
    const results = await stmt.all();
    
    const platforms = results.results.map(row => ({
      id: row.id,
      name: row.display_name,
      color: row.color,
      description: row.description,
      subreddits: JSON.parse(row.subreddits || '[]'),
      active: Boolean(row.active),
      icon: row.icon
    }));
    
    // Cache the result (platforms change rarely)
    await setCache(cacheKey, platforms, env, 3600); // Cache for 1 hour
    
    return new Response(JSON.stringify(platforms), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  } catch (error) {
    console.error('getPlatformData error:', error);
    // Return fallback platform data
    const fallbackPlatforms = [
      {
        id: 'claude',
        name: 'Claude AI',
        color: '#8B4513',
        description: 'Anthropic Claude AI assistant monitoring',
        subreddits: ['Anthropic', 'ClaudeAI', 'ClaudeCode'],
        active: true
      },
      {
        id: 'chatgpt',
        name: 'ChatGPT',
        color: '#10A37F',
        description: 'OpenAI ChatGPT monitoring',
        subreddits: ['ChatGPT', 'OpenAI', 'GPT4'],
        active: true
      },
      {
        id: 'gemini',
        name: 'Google Gemini',
        color: '#4285F4',
        description: 'Google Gemini AI monitoring',
        subreddits: ['GoogleAI', 'Bard', 'Gemini'],
        active: true
      }
    ];
    return new Response(JSON.stringify(fallbackPlatforms), {
      headers: addCacheHeaders({ 'Content-Type': 'application/json', ...getCorsHeaders(env) })
    });
  }
}

// Helper functions for time series data
async function getHourlyDataUncached(env) {
  try {
    // Calculate 24 hours ago in UTC to match our stored timestamps
    const now = new Date();
    const twentyFourHoursAgo = new Date(now.getTime() - (24 * 60 * 60 * 1000)).toISOString();
    
    // Get data for the last 24 hours with explicit timestamp comparison
    const stmt = env.DB.prepare(`
      SELECT hour, weighted_sentiment, post_count, comment_count 
      FROM sentiment_hourly 
      WHERE hour >= ?
      ORDER BY hour ASC
    `);
    const results = await stmt.bind(twentyFourHoursAgo).all();
    
    // Get events for the last 24 hours (with some buffer for timezone issues)
    const eventsStmt = env.DB.prepare(`
      SELECT id, title, description, event_date, event_type, url
      FROM events 
      WHERE event_date >= datetime(?, '-2 hours') AND event_date <= datetime('now', '+2 hours')
      ORDER BY event_date ASC
    `);
    const eventsResults = await eventsStmt.bind(twentyFourHoursAgo).all();
    
    // Transform events data
    const events = eventsResults.results.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      date: row.event_date,
      type: row.event_type,
      url: row.url
    }));
    
    // Transform database results and assign each event to its closest time point
    const hourlyData = results.results.map(row => ({
      time: row.hour,
      sentiment: row.weighted_sentiment || 0.5,
      post_count: row.post_count || 0,
      comment_count: row.comment_count || 0,
      posts: (row.post_count || 0) + (row.comment_count || 0),
      events: [] // Initialize empty, will be populated below
    }));
    
    // Assign each event to its closest data point (avoid duplicates)
    events.forEach(event => {
      const eventTime = new Date(event.date).getTime();
      let closestDataPoint = hourlyData[0];
      let minDiff = Math.abs(new Date(hourlyData[0].time).getTime() - eventTime);
      
      hourlyData.forEach(dataPoint => {
        const diff = Math.abs(new Date(dataPoint.time).getTime() - eventTime);
        if (diff < minDiff) {
          minDiff = diff;
          closestDataPoint = dataPoint;
        }
      });
      
      closestDataPoint.events.push(event);
    });
    
    // Clean up empty events arrays
    hourlyData.forEach(dataPoint => {
      if (dataPoint.events.length === 0) {
        dataPoint.events = undefined;
      }
    });
    
    return hourlyData;
  } catch (error) {
    console.error('Error in getHourlyDataUncached:', error);
    return [];
  }
}

async function getDailyAggregatedDataUncached(env, period) {
  try {
    const daysBack = period === '7d' ? 7 : period === '30d' ? 30 : 365; // 'all' = 1 year max
    
    const stmt = env.DB.prepare(`
      SELECT 
        date(hour) as date,
        AVG(weighted_sentiment) as sentiment,
        SUM(post_count) as post_count,
        SUM(comment_count) as comment_count,
        SUM(post_count + comment_count) as total_posts
      FROM sentiment_hourly 
      WHERE hour >= datetime('now', '-${daysBack} days')
      GROUP BY date(hour)
      ORDER BY date DESC
    `);
    
    const results = await stmt.all();
    
    // Get events for the selected period (with timezone buffer)
    const eventsStmt = env.DB.prepare(`
      SELECT id, title, description, event_date, event_type, url
      FROM events 
      WHERE event_date >= datetime('now', '-${daysBack} days', '-2 hours') 
        AND event_date <= datetime('now', '+2 hours')
      ORDER BY event_date ASC
    `);
    const eventsResults = await eventsStmt.all();
    
    // Transform events data
    const events = eventsResults.results.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      date: row.event_date,
      type: row.event_type,
      url: row.url
    }));
    
    // Transform database results and merge events into closest time points
    const dailyData = results.results.map(row => {
      const dataPointTime = new Date(row.date + 'T12:00:00Z').getTime(); // Use noon for daily data points
      
      // Find events within 12 hours of this data point (half day for daily data)
      const nearbyEvents = events.filter(event => {
        const eventTime = new Date(event.date).getTime();
        const timeDiff = Math.abs(eventTime - dataPointTime);
        return timeDiff <= (12 * 60 * 60 * 1000); // 12 hours in milliseconds
      });
      
      return {
        time: row.date + 'T12:00:00Z',
        sentiment: row.sentiment || 0.5,
        post_count: row.post_count || 0,
        comment_count: row.comment_count || 0,
        posts: row.total_posts || 0,
        events: nearbyEvents.length > 0 ? nearbyEvents : undefined
      };
    }).reverse(); // Frontend expects chronological order
    
    return dailyData;
  } catch (error) {
    return [];
  }
}

// New multi-platform helper functions

async function getMultiPlatformHourlyDataUncached(env) {
  try {
    // Get available platforms
    const platformsResult = await env.DB.prepare('SELECT id, display_name, color FROM platforms WHERE active = 1 ORDER BY id').all();
    const platforms = platformsResult.results;
    
    // Generate exactly 24 hourly timestamps for the past 24 hours
    const now = new Date();
    const hourlyTimestamps = [];
    for (let i = 23; i >= 0; i--) {
      const hourAgo = new Date(now.getTime() - (i * 60 * 60 * 1000));
      // Round to the hour
      hourAgo.setMinutes(0, 0, 0);
      hourlyTimestamps.push(hourAgo.toISOString());
    }
    
    // Get data for all platforms for the last 24 hours
    const stmt = env.DB.prepare(`
      SELECT hour, platform_id, weighted_sentiment, post_count, comment_count 
      FROM sentiment_hourly 
      WHERE hour >= datetime('now', '-24 hours')
      ORDER BY hour ASC, platform_id ASC
    `);
    const results = await stmt.all();
    
    // Get events for the last 24 hours (platform-agnostic events for now)
    const eventsStmt = env.DB.prepare(`
      SELECT id, title, description, event_date, event_type, url
      FROM events 
      WHERE event_date >= datetime('now', '-24 hours') AND event_date <= datetime('now', '+2 hours')
      ORDER BY event_date ASC
    `);
    const eventsResults = await eventsStmt.all();
    
    // Transform events data
    const events = eventsResults.results.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      date: row.event_date,
      type: row.event_type,
      url: row.url
    }));
    
    // Group existing data by hour
    const existingDataMap = {};
    results.results.forEach(row => {
      const time = row.hour;
      if (!existingDataMap[time]) {
        existingDataMap[time] = {};
      }
      
      existingDataMap[time][row.platform_id] = {
        sentiment: row.weighted_sentiment || 0.5,
        post_count: row.post_count || 0,
        comment_count: row.comment_count || 0,
        posts: (row.post_count || 0) + (row.comment_count || 0)
      };
    });
    
    // Create exactly 24 data points, filling missing hours with defaults
    const hourlyData = hourlyTimestamps.map(timestamp => {
      const platformData = {};
      
      // For each platform, use existing data or provide defaults
      platforms.forEach(platform => {
        if (existingDataMap[timestamp] && existingDataMap[timestamp][platform.id]) {
          platformData[platform.id] = existingDataMap[timestamp][platform.id];
        } else {
          // Default values for missing data
          platformData[platform.id] = {
            sentiment: 0.5,
            post_count: 0,
            comment_count: 0,
            posts: 0
          };
        }
      });
      
      return {
        time: timestamp,
        platforms: platformData
      };
    });
    
    // Create platform metadata
    const platformsMetadata = platforms.map(p => ({
      id: p.id,
      name: p.display_name,
      color: p.color
    }));
    
    return {
      data: hourlyData,
      events: events,
      platforms: platformsMetadata
    };
  } catch (error) {
    console.error('Error in getMultiPlatformHourlyDataUncached:', error);
    return {
      data: [],
      events: [],
      platforms: []
    };
  }
}

async function getMultiPlatformDailyAggregatedDataUncached(env, period) {
  try {
    // Get available platforms
    const platformsResult = await env.DB.prepare('SELECT id, display_name, color FROM platforms WHERE active = 1 ORDER BY id').all();
    const platforms = platformsResult.results;

    const dateCondition = getSummaryDateCondition(period);
    const stmt = period === 'all'
      ? env.DB.prepare(`
        SELECT
          month as bucket,
          platform_id,
          sentiment_sum / NULLIF(sentiment_weight, 0) as sentiment,
          post_count,
          comment_count,
          post_count + comment_count as total_posts
        FROM summary_sentiment_monthly
        ORDER BY month ASC, platform_id ASC
      `)
      : env.DB.prepare(`
        SELECT
          date as bucket,
          platform_id,
          sentiment_sum / NULLIF(sentiment_weight, 0) as sentiment,
          post_count,
          comment_count,
          post_count + comment_count as total_posts
        FROM summary_sentiment_daily
        WHERE ${dateCondition}
        ORDER BY date ASC, platform_id ASC
      `);

    const results = await stmt.all();

    // Get events for the selected period (with timezone buffer)
    const eventsStmt = period === 'all'
      ? env.DB.prepare(`
        SELECT id, title, description, event_date, event_type, url
        FROM events
        WHERE event_date <= datetime('now', '+2 hours')
        ORDER BY event_date ASC
      `)
      : env.DB.prepare(`
        SELECT id, title, description, event_date, event_type, url
        FROM events
        WHERE event_date >= datetime('now', '-${period === '7d' ? 7 : 30} days', '-2 hours')
          AND event_date <= datetime('now', '+2 hours')
        ORDER BY event_date ASC
      `);
    const eventsResults = await eventsStmt.all();

    // Transform events data
    const events = eventsResults.results.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      date: row.event_date,
      type: row.event_type,
      url: row.url
    }));

    // Group data by date/month bucket
    const bucketMap = {};
    results.results.forEach(row => {
      const bucket = row.bucket;
      if (!bucketMap[bucket]) {
        bucketMap[bucket] = {};
      }

      bucketMap[bucket][row.platform_id] = {
        sentiment: row.sentiment || 0.5,
        post_count: row.post_count || 0,
        comment_count: row.comment_count || 0,
        posts: row.total_posts || 0
      };
    });

    let buckets = Object.keys(bucketMap).sort();
    if (period === 'all') {
      const activePlatformIds = platforms.map(platform => platform.id);
      const firstCompleteBucketIndex = buckets.findIndex(bucket =>
        activePlatformIds.every(platformId => bucketMap[bucket][platformId])
      );

      if (firstCompleteBucketIndex > 0) {
        buckets = buckets.slice(firstCompleteBucketIndex);
      }
    }

    // Convert to array format
    const trendData = buckets.map(bucket => ({
      time: period === 'all' ? `${bucket}-01T00:00:00Z` : `${bucket}T00:00:00Z`,
      platforms: bucketMap[bucket]
    }));

    // Create platform metadata
    const platformsMetadata = platforms.map(p => ({
      id: p.id,
      name: p.display_name,
      color: p.color
    }));
    
    return {
      data: trendData,
      events: events,
      platforms: platformsMetadata
    };
  } catch (error) {
    console.error('Error in getMultiPlatformDailyAggregatedDataUncached:', error);
    return {
      data: [],
      events: [],
      platforms: []
    };
  }
}
