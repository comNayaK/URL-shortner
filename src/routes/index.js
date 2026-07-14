const express = require('express');
const { body, validationResult } = require('express-validator');
const { customAlphabet } = require('nanoid');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const validUrl = require('valid-url');
const Url = require('../models/Url');
const { baseUrl } = require('../config');
const auth = require('../middleware/auth');
const authRoutes = require('./auth');

const router = express.Router();
// 7-character alphanumeric generator matching original design
const getRequestBaseUrl = (req) => {
  const host = req.get('x-forwarded-host') || req.get('host');
  const protocol = req.get('x-forwarded-proto') || req.protocol;
  return `${protocol}://${host}`.replace(/\/$/, '');
};
const nanoid = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ', 7);

const RESERVED_ALIASES = ['api', 'auth', 'admin', 'login', 'register', 'dashboard', 'static', 'health'];

// Validation result helper
const validateRequest = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const details = errors.array().map(err => ({
      field: err.path,
      message: err.msg
    }));
    return res.status(400).json({
      error: 'Validation failed',
      details
    });
  }
  next();
};

// Mount authentication routes
router.use('/auth', authRoutes);

/**
 * Helper to cache a URL object in Redis
 */
async function cacheUrl(redis, urlDoc) {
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

  // Cache under bare code
  await redis.hset(`url:code:${urlDoc.code}`, data);
  // If custom alias, also cache under namespace
  if (urlDoc.alias) {
    await redis.hset(`url:ns:${urlDoc.username}:${urlDoc.alias.toLowerCase()}`, data);
  }
}

/**
 * Helper to invalidate Redis cache for a URL
 */
async function invalidateCache(redis, urlDoc) {
  await redis.del(`url:code:${urlDoc.code}`);
  if (urlDoc.alias) {
    await redis.del(`url:ns:${urlDoc.username}:${urlDoc.alias.toLowerCase()}`);
  }
}

/**
 * POST /api/shorten
 * Body: { type, longUrl?, alias?, access?, password?, links?: [{title, url}] }
 */
