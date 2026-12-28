// server.js — Apex Evolution real multiplayer server
//
// RUN COMMANDS:
//   npm install
//   node server.js
//
// Persistence env (choose one; see README.md + supabase-schema.sql):
//   SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY  (Supabase REST, recommended)
//   DATABASE_URL                              (direct Postgres via pg)
//   neither                                   (local DATA_DIR/data.json fallback)
// Optional env: PORT=8080 (default), MAX_PLAYERS=120, DEBUG=1
//
// World: 62000 x 9800 (side-scrolling fish evolution).
// Server is authoritative for eat/kill/leaderboard; client-authoritative
// for position (validated for speed/teleport).

'use strict';
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const PORT            = process.env.PORT || 8080;
const MAX_PLAYERS     = parseInt(process.env.MAX_PLAYERS || '120', 10);
const DEBUG           = !!process.env.DEBUG;
const WORLD_W         = 74000;
const WORLD_H         = 9800;
const SKY_TOP         = -2800; // big sky (map patch): flyers go above y=0
const TICK_MS         = 50;        // 20Hz snapshot
const LEADERBOARD_MS  = 1000;      // 1Hz leaderboard
const HEARTBEAT_MS    = 10000;     // ping every 10s
const STALE_MS        = 30000;     // disconnect if no msg/pong for 30s
const SPAWN_PROTECT_MS= 3000;
const EAT_RATIO       = 1.15;      // bigger fish must be >= 1.15x victim radius
const MIN_RADIUS      = 8;
const MAX_RADIUS      = 400;
const TIER_R = [20, 26, 31, 39, 48, 59, 69, 81, 92, 104, 117, 134]; // smaller x0.75, matches client // fixed size per tier (client TIER_R)
const TIER_HP = [240, 320, 420, 560, 760, 1000, 1350, 1800, 2400, 3200, 4300, 5800];
const radiusForTier = (tier) => TIER_R[clamp(Math.floor(tier || 0), 0, TIER_R.length - 1)];
const MAX_SPEED       = 1400;      // px/s sanity clamp
const MAX_MSGS_PER_S  = 40;
const PROTO = 2;                 // protocol version (client join must match)
const TIER_XP_SRV = [0, 20, 45, 90, 170, 320, 580, 1050, 1850, 3200, 5500, 9500];
const XP_PER_MIN = 900;          // server XP sanity bucket
const RESUME_GRACE_MS = 15000;   // disconnect grace: same life on reconnect
const resumeSessions = new Map(); // resume token -> player        // rate limit per client

const log = (...a) => { if (DEBUG) console.log('[srv]', ...a); };
const err = (...a) => console.error('[srv]', ...a);

// ---------- State ----------
const players = new Map();   // id -> player

// ---------- Social: friends / day-night / coins / skins / missions ----------
// Adapted from DeepSeek friends-lobby-daynight-audio-shop server patch (file 11):
// its generic lobby/hello protocol did not match this server, so the systems
// were mapped onto the real join/state/respawn protocol. One shared world =
// one lobby; joining while a mutual friend is online spawns you near them,
// and mutual friends can never eat each other.
//
// Persistence (Render + Supabase): the whole social state (accounts,
// password hashes, session-token hashes, friends/requests, coins, skins,
// missions) is one JSONB row in public.apex_state. Modes, in order:
//   1. DATABASE_URL                         -> direct Postgres (pg)
//   2. SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY -> Supabase REST/PostgREST
//   3. neither / remote unavailable         -> local DATA_DIR/data.json
// The local file is also kept as a cache/backup when remote mode is on.
// Secrets live only in Render environment variables, never in the client.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const LOCAL_STATE_FILE = path.join(DATA_DIR, 'data.json');
const STATE_ID = String(process.env.APEX_STATE_ID || 'main').slice(0, 64);
const STATE_TABLE = /^[A-Za-z_][A-Za-z0-9_]*$/.test(process.env.SUPABASE_STATE_TABLE || '')
  ? process.env.SUPABASE_STATE_TABLE : 'apex_state';
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '';
let social = { accounts: {}, friends: {}, requests: {}, sessions: {} };
let persistenceMode = 'local';
let persistenceReady = false;
let pgPool = null;

