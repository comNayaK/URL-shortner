const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const morgan = require('morgan');
const helmet = require('helmet');
const cors = require('cors');
const Redis = require('ioredis');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const Url = require('./models/Url');
const User = require('./models/User');
const apiRoutes = require('./routes');
const { port, mongoUri, redisUrl } = require('./config');

async function syncClicksToMongo(redis, code, redisClicks) {
  try {
    const urlDoc = await Url.findOne({ code });
    if (urlDoc) {
      const delta = redisClicks - urlDoc.lastSyncedClicks;
      if (delta > 0) {
        await Url.updateOne(
          { code },
          {
            $inc: { clicks: delta },
            $set: { lastSyncedClicks: redisClicks, lastSyncedAt: new Date() }
          }
        );
      }
    }
  } catch (err) {
    console.error('Error syncing clicks inline:', err);
  }
}

async function handleShortRedirect(req, res, next, code) {
  try {
    const r = req.app.get('redis');

    // Click deduplication (30s TTL check)
    const ip = req.ip;
    const ua = req.headers['user-agent'] || '';
    const cleanIp = ip.replace(/[^a-zA-Z0-9]/g, '');
    const cleanUa = ua.replace(/[^a-zA-Z0-9]/g, '').substring(0, 50);
    const dedupKey = `dedup:${cleanIp}-${cleanUa}:${code}`;
    const isDuplicate = await r.get(dedupKey);

    // Fetch details
    let cached = await r.hgetall(`url:code:${code}`);
    let urlDoc;
    if (Object.keys(cached).length > 0) {
      urlDoc = cached;
    } else {
      urlDoc = await Url.findOne({ code });
      if (!urlDoc) return res.status(404).send('This link doesn\'t exist or has been removed.');

      const data = {
        id: urlDoc._id.toString(),
        code: urlDoc.code,
        longUrl: urlDoc.longUrl || '',
        shortUrl: urlDoc.shortUrl,
        clicks: urlDoc.clicks.toString(),
        userId: urlDoc.userId.toString(),
        username: urlDoc.username,
        type: urlDoc.type,
        access: urlDoc.access,
        alias: urlDoc.alias || '',
        links: JSON.stringify(urlDoc.links || [])
      };
      await r.hset(`url:code:${code}`, data);
      urlDoc = data;
    }

    if (urlDoc.access === 'private') {
      const authHeader = req.headers.authorization || req.query.token;
      let authenticated = false;
      let tokenVal = null;
      if (authHeader) {
        tokenVal = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;
      }
      if (tokenVal) {
        try {
          const decoded = jwt.verify(tokenVal, process.env.JWT_SECRET || 'fallback_jwt_secret');
          if (decoded.id === urlDoc.userId) {
            authenticated = true;
          }
        } catch (e) {}
      }
      if (!authenticated) {
        return res.status(401).send('This link is private.');
      }
    }

    // Track click
    if (!isDuplicate) {
      const clicks = await r.incr(`clicks:${code}`);
      await r.setex(dedupKey, 30, '1');

      if (clicks % 10 === 0) {
        await syncClicksToMongo(r, code, clicks);
      }
    }

    if (urlDoc.access === 'password') {
      return res.redirect(`/collection.html?u=${urlDoc.username}&a=${urlDoc.alias || ''}&gate=1`);
    }

    if (urlDoc.type === 'collection') {
      return res.redirect(`/collection.html?u=${urlDoc.username}&a=${urlDoc.alias || ''}`);
    }

    return res.redirect(urlDoc.longUrl);
  } catch (err) {
    next(err);
  }
}

