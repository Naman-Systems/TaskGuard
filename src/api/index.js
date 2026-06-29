require('dotenv').config();
const express = require('express');
const enqueue = require('./routes/enqueue');
const inspect = require('./routes/inspect');

const app = express();
app.use(express.json({ limit: '64kb' }));

app.use((req, _res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
});

app.use('/jobs', enqueue);
app.use('/queue', inspect);

app.use((err, _req, res, _next) => {
  console.error(err.message);
  res.status(500).json({ error: 'internal server error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`api listening on port ${PORT}`);
});

module.exports = app;
