// language: JavaScript, file: server.js, runtime: Node.js 18+
// D3stroyer Panel Server — sem token, sem crypto
'use strict';

const fs   = require('fs');
const http = require('http');
const path = require('path');

const PORT = process.env.PORT || 3000;

let currentState = {
  schemaVersion: 1,
  aimbotEnabled: false, aimbotPull: false, aimLock2x: false,
  noRecoil: false, visibleCheck: false, pullUp: false,
  ignoreBots: false, ignoreKnocked: false, showAimbotFov: false,
  aimbotType: 'safe', aimbotTarget: 'neck',
  aimbotFov: 360, aimbotMaxDistance: 200,
  recoilControl: 100, pullUpHeight: 0.5, pullUpTime: 50, aimbotDelay: 0,
  silentEnabled: false, silentFov: 90, silentMaxDistance: 200,
  noFireDelay: false, weaponAttributes: false, weaponAttributesLevel: 1,
  espEnabled: false, espWatermark: false, espEnemies: false,
  espWeapon: false, espSnapLines: false, espHealthBar: false,
  espBox: false, espBoxFilled: false, espName: false,
  espDistance: false, espSkeleton: false,
  espWeaponStyle: 'none', espSnapLinesPosition: 'none',
  espHealthBarStyle: 'none', espBoxStyle: 'none',
  espRenderDistance: 140, espTextSize: 15, espThickness: 1,
  chamsEnabled: false, chamsAggressive: false,
  streamMode: false, frameRate: 240,
  updatedAt: Date.now()
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS });
  res.end(JSON.stringify(body));
}

function getBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 65536) req.destroy(); });
    req.on('end',  () => { try { resolve(JSON.parse(buf)); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

function serveFile(res, filePath, ct) {
  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': ct });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
}

http.createServer(async (req, res) => {
  const url    = req.url.split('?')[0];
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }

  // agente lê daqui
  if (url === '/api/state' && method === 'GET') {
    return json(res, 200, { state: currentState });
  }

  // painel escreve aqui
  if (url === '/api/update' && method === 'POST') {
    const body = await getBody(req);
    currentState = { ...currentState, ...body, updatedAt: Date.now() };
    console.log(`[${new Date().toLocaleTimeString('pt-BR')}] Estado atualizado pelo painel.`);
    return json(res, 200, { success: true });
  }

  // frontend
  if (url === '/' || url === '/index.html') {
    return serveFile(res, path.join(__dirname, 'public', 'index.html'), 'text/html');
  }

  res.writeHead(404); res.end();

}).listen(PORT, () => {
  console.log('='.repeat(50));
  console.log('  D3STROYER PANEL SERVER');
  console.log('='.repeat(50));
  console.log(`Porta: ${PORT}`);
  console.log(`Painel: http://localhost:${PORT}`);
  console.log('');
});
