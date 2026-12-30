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
    const id = String(req.query.id || '').trim().toUpperCase().slice(0, 40);
    if (!id) return res.status(400).json({ error: 'Number required' });
    // accept either roll number or enrollment number
    const found = await pool.query(
      `SELECT s AS student FROM datasets, jsonb_array_elements(rows) s
       WHERE type = 'students' AND $1 IN (upper(trim(s->>'roll')), upper(trim(s->>'enrollment'))) LIMIT 1`, [id]);
    const student = found.rows[0]?.student || null;
    const keys = [id, student?.enrollment, student?.roll].filter(Boolean).map(k => k.toUpperCase());
    const { rows } = await pool.query(
      `SELECT p.plan->>'exam' AS exam, p.plan->>'session' AS session, p.plan->'rooms' AS rooms,
        (SELECT p.plan->'students'->k FROM unnest($1::text[]) k WHERE p.plan->'students' ? k LIMIT 1) AS list
       FROM seating_plans p ORDER BY p.id DESC LIMIT 1`, [keys]);
    if (!rows.length) return res.status(404).json({ error: 'Not published' });
    const { exam, session, rooms, list } = rows[0];
    const subjects = (await pool.query(`SELECT rows FROM datasets WHERE type = 'subjects'`)).rows[0]?.rows || [];
    const names = new Map(subjects.map(s => [String(s.code).toUpperCase().trim(), s.name]));
    const papers = (list || []).map(([key, time, paper, room, seat]) => {
      const [date, shift] = key.split(', shift ');
      const d = new Date(date + ' 00:00 UTC');
      return {
        date, shift, time, room, seat, layout: rooms[room],
        day: isNaN(d) ? '' : d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
        courses: String(paper).split('/').map(c => ({ code: c.trim(), name: names.get(c.trim().toUpperCase()) || '' }))
      };
    });
    res.json({ exam, session, student, papers });
  } catch (err) {
    if (err.code === '42P01') return res.status(404).json({ error: 'Not published' });
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const port = process.env.PORT || 3001;
app.listen(port, () => console.log(`Find My Seat: http://localhost:${port}`));
module.exports = app;
