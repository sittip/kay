// File: backend/api/index.js
// Vercel Serverless Function: every path is rewritten here (vercel.json) and served by the Nest app
// built into dist/ by `npm run vercel-build`.
const { handler } = require('../dist/serverless');

module.exports = handler;
