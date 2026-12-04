// ProfewFree — Remote Control Server
// language: Node.js, file: server.js, runtime: Node 18+, Express 4
// npm install express cookie-parser uuid

'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const { randomUUID } = require('crypto');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── In-memory stores ───────────────────────────────────────────────────────

// tokens: token => { clientName, createdAt }
const tokens = new Map([
  ['PROFEW-ALPHA', { clientName: 'Cliente Alpha', createdAt: Date.now() }],
  ['PROFEW-BETA',  { clientName: 'Cliente Beta',  createdAt: Date.now() }],
]);

// sessions: sessionId => { token, clientName, createdAt }
const sessions = new Map();

// per-token game state: token => { features: {}, config: {} }
const gameStates = new Map();

// agent state: token => { online: bool, lastSeen: number }
const agentStates = new Map();

// app-level config
let maintenanceMode = false;
let discordUrl = '';

// ─── Default state ───────────────────────────────────────────────────────────

function defaultState() {
  return {
    features: {
      aimbotEnabled:    false,
      autoHeadshot:     false,
      noRecoil:         false,
      bonePrediction:   false,
      ignoreKnocked:    false,
      ignoreBots:       false,
      visibleCheck:     false,
      espEnemies:       false,
      espBox:           false,
      espSkeleton:      false,
      espHealthBar:     false,
      espName:          false,
      espDistance:      false,
      espWeapon:        false,
      espSnapLines:     false,
      chamsEnabled:     false,
      speedHack:        false,
      noGrass:          false,
      wideFov:          false,
      antiAfk:          false,
      streamMode:       false,
    },
    config: {
      aimbotTarget:         0,  // 0=Head 1=Neck 2=Chest 3=Auto
      aimbotFov:            90,
      aimbotSmooth:         5,
      snapDistance:         200,
      espBoxStyle:          1,  // 0=None 1=Full 2=Corner 3=Filled
      espHealthBarStyle:    1,
      espRenderDistance:    140,
      espTextSize:          14,
      espThickness:         1,
      frameRate:            60,
      speedMultiplier:      120, // %
    }
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getSession(req) {
  const sid = req.cookies?.pfSession;
  if (!sid) return null;
  return sessions.get(sid) || null;
}

function getState(token) {
  if (!gameStates.has(token)) gameStates.set(token, defaultState());
  return gameStates.get(token);
}

function agentOnline(token) {
  const a = agentStates.get(token);
  if (!a) return false;
  return (Date.now() - a.lastSeen) < 8000; // 8s timeout
}

// ─── Middleware ───────────────────────────────────────────────────────────────

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

function requireSession(req, res, next) {
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: 'Token inválido ou sessão expirada.' });
  req.session = session;
  next();
}

// ─── App status (public) ─────────────────────────────────────────────────────

app.get('/api/app-status', (req, res) => {
  res.json({ maintenanceMode, discordUrl });
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

app.post('/api/login', (req, res) => {
  const { token } = req.body || {};
  if (!token || typeof token !== 'string') return res.status(400).json({ error: 'Token obrigatório.' });

  const upper = token.trim().toUpperCase();
  const entry = tokens.get(upper);
  if (!entry) return res.status(401).json({ error: 'Token inválido. Verifique e tente novamente.' });

  const sid = randomUUID();
  sessions.set(sid, { token: upper, clientName: entry.clientName, createdAt: Date.now() });

  res.cookie('pfSession', sid, {
    httpOnly: true,
    sameSite: 'strict',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 dias
  });

  const state = getState(upper);
  res.json({
    clientName: entry.clientName,
    agentOnline: agentOnline(upper),
    menuState: state,
  });
});

app.post('/api/logout', requireSession, (req, res) => {
  const sid = req.cookies.pfSession;
  sessions.delete(sid);
  res.clearCookie('pfSession');
  res.json({ ok: true });
});

// ─── Status polling ───────────────────────────────────────────────────────────

app.get('/api/status', requireSession, (req, res) => {
  const { token, clientName } = req.session;
  const state = getState(token);
  res.json({
    clientName,
    agentOnline: agentOnline(token),
    menuState: state,
  });
});

// ─── Feature toggle ───────────────────────────────────────────────────────────

app.post('/api/feature/:name', requireSession, (req, res) => {
  const { name } = req.params;
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Campo "enabled" obrigatório.' });

  const state = getState(req.session.token);
  if (!Object.prototype.hasOwnProperty.call(state.features, name))
    return res.status(404).json({ error: `Feature desconhecida: ${name}` });

  state.features[name] = enabled;
  res.json({ ok: true });
});

// ─── Config update ────────────────────────────────────────────────────────────

app.post('/api/config', requireSession, (req, res) => {
  const updates = req.body || {};
  const state = getState(req.session.token);

  for (const [key, val] of Object.entries(updates)) {
    if (Object.prototype.hasOwnProperty.call(state.config, key)) {
      state.config[key] = Number(val);
    }
  }
  res.json({ config: state.config });
});

// ─── Agent endpoints (called by cheat client, not browser) ───────────────────

// POST /agent/heartbeat  body: { token }
app.post('/agent/heartbeat', (req, res) => {
  const { token } = req.body || {};
  if (!tokens.has(token)) return res.status(401).json({ error: 'Token inválido.' });
  agentStates.set(token, { online: true, lastSeen: Date.now() });
  const state = getState(token);
  res.json({ ok: true, menuState: state });
});

// POST /agent/update  body: { token, features?, config? }
// cheat client can push its own state back up
app.post('/agent/update', (req, res) => {
  const { token, features, config } = req.body || {};
  if (!tokens.has(token)) return res.status(401).json({ error: 'Token inválido.' });

  agentStates.set(token, { online: true, lastSeen: Date.now() });
  const state = getState(token);
  if (features && typeof features === 'object') Object.assign(state.features, features);
  if (config  && typeof config  === 'object') Object.assign(state.config,   config);
  res.json({ ok: true });
});

// ─── Admin endpoints (proteger com IP whitelist ou senha em prod) ─────────────

// GET  /admin/tokens — lista tokens
app.get('/admin/tokens', (req, res) => {
  const list = [...tokens.entries()].map(([t, v]) => ({ token: t, ...v }));
  res.json(list);
});

// POST /admin/tokens  body: { clientName }  — cria token
app.post('/admin/tokens', (req, res) => {
  const { clientName } = req.body || {};
  if (!clientName) return res.status(400).json({ error: 'clientName obrigatório.' });
  const token = 'PF-' + randomUUID().toUpperCase().replace(/-/g, '').slice(0, 10);
  tokens.set(token, { clientName, createdAt: Date.now() });
  res.json({ token, clientName });
});

// DELETE /admin/tokens/:token
app.delete('/admin/tokens/:token', (req, res) => {
  tokens.delete(req.params.token.toUpperCase());
  res.json({ ok: true });
});

// POST /admin/maintenance  body: { active, discordUrl? }
app.post('/admin/maintenance', (req, res) => {
  const { active, discordUrl: url } = req.body || {};
  maintenanceMode = Boolean(active);
  if (url !== undefined) discordUrl = url;
  res.json({ maintenanceMode, discordUrl });
});

// ─── Start ───────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`ProfewFree server running on :${PORT}`);
  console.log('Tokens de teste: PROFEW-ALPHA | PROFEW-BETA');
});