function normalizeSocial(raw) {
  const out = { accounts: {}, friends: {}, requests: {}, sessions: {} };
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(out)) {
    if (raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k])) out[k] = raw[k];
  }
  const now = Date.now();
  for (const [th, sess] of Object.entries(out.sessions)) {
    if (!sess || !sess.user || !sess.exp || sess.exp < now) delete out.sessions[th];
  }
  return out;
}
function loadLocalSocial() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    return normalizeSocial(JSON.parse(fs.readFileSync(LOCAL_STATE_FILE, 'utf8')));
  } catch (e) { return normalizeSocial(null); }
}
social = loadLocalSocial();
function writeLocalSocial() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = LOCAL_STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(social));
    fs.renameSync(tmp, LOCAL_STATE_FILE);
  } catch (e) { err('local state save', e.message); }
}
async function supabaseRest(method, query, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${STATE_TABLE}${query}`, {
      method,
      signal: ctrl.signal,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Supabase REST ${res.status}: ${text.slice(0, 180)}`);
    return text ? JSON.parse(text) : null;
  } finally { clearTimeout(timer); }
}
async function loadRemoteSocial() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 8000,
      query_timeout: 8000,
      ssl: /supabase|sslmode=require/i.test(process.env.DATABASE_URL)
        ? { rejectUnauthorized: false } : undefined,
    });
    await pgPool.query(`create table if not exists public.${STATE_TABLE} (
      id text primary key, data jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now())`);
    const r = await pgPool.query(`select data from public.${STATE_TABLE} where id = $1`, [STATE_ID]);
    persistenceMode = 'postgres';
    return r.rows.length ? normalizeSocial(r.rows[0].data) : null;
  }
  if (SUPABASE_URL && SUPABASE_KEY) {
    const rows = await supabaseRest('GET', `?id=eq.${encodeURIComponent(STATE_ID)}&select=data`);
    persistenceMode = 'supabase-rest';
    return Array.isArray(rows) && rows.length ? normalizeSocial(rows[0].data) : null;
  }
  return undefined; // no remote configured
}
async function saveRemoteSocial(snapshot) {
  if (persistenceMode === 'postgres' && pgPool) {
    await pgPool.query(
      `insert into public.${STATE_TABLE} (id, data, updated_at) values ($1, $2::jsonb, now())
       on conflict (id) do update set data = excluded.data, updated_at = now()`,
      [STATE_ID, JSON.stringify(snapshot)]);
  } else if (persistenceMode === 'supabase-rest') {
    await supabaseRest('POST', '?on_conflict=id',
      [{ id: STATE_ID, data: snapshot, updated_at: new Date().toISOString() }]);
  }
}
let socialSaveTimer = null;
let remoteSaveTimer = null;
let remoteSaveInFlight = false;
let remoteSaveDirty = false;
let lastRemoteSaveErrorAt = 0;
async function flushRemoteSocial() {
  if (persistenceMode === 'local') return;
  if (remoteSaveInFlight) { remoteSaveDirty = true; return; }
  remoteSaveInFlight = true;
  remoteSaveDirty = false;
  try {
    await saveRemoteSocial(JSON.parse(JSON.stringify(social)));
  } catch (e) {
    if (Date.now() - lastRemoteSaveErrorAt > 30000) {
      lastRemoteSaveErrorAt = Date.now();
      err('remote state save (local cache kept)', e.message);
    }
  } finally {
    remoteSaveInFlight = false;
    if (remoteSaveDirty) flushRemoteSocial();
  }
}
function saveSocial() {
  clearTimeout(socialSaveTimer);
  socialSaveTimer = setTimeout(writeLocalSocial, 250);
  if (persistenceMode !== 'local') {
    clearTimeout(remoteSaveTimer);
    remoteSaveTimer = setTimeout(flushRemoteSocial, 750);
  }
}
async function initPersistence() {
  try {
    const remote = await loadRemoteSocial();
    if (remote === undefined) {
      console.log('[srv] persistence: local file (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL for Supabase)');
    } else if (remote) {
      social = remote;
      writeLocalSocial();
      console.log(`[srv] persistence: ${persistenceMode} (loaded ${Object.keys(social.accounts).length} accounts)`);
    } else {
      // First remote run: migrate whatever the local file already has.
      await saveRemoteSocial(JSON.parse(JSON.stringify(social)));
      console.log(`[srv] persistence: ${persistenceMode} (created state row, migrated ${Object.keys(social.accounts).length} local accounts)`);
    }
  } catch (e) {
    persistenceMode = 'local';
    if (pgPool) { try { await pgPool.end(); } catch (_) {} pgPool = null; }
    err('persistence init failed, falling back to local file', e.message);
  } finally { persistenceReady = true; }
}
const SKIN_PRICES = { normal: 0, ice: 60, pink: 80, gold: 100, lava: 120, neon: 200 };
const MISSION_DEFS = {
  orbs: { target: 15, reward: 15 }, land: { target: 1, reward: 15 },
  landAnimal: { target: 1, reward: 15 }, tier3: { target: 3, reward: 15 },
  fruit: { target: 1, reward: 15 }, bird: { target: 1, reward: 15 },
  birdForm: { target: 1, reward: 15 }, tunnel: { target: 1, reward: 15 },
};
const keyOf = (name) => String(name || '').trim().toLowerCase();
function ensureAccount(name) {
  const k = keyOf(name);
  if (!social.accounts[k]) {
    social.accounts[k] = { name, coins: 20, skins: ['normal'], equippedSkin: 'normal',
      missions: {}, lastLogin: new Date().toISOString().slice(0, 10) };
    social.friends[k] = social.friends[k] || [];
    saveSocial();
  } else {
    const today = new Date().toISOString().slice(0, 10);
    if (social.accounts[k].lastLogin !== today) {
      social.accounts[k].lastLogin = today;
      social.accounts[k].coins += 50; // daily login bonus
      saveSocial();
    }
    social.accounts[k].name = name;
  }
  return social.accounts[k];
}
// ---- Auth: password accounts (scrypt hash + session token, persisted) ----
function hashPassword(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}
function makeSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  const th = crypto.createHash('sha256').update(token).digest('hex');
  social.sessions[th] = { user: keyOf(username), exp: Date.now() + 30 * 24 * 3600 * 1000 };
  saveSocial();
  return token;
}
function userForToken(token) {
  if (!token) return null;
  const th = crypto.createHash('sha256').update(String(token)).digest('hex');
  const sess = (social.sessions || {})[th];
  if (!sess || sess.exp < Date.now()) return null;
  return sess.user;
}
function accountPayload(acc) {
  return { coins: acc.coins, skins: acc.skins, equippedSkin: acc.equippedSkin, missions: acc.missions };
}
function areMutualFriends(a, b) {
  const ka = keyOf(a), kb = keyOf(b);
  return ka !== kb && (social.friends[ka] || []).includes(kb) && (social.friends[kb] || []).includes(ka);
}
function onlineByName(name) {
  const k = keyOf(name);
  for (const p of players.values()) if (keyOf(p.name) === k) return p;
  return null;
}
function friendsPayload(name) {
  const k = keyOf(name);
  return {
    friends: (social.friends[k] || []).map(fk => ({
      username: (social.accounts[fk] || {}).name || fk,
      online: !!onlineByName(fk),
    })),
    incoming: (social.requests[k] || []).map(r => ({ from: (social.accounts[r.from] || {}).name || r.from })),
  };
}
function spawnNearFriend(player) {
  for (const fk of (social.friends[keyOf(player.name)] || [])) {
    const f = onlineByName(fk);
    if (f && f.id !== player.id && f.alive && areMutualFriends(player.name, f.name)) {
      return { x: clamp(f.x + 240, 100, WORLD_W - 100), y: clamp(f.y, SKY_TOP + 100, WORLD_H - 100), friend: f.name };
    }
  }
  return null;
}
// Day/night: 10 real minutes = 24 game hours, server-authoritative.
const DAY_CYCLE_MS = 10 * 60 * 1000;
const dayStartMs = Date.now() - DAY_CYCLE_MS * (9 / 24); // boot at 09:00 game time
function dayNightNow() {
  const frac = ((Date.now() - dayStartMs) % DAY_CYCLE_MS) / DAY_CYCLE_MS;
  const gameHour = frac * 24;
  const phase = gameHour >= 5 && gameHour < 7 ? 'dawn' : gameHour >= 7 && gameHour < 18 ? 'day'
    : gameHour >= 18 && gameHour < 20 ? 'dusk' : 'night';
  return { phase, gameHour: Math.round(gameHour * 100) / 100, cycleFrac: frac, cycleMs: DAY_CYCLE_MS, timestamp: Date.now() };
}
setInterval(() => { if (players.size) broadcast({ type: 'day_night', dayNight: dayNightNow() }); }, 5000);

