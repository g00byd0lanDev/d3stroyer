// D3stroyer — Remote Control Server
// language: Node.js, file: server-d3stroyer.js, runtime: Node 18+, Express 4
// npm install express cookie-parser uuid
//
// Deploy: railway / qualquer Node host
// SETUP:
//   1. node keygen.js  → gera private-key.pem
//   2. node server-d3stroyer.js

'use strict';

const crypto       = require('crypto');
const fs           = require('fs');
const express      = require('express');
const cookieParser = require('cookie-parser');
const { randomUUID } = require('crypto');
const path         = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Chave privada ECDSA ─────────────────────────────────────────────────────
let PRIVATE_KEY;
try {
    PRIVATE_KEY = process.env.STATE_PRIVATE_KEY
        ? Buffer.from(process.env.STATE_PRIVATE_KEY, 'base64').toString('utf8')
        : fs.readFileSync(path.join(__dirname, 'private-key.pem'), 'utf8');
} catch (_) {
    console.error('[ERRO] private-key.pem não encontrado. Execute: node keygen.js');
    process.exit(1);
}

const LEASE_MS = 60_000;

// ─── In-memory stores ────────────────────────────────────────────────────────
const tokens     = new Map();   // token => { clientName, createdAt }
const sessions   = new Map();   // sessionId => { token, clientName, createdAt }
const gameStates = new Map();   // token => { features, config }
const agentMeta  = new Map();   // token => { lastSeen, version }
const stateVer   = new Map();   // token => { seq, lastPollSeq }

let maintenanceMode = false;
let discordUrl      = '';

// Seed inicial de desenvolvimento
tokens.set('D3S-ALPHA', { clientName: 'Cliente Alpha', createdAt: Date.now() });
tokens.set('D3S-BETA',  { clientName: 'Cliente Beta',  createdAt: Date.now() });

// ─── Default state — alinhado com a UI do D3stroyer ─────────────────────────
function defaultState() {
    return {
        features: {
            // Aimbot
            aimbotEnabled:    false,
            aimbotPull:       false,
            aimLock2x:        false,
            noRecoil:         false,
            visibleCheck:     false,
            pullUp:           false,
            ignoreBots:       false,
            ignoreKnocked:    false,
            showAimbotFov:    false,
            silentAimbot:     false,
            noFireDelay:      false,
            weaponAttributes: false,
            // ESP / Visuais
            espEnemies:       false,
            espWatermark:     false,
            espWeapon:        false,
            espSnapLines:     false,
            espHealthBar:     false,
            espBox:           false,
            espBoxFilled:     false,
            espName:          false,
            espDistance:      false,
            espSkeleton:      false,
            // Chams
            chamsEnabled:     false,
            chamsAggressive:  false,
            // Sistema
            streamMode:       false,
        },
        config: {
            // Aimbot
            aimbotType:           0,    // 0=Safe 1=Rage
            aimbotTarget:         0,    // 0=Pescoço 1=Peito0 2=Peito1 3=Peito2 4=Peito3 5=Peito4 6=Aleatório
            aimbotFov:            360,
            aimbotMaxDistance:    200,
            aimbotRecoilPct:      100,
            aimbotDelayMs:        0,
            // Silent Aim
            silentFov:            90,
            silentDistance:       200,
            // Weapon Attributes
            attributeLevel:       1,
            // ESP
            espWeaponStyle:       0,    // 0=Nenhum 1=Texto 2=Ícone 3=Ambos
            espSnapLinesPos:      0,    // 0=Nenhum 1=Topo 2=Base
            espHealthBarStyle:    0,    // 0=Nenhum 1=Esq 2=Dir 3=Topo 4=Base 5=Texto
            espBoxStyle:          1,    // 0=Nenhum 1=Completa 2=Cantos 3=Preenchida
            espRenderDistance:    140,
            espTextSize:          15,
            espThickness:         1,
            // Sistema
            frameRate:            240,
        }
    };
}

function getState(token) {
    if (!gameStates.has(token)) gameStates.set(token, defaultState());
    return gameStates.get(token);
}

function getVer(token) {
    if (!stateVer.has(token)) stateVer.set(token, { seq: 0, lastPollSeq: -1 });
    return stateVer.get(token);
}

function bump(token) { getVer(token).seq++; }

function agentOnline(token) {
    const m = agentMeta.get(token);
    return m ? (Date.now() - m.lastSeen) < 8000 : false;
}