router.post(
  '/shorten',
  auth,
  [
    body('type')
      .isIn(['single', 'collection']).withMessage('Type must be either single or collection'),
    body('longUrl')
      .if(body('type').equals('single'))
      .trim()
      .notEmpty().withMessage('longUrl is required for single links')
      .isURL({ require_protocol: true }).withMessage('Please enter a valid HTTP/HTTPS URL'),
    body('alias')
      .optional({ checkFalsy: true })
      .trim()
      .isLength({ min: 3, max: 60 }).withMessage('Alias must be between 3 and 60 characters')
      .matches(/^[a-zA-Z0-9-]+$/).withMessage('Alias may only contain letters, numbers, and hyphens'),
    body('access')
      .optional()
      .isIn(['public', 'private', 'password']).withMessage('Access must be public, private, or password'),
    body('password')
      .if(body('access').equals('password'))
      .isLength({ min: 8 }).withMessage('Password must be at least 8 characters long'),
    body('links')
      .if(body('type').equals('collection'))
      .isArray({ min: 1, max: 50 }).withMessage('Collections must contain between 1 and 50 links'),
    body('links.*.title')
      .if(body('type').equals('collection'))
      .trim()
      .notEmpty().withMessage('Link title is required'),
    body('links.*.url')
      .if(body('type').equals('collection'))
      .trim()
      .isURL({ require_protocol: true }).withMessage('Please enter a valid HTTP/HTTPS URL for all links')
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const { type, longUrl, alias, access = 'public', password, links } = req.body;
      const redis = req.app.get('redis');
      const user = req.user;

      let customAlias = null;
      if (alias) {
        customAlias = alias.toLowerCase();
        
        // Reserved alias check
        if (RESERVED_ALIASES.includes(customAlias)) {
          return res.status(400).json({
            error: 'Reserved alias used',
            details: [{ field: 'alias', message: `The alias '${alias}' is reserved by the system.` }]
          });
        }

        // Unique check within user's namespace
        const existingAlias = await Url.findOne({ username: user.username, alias: customAlias });
        if (existingAlias) {
          return res.status(409).json({
            error: 'Alias already taken',
            details: [{ field: 'alias', message: 'You have already used this alias for another link.' }]
          });
        }
      }

      const code = nanoid();
      const requestBaseUrl = getRequestBaseUrl(req);
      let shortUrl;
      if (customAlias) {
        shortUrl = `${requestBaseUrl}/${user.username}/${customAlias}`;
      } else {
        shortUrl = `${requestBaseUrl}/${code}`;
      }

      let hashedPassword = null;
      if (access === 'password' && password) {
        hashedPassword = await bcrypt.hash(password, 10);
      }

      const urlData = {
        code,
        shortUrl,
        type,
        access,
        userId: user.id,
        username: user.username,
        clicks: 0
      };

      if (type === 'single') {
        urlData.longUrl = longUrl;
      } else {
        urlData.links = links.map(lnk => ({ title: lnk.title.trim(), url: lnk.url.trim() }));
      }

      if (customAlias) {
        urlData.alias = customAlias;
      }

      if (hashedPassword) {
        urlData.password = hashedPassword;
      }

      const created = await Url.create(urlData);
      
      // Seed Redis cache
      await cacheUrl(redis, created);
      await redis.set(`clicks:${code}`, '0');

      // Strip password before returning
      const responseObj = created.toObject();
      delete responseObj.password;

      return res.status(201).json(responseObj);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/urls
 * Returns: List of URLs created by the authenticated user
 */
router.get('/urls', auth, async (req, res, next) => {
  try {
    const urls = await Url.find({ userId: req.user.id }).sort({ createdAt: -1 });
    const redis = req.app.get('redis');

    const updatedUrls = await Promise.all(
      urls.map(async (url) => {
        const urlObj = url.toObject();
        // Remove password from payload
        delete urlObj.password;
        
        const cachedClicks = await redis.get(`clicks:${url.code}`);
        if (cachedClicks !== null) {
          urlObj.clicks = Math.max(url.clicks, parseInt(cachedClicks, 10));
        }
        return urlObj;
      })
    );

    return res.json(updatedUrls);
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/urls/:id
 * Body: { longUrl?, alias?, access?, password?, links? }
 */
router.put(
  '/urls/:id',
  auth,
  [
    body('longUrl')
      .optional()
      .trim()
      .isURL({ require_protocol: true }).withMessage('Please enter a valid HTTP/HTTPS URL'),
    body('alias')
      .optional({ checkFalsy: true })
      .trim()
      .isLength({ min: 3, max: 60 }).withMessage('Alias must be between 3 and 60 characters')
      .matches(/^[a-zA-Z0-9-]+$/).withMessage('Alias may only contain letters, numbers, and hyphens'),
    body('access')
      .optional()
      .isIn(['public', 'private', 'password']).withMessage('Access must be public, private, or password'),
    body('password')
      .optional({ checkFalsy: true })
      .isLength({ min: 8 }).withMessage('Password must be at least 8 characters long'),
    body('links')
      .optional()
      .isArray({ min: 1, max: 50 }).withMessage('Collections must contain between 1 and 50 links'),
    body('links.*.title')
      .optional()
      .trim()
      .notEmpty().withMessage('Link title is required'),
    body('links.*.url')
      .optional()
      .trim()
      .isURL({ require_protocol: true }).withMessage('Please enter a valid HTTP/HTTPS URL for all links')
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const { longUrl, alias, access, password, links } = req.body;
      const redis = req.app.get('redis');
      const user = req.user;

      const urlDoc = await Url.findById(id).select('+password');
      if (!urlDoc) {
        return res.status(404).json({ error: 'URL not found' });
      }

      // Check ownership
      if (urlDoc.userId.toString() !== user.id) {
        return res.status(403).json({ error: 'Access denied. You do not own this URL.' });
      }

      // Invalidate old cache key first
      await invalidateCache(redis, urlDoc);

      if (access) {
        urlDoc.access = access;
        if (access !== 'password') {
          urlDoc.password = undefined;
        } else if (password) {
          urlDoc.password = await bcrypt.hash(password, 10);
        }
      }

      if (alias !== undefined) {
        const requestBaseUrl = getRequestBaseUrl(req);
        if (alias === '') {
          urlDoc.alias = undefined;
          urlDoc.shortUrl = `${requestBaseUrl}/${urlDoc.code}`;
        } else {
          const customAlias = alias.toLowerCase();
          
          if (RESERVED_ALIASES.includes(customAlias)) {
            return res.status(400).json({
              error: 'Reserved alias used',
              details: [{ field: 'alias', message: 'This alias is reserved by the system.' }]
            });
          }

          if (customAlias !== urlDoc.alias) {
            const existingAlias = await Url.findOne({ username: user.username, alias: customAlias });
            if (existingAlias) {
              return res.status(409).json({
                error: 'Alias already taken',
                details: [{ field: 'alias', message: 'You have already used this alias.' }]
              });
            }
            urlDoc.alias = customAlias;
            urlDoc.shortUrl = `${requestBaseUrl}/${user.username}/${customAlias}`;
          }
        }
      }

      if (urlDoc.type === 'single' && longUrl) {
        urlDoc.longUrl = longUrl;
      } else if (urlDoc.type === 'collection' && links) {
        urlDoc.links = links.map(lnk => ({ title: lnk.title.trim(), url: lnk.url.trim() }));
      }

      await urlDoc.save();
      
      // Re-hydrate cache
      await cacheUrl(redis, urlDoc);

      const responseObj = urlDoc.toObject();
      delete responseObj.password;

      return res.json(responseObj);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * DELETE /api/urls/:id
 */
router.delete('/urls/:id', auth, async (req, res, next) => {
  try {
    const { id } = req.params;
    const redis = req.app.get('redis');
    const user = req.user;

    const urlDoc = await Url.findById(id);
    if (!urlDoc) {
      return res.status(404).json({ error: 'URL not found' });
    }

    if (urlDoc.userId.toString() !== user.id) {
      return res.status(403).json({ error: 'Access denied. You do not own this URL.' });
    }

    await invalidateCache(redis, urlDoc);
    await redis.del(`clicks:${urlDoc.code}`);
    await Url.deleteOne({ _id: id });

    return res.json({ message: 'Deleted successfully' });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/collections/details
 * Query parameters: username, alias
 * Retrieves type, access level, and links (only if public/private).
 */
router.get('/collections/details', async (req, res, next) => {
  try {
    const { username, alias } = req.query;
    if (!username || !alias) {
      return res.status(400).json({ error: 'Username and alias are required' });
    }

    const redis = req.app.get('redis');
    const lowerUsername = username.toLowerCase();
    const lowerAlias = alias.toLowerCase();

    // Check Redis cache first
    let cached = await redis.hgetall(`url:ns:${lowerUsername}:${lowerAlias}`);
    let urlDoc;
    if (Object.keys(cached).length > 0) {
      urlDoc = cached;
    } else {
      urlDoc = await Url.findOne({ username: lowerUsername, alias: lowerAlias });
    }

    if (!urlDoc) {
      return res.status(404).json({ error: 'Link curation not found' });
    }

    // Handle Private access rule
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
        return res.status(401).json({ error: 'This link is private.' });
      }
    }

    const response = {
      type: urlDoc.type,
      access: urlDoc.access,
      username: urlDoc.username,
      alias: urlDoc.alias
    };

    // If password is required, DO NOT send links/longUrl
    if (urlDoc.access === 'password') {
      return res.json(response);
    }

    // Public links/collections can return contents safely
    if (urlDoc.type === 'collection') {
      response.links = typeof urlDoc.links === 'string' ? JSON.parse(urlDoc.links) : urlDoc.links;
    } else {
      response.longUrl = urlDoc.longUrl;
    }

    return res.json(response);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/collections/verify
 * Verification for password-protected redirects/collections
 */
router.post(
  '/collections/verify',
  [
    body('username').trim().notEmpty().withMessage('Username is required'),
    body('alias').trim().notEmpty().withMessage('Alias is required'),
    body('password').notEmpty().withMessage('Password is required')
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const { username, alias, password } = req.body;
      const redis = req.app.get('redis');
      const ip = req.ip;

      const lowerUsername = username.toLowerCase();
      const lowerAlias = alias.toLowerCase();
      const rlKey = `pw_fail:${ip}:${lowerUsername}:${lowerAlias}`;

      // Rate limit check: 5 attempts max in 15 minutes (900 seconds)
      const fails = await redis.get(rlKey);
      if (fails && parseInt(fails, 10) >= 5) {
        const ttl = await redis.ttl(rlKey);
        res.setHeader('Retry-After', ttl > 0 ? ttl : 900);
        return res.status(429).json({
          error: 'Too many attempts. Try again in 15 minutes.',
          details: []
        });
      }

      const urlDoc = await Url.findOne({ username: lowerUsername, alias: lowerAlias }).select('+password');

      if (!urlDoc) {
        return res.status(404).json({ error: 'Link curation not found' });
      }

      // Extract hashed password (check if cached hash string, otherwise document field)
      const hashedPassword = urlDoc.password;
      if (!hashedPassword) {
        return res.status(400).json({ error: 'This link does not require a password' });
      }

      const isMatch = await bcrypt.compare(password, hashedPassword);
      if (!isMatch) {
        // Increment password fail count
        const newFails = await redis.incr(rlKey);
        if (newFails === 1) {
          await redis.expire(rlKey, 900);
        }
        
        return res.status(401).json({
          error: 'Incorrect password. Please try again.',
          details: []
        });
      }

      // Clear rate limit fail count on success
      await redis.del(rlKey);

      // Return details
      if (urlDoc.type === 'collection') {
        const linksList = typeof urlDoc.links === 'string' ? JSON.parse(urlDoc.links) : urlDoc.links;
        return res.json({ links: linksList });
      } else {
        return res.json({ redirect: urlDoc.longUrl });
      }
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
