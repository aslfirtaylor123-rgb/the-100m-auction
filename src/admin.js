// Host-only data admin: refresh, review flagged positions, edit mappings, CSV import/export.
import crypto from 'node:crypto';
import express from 'express';
import { overrideKey } from './data/dataService.js';
import { POSITIONS } from './shared/formation.js';
import { DEFAULT_MODE, MODES, isMode } from './shared/modes.js';

const modeOf = (req) => {
  const m = String(req.query.mode || req.body?.mode || DEFAULT_MODE);
  return isMode(m) ? m : DEFAULT_MODE;
};

const TOKEN_TTL_MS = 12 * 3600 * 1000;

function sign(secret, exp) {
  return crypto.createHmac('sha256', secret).update(`admin:${exp}`).digest('base64url');
}

export function adminRouter({ config, data, safeEqual }) {
  const r = express.Router();
  const attempts = new Map();

  r.use((req, res, next) => {
    if (!config.adminPassword) return res.status(503).json({ ok: false, error: 'The admin page is disabled. Set ADMIN_PASSWORD in your .env file and restart.' });
    next();
  });

  r.post('/login', (req, res) => {
    const n = (attempts.get(req.ip) || 0) + 1;
    attempts.set(req.ip, n);
    setTimeout(() => attempts.set(req.ip, Math.max(0, (attempts.get(req.ip) || 1) - 1)), 60_000).unref?.();
    if (n > 10) return res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute.' });
    if (!safeEqual(req.body?.password || '', config.adminPassword)) return res.status(401).json({ ok: false, error: 'Wrong password.' });
    const exp = Date.now() + TOKEN_TTL_MS;
    res.json({ ok: true, token: `${exp}.${sign(config.sessionSecret, exp)}` });
  });

  r.use((req, res, next) => {
    const raw = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const [exp, sig] = raw.split('.');
    if (!exp || !sig || Number(exp) < Date.now() || !safeEqual(sig, sign(config.sessionSecret, exp))) {
      return res.status(401).json({ ok: false, error: 'Please sign in again.' });
    }
    next();
  });

  r.get('/status', (req, res) =>
    res.json({ ok: true, status: data.status(modeOf(req)), modes: MODES.map((m) => ({ id: m.id, name: m.name, kind: m.kind })), summary: data.modesSummary(), positions: POSITIONS }),
  );

  r.post('/refresh', async (req, res) => {
    const out = await data.refresh(modeOf(req));
    res.status(out.ok ? 200 : 502).json(out);
  });

  r.post('/source', (req, res) => {
    try {
      data.setActiveSource(modeOf(req), req.body?.kind);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  r.get('/players', (req, res) => {
    const mode = modeOf(req);
    const pool = data.pool({ mode });
    if (!pool) return res.json({ ok: true, players: [] });
    const overrides = data.overrides();
    res.json({
      ok: true,
      meta: pool.meta,
      players: pool.players.map((p) => ({
        key: overrideKey(p, mode),
        id: p.id,
        code: p.code,
        rank: p.rank,
        name: p.name,
        fullName: p.fullName,
        club: p.club,
        points: p.points,
        minutes: p.minutes,
        elementType: p.elementType,
        era: p.era || null,
        clubName: p.clubName,
        positions: p.positions,
        posSource: p.posSource,
        needsReview: p.needsReview,
        note: p.posNote,
        providerPosition: p.providerPosition || null,
        overridden: overrides.has(overrideKey(p, mode)),
      })),
    });
  });

  r.put('/positions/:key', (req, res) => {
    try {
      const positions = data.setOverride(String(req.params.key), Array.isArray(req.body?.positions) ? req.body.positions : [], req.body?.name || null);
      res.json({ ok: true, positions });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  r.delete('/positions/:key', (req, res) => {
    data.clearOverride(String(req.params.key));
    res.json({ ok: true });
  });

  r.post('/import', (req, res) => {
    const { csv, type, season, filename } = req.body || {};
    if (!csv || typeof csv !== 'string') return res.status(400).json({ ok: false, errors: ['No CSV supplied.'] });
    const out = data.importCsv(csv, { type: type === 'dataset' ? 'dataset' : 'positions', mode: modeOf(req), season, filename });
    res.status(out.ok ? 200 : 400).json(out);
  });

  r.get('/export.csv', (req, res) => {
    const mode = modeOf(req);
    const csv = data.exportCsv(mode);
    if (!csv) return res.status(404).send('No data yet');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${mode}-top300.csv"` });
    res.send('﻿' + csv);
  });

  return r;
}