// ─── ECDSA signed state payload ──────────────────────────────────────────────
function buildSignedState(token) {
    const { features, config } = getState(token);
    const flat = {
        schemaVersion: 1,
        updatedAt: Date.now(),
        ...features,
        ...config,
    };
    const payload   = Buffer.from(JSON.stringify(flat)).toString('base64');
    const clientId  = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    const nonce     = crypto.randomBytes(16).toString('hex');
    const issuedAt  = Date.now();
    const expiresAt = issuedAt + LEASE_MS;
    const message   = `v1\n${clientId}\n${issuedAt}\n${expiresAt}\n${nonce}\n${payload}`;
    const signature = crypto.sign('sha256', Buffer.from(message, 'utf8'), {
        key: PRIVATE_KEY,
        dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    return {
        _secure: { v: 1, client: clientId, issuedAt, expiresAt, nonce, payload, signature }
    };
}

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

function requireSession(req, res, next) {
    const sid = req.cookies?.pfSession;
    const session = sid ? sessions.get(sid) : null;
    if (!session) return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    req.session = session;
    next();
}

function agentAuth(req, res) {
    const token = req.headers['x-token'];
    if (!token || !tokens.has(token)) {
        res.status(403).json({ error: 'Token inválido.' });
        return null;
    }
    return token;
}

// ─── App status (público) ────────────────────────────────────────────────────
app.get('/api/app-status', (_req, res) => {
    res.json({ maintenanceMode, discordUrl });
});

// ─── Auth ─────────────────────────────────────────────────────────────────────
app.post('/api/login', (req, res) => {
    const { token } = req.body || {};
    if (!token || typeof token !== 'string')
        return res.status(400).json({ error: 'Token obrigatório.' });

    const upper = token.trim().toUpperCase();
    const entry = tokens.get(upper);
    if (!entry)
        return res.status(401).json({ error: 'Token inválido. Verifique e tente novamente.' });

    const sid = randomUUID();
    sessions.set(sid, { token: upper, clientName: entry.clientName, createdAt: Date.now() });
    res.cookie('pfSession', sid, {
        httpOnly: true, sameSite: 'strict', maxAge: 7 * 24 * 60 * 60 * 1000
    });
    res.json({
        clientName: entry.clientName,
        agentOnline: agentOnline(upper),
        menuState: getState(upper),
    });
});

app.post('/api/logout', requireSession, (req, res) => {
    sessions.delete(req.cookies.pfSession);
    res.clearCookie('pfSession');
    res.json({ ok: true });
});

// ─── Status polling (painel web) ─────────────────────────────────────────────
app.get('/api/status', requireSession, (req, res) => {
    const { token, clientName } = req.session;
    res.json({
        clientName,
        agentOnline: agentOnline(token),
        menuState: getState(token),
    });
});

// ─── Feature toggle ───────────────────────────────────────────────────────────
app.post('/api/feature/:name', requireSession, (req, res) => {
    const { name } = req.params;
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean')
        return res.status(400).json({ error: 'Campo "enabled" obrigatório.' });

    const state = getState(req.session.token);
    if (!Object.prototype.hasOwnProperty.call(state.features, name))
        return res.status(404).json({ error: `Feature desconhecida: ${name}` });

    state.features[name] = enabled;
    bump(req.session.token);
    res.json({ ok: true });
});

// ─── Config update ────────────────────────────────────────────────────────────
app.post('/api/config', requireSession, (req, res) => {
    const updates = req.body || {};
    const state   = getState(req.session.token);
    for (const [key, val] of Object.entries(updates)) {
        if (Object.prototype.hasOwnProperty.call(state.config, key))
            state.config[key] = Number(val);
    }
    bump(req.session.token);
    res.json({ config: state.config });
});

// ─── Agent poll (gourp-agent-v1 protocol) ────────────────────────────────────
app.get('/api/agent/poll', (req, res) => {
    const token = agentAuth(req, res);
    if (!token) return;

    agentMeta.set(token, { lastSeen: Date.now(), version: req.headers['x-agent-version'] || '?' });

    const ver       = getVer(token);
    const hasUpdate = ver.seq !== ver.lastPollSeq;
    const response  = { success: true, hasUpdate };
    if (hasUpdate) {
        response.state    = buildSignedState(token);
        ver.lastPollSeq   = ver.seq;
    }
    res.json(response);
});

// ─── Admin ────────────────────────────────────────────────────────────────────
// Em produção: proteger com middleware de senha ou IP whitelist

app.get('/admin/tokens', (_req, res) => {
    res.json([...tokens.entries()].map(([t, v]) => ({ token: t, ...v })));
});

app.post('/admin/tokens', (req, res) => {
    const { clientName } = req.body || {};
    if (!clientName) return res.status(400).json({ error: 'clientName obrigatório.' });
    const token = 'D3S-' + randomUUID().toUpperCase().replace(/-/g, '').slice(0, 8);
    tokens.set(token, { clientName, createdAt: Date.now() });
    res.json({ token, clientName });
});

app.delete('/admin/tokens/:token', (req, res) => {
    tokens.delete(req.params.token.toUpperCase());
    res.json({ ok: true });
});

app.post('/admin/maintenance', (req, res) => {
    const { active, discordUrl: url } = req.body || {};
    maintenanceMode = Boolean(active);
    if (url !== undefined) discordUrl = url;
    res.json({ maintenanceMode, discordUrl });
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
    console.log(`D3stroyer server :${PORT}`);
    console.log('Tokens seed: D3S-ALPHA | D3S-BETA');
});
