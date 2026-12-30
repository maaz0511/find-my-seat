require('dotenv').config();
const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.set('trust proxy', 1);
app.use(express.static(path.join(__dirname, 'public')));

// public: students look up only their own seat from the latest saved plan
const findLimiter = rateLimit({ windowMs: 5 * 60 * 1000, limit: 300 });
app.get('/api/seating.json', findLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    let id = String(req.query.id || '').trim().toUpperCase().slice(0, 40);
    if (!id) return res.status(400).json({ error: 'Number required' });
    // a roll number is converted to the enrollment number used as the key in the plan
    const match = await pool.query(
      `SELECT s->>'enrollment' AS enrollment FROM datasets, jsonb_array_elements(rows) s
       WHERE type = 'students' AND upper(s->>'roll') = $1 LIMIT 1`, [id]);
    if (match.rows[0]?.enrollment) id = match.rows[0].enrollment.toUpperCase();
    const { rows } = await pool.query(
      `SELECT plan->>'exam' AS exam, plan->>'session' AS session, plan->'rooms' AS rooms,
              plan->'students'->($1::text) AS list FROM seating_plans ORDER BY id DESC LIMIT 1`, [id]);
    if (!rows.length) return res.status(404).json({ error: 'Not published' });
    const { exam, session, rooms, list } = rows[0];
    const used = Object.fromEntries((list || []).map(x => [x[3], rooms[x[3]]]));
    res.json({ exam, session, rooms: used, students: list ? { [id]: list } : {} });
  } catch (err) {
    if (err.code === '42P01') return res.status(404).json({ error: 'Not published' });
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const port = process.env.PORT || 3001;
app.listen(port, () => console.log(`Find My Seat: http://localhost:${port}`));
module.exports = app;
