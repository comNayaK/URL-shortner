const mongoose = require('mongoose');

const UrlSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, index: true },
  longUrl: { type: String, required: false }, // Null/omitted for collections
  shortUrl: { type: String, required: true },
  clicks: { type: Number, default: 0 },

  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  username: { type: String, required: true }, // Denormalized for routing efficiency

  type: { type: String, enum: ['single', 'collection'], default: 'single' },
  alias: { type: String, sparse: true },
  access: { type: String, enum: ['public', 'private', 'password'], default: 'public' },
  password: { type: String, required: false, select: false }, // bcrypt hash; excluded by default

  links: [{
    title: { type: String, required: true },
    url: { type: String, required: true }
  }],

  createdAt: { type: Date, default: Date.now },
  lastSyncedClicks: { type: Number, default: 0 }, // Click count at last Redis sync
  lastSyncedAt: { type: Date, default: Date.now }
});

// Compound unique index: same alias allowed across different users
UrlSchema.index({ username: 1, alias: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Url', UrlSchema);