const rateLimits = new Map(); // id -> { windowStart, count }
let nextId = 1;

// ---------- Utilities ----------
function clamp(v, a, b) {
  if (typeof v !== 'number' || !isFinite(v)) return a;
  return Math.max(a, Math.min(b, v));
}
function sanitizeName(raw) {
  if (typeof raw !== 'string') raw = '';
  let s = raw.replace(/[^\w\s\-_.]/g, '').trim().slice(0, 16);
  if (!s) s = 'Fish' + Math.floor(Math.random() * 9000 + 1000);
  // Ensure uniqueness
  const taken = new Set(Array.from(players.values()).map(p => p.name.toLowerCase()));
  let base = s, i = 1;
  while (taken.has(s.toLowerCase())) {
    s = base.slice(0, 13) + '_' + i;
    i++;
  }
  return s;
}
function sanitizeParty(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^\w\-]/g, '').trim().toLowerCase().slice(0, 12);
}
function randSpawn() {
  return {
    x: Math.floor(Math.random() * (WORLD_W - 2000)) + 1000,
    y: Math.floor(Math.random() * (WORLD_H - 1000)) + 500,
  };
}
function getPlayer(id) { return players.get(id); }
function publicPlayer(p) {
  return {
    id: p.id, n: p.name, x: p.x, y: p.y, vx: Math.round(p.vx||0), vy: Math.round(p.vy||0), a: p.angle,
    s: p.species, t: p.tier, r: p.radius,
    h: p.hp, mh: p.maxHp, sc: p.score,
    k: p.kills, v: p.alive ? 1 : 0, sk: p.skin || 'normal',
    sp: (Date.now() - p.spawnTime < SPAWN_PROTECT_MS) ? 1 : 0,
  };
}
function sendTo(id, obj) {
  const p = getPlayer(id);
  if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN) return;
  try { p.ws.send(JSON.stringify(obj)); } catch (e) { err('sendTo', e.message); }
}
function broadcast(obj, excludeId = null) {
  const raw = JSON.stringify(obj);
  for (const p of players.values()) {
    if (p.id === excludeId) continue;
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) continue;
    try { p.ws.send(raw); } catch (e) { err('broadcast', e.message); }
  }
}
function rateOk(id) {
  const now = Date.now();
  let rl = rateLimits.get(id);
  if (!rl || now - rl.windowStart > 1000) {
    rl = { windowStart: now, count: 0 };
    rateLimits.set(id, rl);
  }
  rl.count++;
  return rl.count <= MAX_MSGS_PER_S;
}