async function handleCustomRedirectOrCollection(req, res, next, username, alias) {
  try {
    const r = req.app.get('redis');
    const lowerUsername = username.toLowerCase();
    const lowerAlias = alias.toLowerCase();

    // Click deduplication
    const ip = req.ip;
    const ua = req.headers['user-agent'] || '';
    const cleanIp = ip.replace(/[^a-zA-Z0-9]/g, '');
    const cleanUa = ua.replace(/[^a-zA-Z0-9]/g, '').substring(0, 50);
    const dedupKey = `dedup:${cleanIp}-${cleanUa}:${lowerUsername}-${lowerAlias}`;
    const isDuplicate = await r.get(dedupKey);

    // Fetch details
    let cached = await r.hgetall(`url:ns:${lowerUsername}:${lowerAlias}`);
    let urlDoc;
    if (Object.keys(cached).length > 0) {
      urlDoc = cached;
    } else {
      urlDoc = await Url.findOne({ username: lowerUsername, alias: lowerAlias });
      if (!urlDoc) return res.status(404).send('This link doesn\'t exist or has been removed.');

      const data = {
        id: urlDoc._id.toString(),
        code: urlDoc.code,
        longUrl: urlDoc.longUrl || '',
        shortUrl: urlDoc.shortUrl,
        clicks: urlDoc.clicks.toString(),
        userId: urlDoc.userId.toString(),
        username: urlDoc.username,
        type: urlDoc.type,
        access: urlDoc.access,
        alias: urlDoc.alias || '',
        links: JSON.stringify(urlDoc.links || [])
      };
      await r.hset(`url:ns:${lowerUsername}:${lowerAlias}`, data);
      urlDoc = data;
    }

    if (urlDoc.access === 'private') {
      const authHeader = req.headers.authorization || req.query.token;
      let authenticated = false;
      let tokenVal = null;
      if (authHeader) {
        tokenVal = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;
      }
      if (tokenVal) {
        try {
          const decoded = jwt.verify(tokenVal, process.env.JWT_SECRET || 'fallback_jwt_secret');
          if (decoded.id === urlDoc.userId) {
            authenticated = true;
          }
        } catch (e) {}
      }
      if (!authenticated) {
        return res.status(401).send('This link is private.');
      }
    }

    // Track click
    if (!isDuplicate) {
      const clicks = await r.incr(`clicks:${urlDoc.code}`);
      await r.setex(dedupKey, 30, '1');

      if (clicks % 10 === 0) {
        await syncClicksToMongo(r, urlDoc.code, clicks);
      }
    }

    if (urlDoc.access === 'password') {
      return res.redirect(`/collection.html?u=${urlDoc.username}&a=${urlDoc.alias}&gate=1`);
    }

    if (urlDoc.type === 'collection') {
      return res.redirect(`/collection.html?u=${urlDoc.username}&a=${urlDoc.alias}`);
    }

    return res.redirect(urlDoc.longUrl);
  } catch (err) {
    next(err);
  }
}

async function start() {
  const app = express();

  app.set('trust proxy', true);

  // Core middlewares
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
          fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com", "data:"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
        },
      },
    })
  );
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(morgan('dev'));

  // DB connections
  await mongoose.connect(mongoUri, {});
  const redis = new Redis(redisUrl);
  app.set('redis', redis);

  // Sync existing user accounts to Redis usernames Set for O(1) route lookup
  try {
    const existingUsers = await User.find({}).select('username');
    for (const u of existingUsers) {
      await redis.sadd('usernames', u.username.toLowerCase());
    }
  } catch (err) {
    console.error('Error pre-seeding usernames to Redis:', err);
  }

  // Rate limiting setup
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand: (...args) => redis.call(...args),
    }),
  });

  const authLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 15,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand: (...args) => redis.call(...args),
      prefix: 'rl-auth:',
    }),
  });

  // Apply rate limiters
  app.use('/api/auth', authLimiter);
  app.use('/api', apiLimiter);

  // Health
  app.get('/health', (_req, res) => res.json({ ok: true }));

  // Serve static files from root /public
  app.use(express.static(path.join(__dirname, '../public')));

  // API routes
  app.use('/api', apiRoutes);

  // Split Routing Disambiguator: GET /:identifier
  app.get('/:identifier', async (req, res, next) => {
    try {
      const { identifier } = req.params;
      const r = req.app.get('redis');
      const lowerId = identifier.toLowerCase();

      // Check if it matches a known username
      const isUsername = await r.sismember('usernames', lowerId);
      if (isUsername) {
        return res.status(404).send('Please provide a link alias path (e.g., /username/alias)');
      }

      // Treat as standard code
      return await handleShortRedirect(req, res, next, identifier);
    } catch (err) {
      next(err);
    }
  });

  // Custom Redirect / Collection view: GET /:username/:alias
  app.get('/:username/:alias', async (req, res, next) => {
    try {
      const { username, alias } = req.params;
      return await handleCustomRedirectOrCollection(req, res, next, username, alias);
    } catch (err) {
      next(err);
    }
  });

  // Background clicks sync sweep (every 60 seconds)
  setInterval(async () => {
    try {
      const keys = await redis.keys('clicks:*');
      const now = new Date();
      for (const key of keys) {
        const code = key.split(':')[1];
        const redisClicks = parseInt(await redis.get(key), 10) || 0;
        
        const urlDoc = await Url.findOne({ code });
        if (urlDoc) {
          const delta = redisClicks - urlDoc.lastSyncedClicks;
          const secondsSinceLastSync = (now - new Date(urlDoc.lastSyncedAt)) / 1000;
          
          if (delta > 0 && (delta >= 10 || secondsSinceLastSync >= 60)) {
            await Url.updateOne(
              { code },
              {
                $inc: { clicks: delta },
                $set: { lastSyncedClicks: redisClicks, lastSyncedAt: now }
              }
            );
          }
        }
      }
    } catch (err) {
      console.error('Error running background click sync job:', err);
    }
  }, 60000);

  // Error handler
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  });

  app.listen(port, () => {
    console.log(`URL Shortener listening on port ${port}`);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
