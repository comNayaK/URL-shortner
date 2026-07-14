const express = require('express');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const User = require('../models/User');

const router = express.Router();

const generateToken = (user) => {
  return jwt.sign(
    { id: user._id, username: user.username },
    process.env.JWT_SECRET || 'fallback_jwt_secret',
    { expiresIn: '7d' }
  );
};

// Helper middleware for validation results
const validateFields = (req, res, next) => {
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

/**
 * POST /api/auth/register
 * Body: { username, email, password }
 */
router.post(
  '/register',
  [
    body('username')
      .trim()
      .isLength({ min: 3, max: 30 }).withMessage('Username must be between 3 and 30 characters')
      .matches(/^[a-zA-Z0-9_]+$/).withMessage('Username may only contain letters, numbers, and underscores'),
    body('email')
      .trim()
      .isEmail().withMessage('Please enter a valid email address')
      .normalizeEmail(),
    body('password')
      .isLength({ min: 8 }).withMessage('Password must be at least 8 characters long')
  ],
  validateFields,
  async (req, res, next) => {
    try {
      const { username, email, password } = req.body;
      const lowerUsername = username.toLowerCase();

      // Check if username already exists
      const usernameExists = await User.findOne({ username: lowerUsername });
      if (usernameExists) {
        return res.status(409).json({
          error: 'Username already in use',
          details: [{ field: 'username', message: 'Username is already taken' }]
        });
      }

      // Check if email already exists
      const emailExists = await User.findOne({ email });
      if (emailExists) {
        return res.status(409).json({
          error: 'Email already in use',
          details: [{ field: 'email', message: 'Email is already taken' }]
        });
      }

      const user = await User.create({ username: lowerUsername, email, password });
      
      // Save username to Redis set for route disambiguation
      const redis = req.app.get('redis');
      await redis.sadd('usernames', lowerUsername);

      const token = generateToken(user);

      return res.status(201).json({
        user: { id: user._id, username: user.username, email: user.email },
        token
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/auth/login
 * Body: { email, password }
 */
router.post(
  '/login',
  [
    body('email').trim().notEmpty().withMessage('Email is required'),
    body('password').notEmpty().withMessage('Password is required')
  ],
  validateFields,
  async (req, res, next) => {
    try {
      const { email, password } = req.body;

      const user = await User.findOne({ email });
      if (!user) {
        return res.status(401).json({
          error: 'Invalid credentials',
          details: []
        });
      }

      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        return res.status(401).json({
          error: 'Invalid credentials',
          details: []
        });
      }

      const token = generateToken(user);

      return res.json({
        user: { id: user._id, username: user.username, email: user.email },
        token
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