// ---------- Leaderboard ----------
function buildLeaderboard() {
  const arr = [];
  for (const p of players.values()) {
    arr.push({ n: p.name, s: p.species, t: p.tier, r: p.radius, sc: p.score, k: p.kills, id: p.id });
  }
  arr.sort((a, b) => b.sc - a.sc || b.r - a.r);
  return arr.slice(0, 20);
}
let lastLeaderboardJson = '';
function broadcastLeaderboard(force = false) {
  const lb = buildLeaderboard();
  const raw = JSON.stringify(lb);
  if (!force && raw === lastLeaderboardJson) return;
  lastLeaderboardJson = raw;
  broadcast({ type: 'leaderboard', entries: lb, t: Date.now() });
}

// ---------- Eat detection ----------
function checkEating() {
  const now = Date.now();
  const alive = [];
  for (const p of players.values()) {
    if (p.alive && p.ws && now - p.spawnTime >= SPAWN_PROTECT_MS) alive.push(p);
  }
  alive.sort((a, b) => b.radius - a.radius); // big first
  const eaten = new Set();
  for (let i = 0; i < alive.length; i++) {
    const big = alive[i];
    if (eaten.has(big.id)) continue;
    for (let j = i + 1; j < alive.length; j++) {
      const small = alive[j];
      if (eaten.has(small.id)) continue;
      if (big.radius < small.radius * EAT_RATIO) continue;
      if (big.party && small.party && big.party === small.party) continue; // party: no friendly fire
      if (areMutualFriends(big.name, small.name)) continue; // friends never hurt each other
      const dx = big.x - small.x;
      const dy = big.y - small.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= big.radius * 1.05) {
        // EAT
        small.alive = false;
        if (small.resume) resumeSessions.delete(small.resume);
        eaten.add(small.id);
        big.kills = (big.kills || 0) + 1;
        const gain = Math.floor(small.radius * 4 + small.score * 0.4 + 20);
        big.score = (big.score || 0) + gain; // XP/score only — eating never grows size
        big.radius = radiusForTier(big.tier);
        big.hp = Math.min(big.maxHp, big.hp + Math.floor(small.hp * 0.5));
        // notify
        sendTo(small.id, {
          type: 'death',
          by: { id: big.id, name: big.name },
          gainedBy: gain,
        });
        sendTo(big.id, {
          type: 'kill',
          victim: { id: small.id, name: small.name },
          gain,
        });
        broadcast({ type: 'eat', killer: big.name, victim: small.name, t: now });
        log(`EAT ${big.name}(${big.radius|0}) ate ${small.name}(${small.radius|0})`);
      }
    }
  }
  if (eaten.size > 0) broadcastLeaderboard(true);
  return eaten;
}

// ---------- Broadcast snapshot ----------
function broadcastSnapshot() {
  const now = Date.now();
  const list = [];
  for (const p of players.values()) {
    if (!p.alive) continue; // dead players not drawn by others
    list.push(publicPlayer(p));
  }
  // Send all (simple + robust). For large counts, switch to nearby filtering:
  // list = nearby(center, radius=3500, cap=60).
  broadcast({ type: 'snapshot', t: now, players: list });
}

// ---------- Tick loops ----------
setInterval(() => {
  if (players.size === 0) return;
  try {
    checkEating();
    broadcastSnapshot();
  } catch (e) { err('tick', e.message); }
}, TICK_MS);

setInterval(() => {
  if (players.size === 0) return;
  try { broadcastLeaderboard(); } catch (e) { err('lb', e.message); }
}, LEADERBOARD_MS);

setInterval(() => {
  const now = Date.now();
  for (const p of players.values()) {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) continue;
    try { p.ws.send(JSON.stringify({ type: 'ping', t: now })); } catch (e) {}
    if (now - p.lastSeen > STALE_MS) {
      log(`dropping stale ${p.name}`);
      try { p.ws.terminate(); } catch (e) {}
    }
  }
}, HEARTBEAT_MS);

// ---------- Server ----------
const httpServer = http.createServer((req, res) => {
  if (req.url === '/healthz' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, game: 'apex-evolution', persistence: persistenceMode,
      ready: persistenceReady, players: players.size }));
  } else if (req.url === '/' || req.url === '/index.html') {
    fs.readFile(path.join(__dirname, 'index.html'), (e, data) => {
      if (e) { res.writeHead(404); res.end('index.html not found'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  } else { res.writeHead(404); res.end('not found'); }
});
const wss = new WebSocket.Server({ server: httpServer, maxPayload: 8 * 1024 });
// Load Supabase state before accepting players, so a fresh Render instance
// cannot overwrite saved accounts with an empty local state.
initPersistence().finally(() => httpServer.listen(PORT));

httpServer.on('listening', () => console.log(`Apex Evolution MP: open http://localhost:${PORT}  (ws same port, world ${WORLD_W}x${WORLD_H}, max ${MAX_PLAYERS})`));
wss.on('error', e => err('server', e.message));

wss.on('connection', ws => {
  if (players.size >= MAX_PLAYERS) {
    try { ws.send(JSON.stringify({ type: 'error', message: 'Server full' })); } catch (e) {}
    ws.close();
    return;
  }
  let player = null;

  ws.on('pong', () => { if (player) player.lastSeen = Date.now(); });

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // ---- auth (register/login, before join) ----
    if (msg.type === 'auth_register' || msg.type === 'auth_login') {
      const rawName = String(msg.name || '').replace(/[^\w\s\-_.]/g, '').trim().slice(0, 16);
      const pass = String(msg.password || '');
      const reply = (o) => { try { ws.send(JSON.stringify(o)); } catch (e) {} };
      if (rawName.length < 3) { reply({ type: 'auth_result', ok: false, message: 'Username needs at least 3 characters' }); return; }
      if (pass.length < 6) { reply({ type: 'auth_result', ok: false, message: 'Password needs at least 6 characters' }); return; }
      const k = keyOf(rawName);
      const existing = social.accounts[k];
      if (msg.type === 'auth_register') {
        if (existing && existing.passHash) { reply({ type: 'auth_result', ok: false, message: 'Username taken — login instead' }); return; }
        const acc = ensureAccount(rawName); // claims legacy account, keeps skins/coins
        acc.salt = crypto.randomBytes(16).toString('hex');
        acc.passHash = hashPassword(pass, acc.salt);
        saveSocial();
        reply({ type: 'auth_result', ok: true, username: acc.name, token: makeSession(acc.name), account: accountPayload(acc) });
        return;
      }
      if (!existing || !existing.passHash) { reply({ type: 'auth_result', ok: false, message: 'No account — register first' }); return; }
      const given = Buffer.from(hashPassword(pass, existing.salt), 'hex');
      const stored = Buffer.from(existing.passHash, 'hex');
      if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
        reply({ type: 'auth_result', ok: false, message: 'Wrong password' }); return;
      }
      const acc = ensureAccount(existing.name);
      reply({ type: 'auth_result', ok: true, username: acc.name, token: makeSession(acc.name), account: accountPayload(acc) });
      return;
    }

    // ---- join ----
    if (msg.type === 'join') {
      if (player) return;
      if (msg.proto !== PROTO) {
        try { ws.send(JSON.stringify({ type: 'error', message: 'Game updated — please refresh the page' })); } catch (e) {}
        try { ws.close(4001, 'proto'); } catch (e) {}
        return;
      }
      // reconnect grace: resume token + same name = same life
      const resumeP = (typeof msg.resume === 'string') ? resumeSessions.get(msg.resume) : null;
      if (resumeP && !resumeP.ws && resumeP.alive &&
          keyOf(resumeP.name) === keyOf(String(msg.name||'').replace(/[^\w\s\-_.]/g,'').trim().slice(0,16))) {
        clearTimeout(resumeP.graceTimer);
        player = resumeP;
        player.ws = ws;
        player.lastSeen = Date.now();
        player.spawnTime = Date.now(); // brief spawn protection after reconnect
        player.pendingRespawn = true;  // allow teleport back to stored position
        const accR = ensureAccount(player.name);
        sendTo(player.id, {
          type: 'welcome', id: player.id, proto: PROTO, resume: player.resume, resumed: true,
          world: { w: WORLD_W, h: WORLD_H, skyTop: SKY_TOP },
          spawn: { x: player.x, y: player.y }, spawnFriend: null, tick: TICK_MS,
          account: { coins: accR.coins, skins: accR.skins, equippedSkin: accR.equippedSkin, missions: accR.missions },
          social: friendsPayload(player.name), dayNight: dayNightNow(),
        });
        broadcast({ type: 'join', id: player.id, name: player.name, t: Date.now() }, player.id);
        broadcastLeaderboard(true);
        log(`resume ${player.name} (${players.size} online)`);
        return;
      }
      const id = nextId++;
      const spawn = randSpawn();
      // Accept initial state (client may already have evolved)
      const x = clamp(msg.x ?? spawn.x, 0, WORLD_W);
      const y = clamp(msg.y ?? spawn.y, SKY_TOP, WORLD_H);
      const r = radiusForTier(clamp(msg.tier ?? 0, 0, 11)); // fixed size, client radius ignored
      const hp = clamp(msg.hp ?? 100, 0, 10000);
      player = {
        id, ws,
        name: sanitizeName(msg.name),
        x, y, vx: 0, vy: 0, angle: 0,
        species: typeof msg.species === 'string' ? msg.species.slice(0, 24) : 'clownfish',
        tier: clamp(msg.tier ?? 0, 0, 11),
        radius: r,
        hp,
        maxHp: clamp(msg.maxHp ?? Math.max(100, Math.floor(r * 3)), 1, 10000),
        score: clamp(msg.score ?? 0, 0, 1e9),
        alive: true,
        lastSeen: Date.now(),
        spawnTime: Date.now(),
        kills: 0,
        party: sanitizeParty(msg.party),
        pendingRespawn: false,
      };
      // Registered names need a valid session token (no impersonation)
      const joinAcc = social.accounts[keyOf(player.name)];
      if (joinAcc && joinAcc.passHash && userForToken(msg.token) !== keyOf(player.name)) {
        try { ws.send(JSON.stringify({ type: 'error', message: 'This username is registered — login with your password first' })); } catch (e) {}
        player = null;
        return;
      }
      player.skin = SKIN_PRICES[msg.skin] !== undefined ? msg.skin : 'normal';
      const acc = ensureAccount(player.name);
      if (!acc.skins.includes(player.skin)) player.skin = acc.equippedSkin || 'normal';
      player.resume = crypto.randomUUID();
      player.xpOk = TIER_XP_SRV[player.tier] || 0;
      player.xpBucket = XP_PER_MIN;
      player.xpAt = Date.now();
      resumeSessions.set(player.resume, player);
      players.set(id, player);
      const near = spawnNearFriend(player);
      if (near) { player.x = near.x; player.y = near.y; player.pendingRespawn = true; }
      sendTo(id, {
        type: 'welcome', id, proto: PROTO, resume: player.resume, resumed: false,
        world: { w: WORLD_W, h: WORLD_H, skyTop: SKY_TOP },
        spawn: { x: player.x, y: player.y }, spawnFriend: near ? near.friend : null, tick: TICK_MS,
        account: { coins: acc.coins, skins: acc.skins, equippedSkin: acc.equippedSkin, missions: acc.missions },
        social: friendsPayload(player.name), dayNight: dayNightNow(),
      });
      for (const fk of (social.friends[keyOf(player.name)] || [])) {
        const f = onlineByName(fk);
        if (f) sendTo(f.id, { type: 'friend_presence', username: player.name, online: true });
      }
      broadcast({ type: 'join', id, name: player.name, t: Date.now() }, id);
      broadcastLeaderboard(true);
      log(`join ${player.name} (${players.size} online)`);
      return;
    }

    if (!player) return; // must join first

    if (!rateOk(player.id)) return;
    const prevSeen = player.lastSeen;
    player.lastSeen = Date.now();

    // ---- state ----
    if (msg.type === 'state') {
      if (!player.alive) return; // ignore position updates while dead
      const dt = Math.max(0.001, Math.min(0.5, (Date.now() - prevSeen) / 1000)); // dt real între state-uri (înainte: lastSeen tocmai suprascris -> dt~0, rubber-band după lag)
      let nx = clamp(msg.x, 0, WORLD_W);
      let ny = clamp(msg.y, SKY_TOP, WORLD_H);
      // Speed/teleport validation
      const dx = nx - player.x, dy = ny - player.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const maxDist = MAX_SPEED * Math.max(dt, TICK_MS / 1000) * 1.5;
      if (dist > maxDist && !player.pendingRespawn) {
        const k = maxDist / dist;
        nx = player.x + dx * k;
        ny = player.y + dy * k;
      }
      player.pendingRespawn = false;
      player.x = nx; player.y = ny;
      player.vx = clamp(msg.vx ?? 0, -MAX_SPEED, MAX_SPEED);
      player.vy = clamp(msg.vy ?? 0, -MAX_SPEED, MAX_SPEED);
      player.angle = typeof msg.angle === 'number' && isFinite(msg.angle) ? msg.angle : player.angle;
      if (typeof msg.species === 'string') player.species = msg.species.slice(0, 24);
      // XP sanity: bucket refill, tier only rises with server-accepted XP
      {
        const nowXp = Date.now();
        player.xpBucket = Math.min(XP_PER_MIN,
          (player.xpBucket ?? XP_PER_MIN) + (nowXp - (player.xpAt || nowXp)) * XP_PER_MIN / 60000);
        player.xpAt = nowXp;
        if (typeof msg.lifeXp === 'number' && isFinite(msg.lifeXp)) {
          const want = msg.lifeXp - (player.xpOk || 0);
          const add = Math.max(0, Math.min(want, player.xpBucket));
          player.xpOk = (player.xpOk || 0) + add;
          player.xpBucket -= add;
        }
      }
      if (typeof msg.tier === 'number') {
        const wantTier = clamp(msg.tier, 0, 11);
        if (wantTier <= player.tier || (player.xpOk || 0) >= (TIER_XP_SRV[wantTier] ?? Infinity))
          player.tier = wantTier;
      }
      player.radius = radiusForTier(player.tier); // fixed size per tier, XP/eating never grows
      if (typeof msg.hp === 'number') player.hp = clamp(msg.hp, 0, player.maxHp);
      if (typeof msg.maxHp === 'number') player.maxHp = clamp(msg.maxHp, 1, 10000);
      if (typeof msg.score === 'number') player.score = clamp(msg.score, 0, 1e9);
      if (typeof msg.alive === 'boolean') player.alive = msg.alive;
      if (typeof msg.party === 'string') player.party = sanitizeParty(msg.party);
      if (typeof msg.skin === 'string' && SKIN_PRICES[msg.skin] !== undefined) player.skin = msg.skin;
      return;
    }

    // ---- respawn ----
    if (msg.type === 'respawn') {
      if (player.alive) return;
      const near = spawnNearFriend(player);
      const spawn = near || randSpawn();
      player.x = spawn.x;
      player.y = spawn.y;
      player.vx = 0; player.vy = 0;
      player.radius = radiusForTier(0);
      player.hp = TIER_HP[0];
      player.maxHp = TIER_HP[0];
      player.score = 0;
      player.tier = 0;
      player.xpOk = 0; player.xpBucket = XP_PER_MIN; player.xpAt = Date.now();
      player.kills = 0; // death loses all progress
      player.alive = true;
      player.spawnTime = Date.now();
      player.pendingRespawn = true;
      sendTo(player.id, { type: 'respawned', x: spawn.x, y: spawn.y, radius: radiusForTier(0), spawnFriend: near ? near.friend : null });
      broadcast({ type: 'respawned_other', id: player.id, name: player.name, t: Date.now() }, player.id);
      broadcastLeaderboard(true);
      log(`respawn ${player.name}`);
      return;
    }


    // ---- social: friends by username ----
    const myKey = keyOf(player.name);
    const acc = ensureAccount(player.name);
    const socialReply = (obj) => sendTo(player.id, obj);
    if (msg.type === 'friend_add') {
      const tk = keyOf(msg.username);
      if (!social.accounts[tk]) { socialReply({ type: 'friend_result', ok: false, message: 'User not found — they must join online once first' }); return; }
      if (tk === myKey) { socialReply({ type: 'friend_result', ok: false, message: 'Cannot add yourself' }); return; }
      if ((social.friends[myKey] || []).includes(tk)) { socialReply({ type: 'friend_result', ok: false, message: 'Already friends' }); return; }
      social.requests[tk] = social.requests[tk] || [];
      if (social.requests[tk].some(r => r.from === myKey)) { socialReply({ type: 'friend_result', ok: false, message: 'Request already pending' }); return; }
      social.requests[tk].push({ from: myKey, at: Date.now() });
      saveSocial();
      socialReply({ type: 'friend_result', ok: true, message: 'Request sent to ' + social.accounts[tk].name });
      const t = onlineByName(tk);
      if (t) sendTo(t.id, { type: 'friend_request', from: player.name });
      return;
    }
    if (msg.type === 'friend_accept' || msg.type === 'friend_decline') {
      const fk = keyOf(msg.from);
      const reqs = social.requests[myKey] || [];
      const i = reqs.findIndex(r => r.from === fk);
      if (i < 0) { socialReply({ type: 'friend_result', ok: false, message: 'No such request' }); return; }
      reqs.splice(i, 1);
      if (msg.type === 'friend_accept') {
        social.friends[myKey] = social.friends[myKey] || [];
        social.friends[fk] = social.friends[fk] || [];
        if (!social.friends[myKey].includes(fk)) social.friends[myKey].push(fk);
        if (!social.friends[fk].includes(myKey)) social.friends[fk].push(myKey);
        const f = onlineByName(fk);
        if (f) sendTo(f.id, { type: 'friend_added', username: player.name });
        socialReply({ type: 'friend_result', ok: true, message: 'Friend added: ' + ((social.accounts[fk] || {}).name || fk) });
      }
      saveSocial();
      socialReply({ type: 'friends_list_result', social: friendsPayload(player.name) });
      return;
    }
    if (msg.type === 'friend_remove') {
      const tk = keyOf(msg.username);
      social.friends[myKey] = (social.friends[myKey] || []).filter(f => f !== tk);
      social.friends[tk] = (social.friends[tk] || []).filter(f => f !== myKey);
      saveSocial();
      socialReply({ type: 'friends_list_result', social: friendsPayload(player.name) });
      return;
    }
    if (msg.type === 'friends_list') {
      socialReply({ type: 'friends_list_result', social: friendsPayload(player.name) });
      return;
    }
    if (msg.type === 'join_friend') {
      const f = onlineByName(msg.username);
      if (!f || !areMutualFriends(player.name, f.name)) { socialReply({ type: 'friend_result', ok: false, message: 'Friend is offline' }); return; }
      player.x = clamp(f.x + 240, 100, WORLD_W - 100);
      player.y = clamp(f.y, SKY_TOP + 100, WORLD_H - 100);
      player.pendingRespawn = true; // bypass teleport validation once
      socialReply({ type: 'teleport', x: player.x, y: player.y, friend: f.name });
      return;
    }
    // ---- coins / skins / missions (server-validated) ----
    if (msg.type === 'coin_earn') {
      const amount = Math.max(0, Math.min(100, Math.floor(msg.amount || 0)));
      if (amount > 0) { acc.coins += amount; saveSocial(); }
      socialReply({ type: 'coin_update', coins: acc.coins });
      return;
    }
    if (msg.type === 'skin_buy' || msg.type === 'skin_unlock' || msg.type === 'skin_equip') {
      const skinId = String(msg.skin || '');
      const price = SKIN_PRICES[skinId];
      if (price === undefined) { socialReply({ type: 'skin_result', ok: false, message: 'Unknown skin' }); return; }
      if (msg.type === 'skin_buy' && !acc.skins.includes(skinId)) {
        if (acc.coins < price) { socialReply({ type: 'skin_result', ok: false, message: 'Not enough coins (' + price + ')' }); return; }
        acc.coins -= price; acc.skins.push(skinId);
      }
      if (msg.type === 'skin_unlock' && !acc.skins.includes(skinId)) acc.skins.push(skinId);
      if (msg.type === 'skin_equip' && !acc.skins.includes(skinId)) {
        socialReply({ type: 'skin_result', ok: false, message: 'You do not own this skin' }); return;
      }
      acc.equippedSkin = skinId; player.skin = skinId; saveSocial();
      socialReply({ type: 'skin_result', ok: true, skin: skinId, coins: acc.coins, skins: acc.skins, equippedSkin: skinId });
      return;
    }
    if (msg.type === 'mission_progress' || msg.type === 'mission_claim') {
      const def = MISSION_DEFS[String(msg.mission || '')];
      if (!def) return;
      const prog = acc.missions[msg.mission] || { value: 0, claimed: false };
      prog.value = Math.max(prog.value, Math.max(0, Math.floor(msg.value || 0)));
      if (msg.type === 'mission_claim' && !prog.claimed && prog.value >= def.target) {
        prog.claimed = true; acc.coins += def.reward;
        socialReply({ type: 'coin_update', coins: acc.coins });
      }
      acc.missions[msg.mission] = prog; saveSocial();
      return;
    }

    // ---- pong (client ack) ----
    if (msg.type === 'pong') {
      player.lastSeen = Date.now();
      return;
    }
  });

  ws.on('close', () => {
    if (!player || player.ws !== ws) return;
    const p = player;
    p.ws = null; p.vx = 0; p.vy = 0;
    rateLimits.delete(p.id);
    // 15s grace: reconnect with resume token keeps the same life
    p.graceTimer = setTimeout(() => {
      if (p.ws) return;
      players.delete(p.id);
      if (p.resume) resumeSessions.delete(p.resume);
      for (const fk of (social.friends[keyOf(p.name)] || [])) {
        const f = onlineByName(fk);
        if (f) sendTo(f.id, { type: 'friend_presence', username: p.name, online: false });
      }
      broadcast({ type: 'leave', id: p.id, name: p.name, t: Date.now() });
      broadcastLeaderboard(true);
      log(`leave ${p.name} (${players.size} online)`);
    }, RESUME_GRACE_MS);
    log(`disconnect grace ${p.name}`);
  });

  ws.on('error', e => err('ws', e.message));
});

// Graceful shutdown (Render sends SIGTERM on redeploy/restart)
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nShutting down (${signal})...`);
  clearTimeout(socialSaveTimer);
  clearTimeout(remoteSaveTimer);
  writeLocalSocial();
  try { await Promise.race([flushRemoteSocial(), new Promise(r => setTimeout(r, 3000))]); } catch (e) {}
  if (pgPool) { try { await pgPool.end(); } catch (e) {} }
  wss.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', e => err('uncaught', e.stack || e.message));
process.on('unhandledRejection', e => err('unhandled', String(e)));