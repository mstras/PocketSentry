const http = require('http');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const { Store, SESSION_MS } = require('./store');
const { generateCode, normalizeCode, PairingCodes, RateLimiter } = require('./codes');
const { Hub } = require('./hub');
const { createIceServers } = require('./turn');

const COOKIE = 'pocketsentry_session';
const MINUTE = 60 * 1000;
const MIN_PASSWORD = 10;

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

const cleanName = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
const text = (value) => (typeof value === 'string' ? value : '');

// Accepts what people paste (https://host, wss://host/ws) and returns http(s)://host.
function cleanServerUrl(value) {
  try {
    const url = new URL(text(value).trim().replace(/^ws(s?):/i, 'http$1:'));
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/ws$/, '');
  } catch {
    return null;
  }
}

function createServer({
  dataDir,
  publicUrl = '',
  trustProxy = 'loopback, linklocal, uniquelocal',
  pairingTtlMs = 5 * MINUTE,
  heartbeatMs = 30000,
  turn = {},
  log = console.log,
} = {}) {
  const store = new Store(dataDir);
  const hub = new Hub(store, createIceServers({ dataDir, log, ...turn }));
  const pairing = new PairingCodes(pairingTtlMs);
  const loginLimit = new RateLimiter(10, 15 * MINUTE);
  const pairLimit = new RateLimiter(10, 15 * MINUTE);
  const pairLimitAll = new RateLimiter(100, 5 * MINUTE); // across all addresses

  // Only somebody who can read the server log can create the admin account.
  const setupCode = store.hasUser() ? null : generateCode();
  if (setupCode) log(`No admin account yet. Open the dashboard and use setup code: ${setupCode}`);

  // Cross-site pages must not be able to use the login cookie.
  function sameOrigin(req) {
    const { origin } = req.headers;
    if (!origin) return true;
    try {
      const { host } = new URL(origin);
      const allowed = [req.headers.host, req.headers['x-forwarded-host']];
      if (publicUrl) allowed.push(new URL(publicUrl).host);
      return allowed.includes(host);
    } catch {
      return false;
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; " +
        "connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use(express.static(path.join(__dirname, 'public')));
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));

  // Phones redeem a pairing code here. No login: the code is the proof.
  app.post('/api/pair', (req, res) => {
    if (!pairLimit.allow(req.ip) || !pairLimitAll.allow('all')) {
      return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
    }
    const entry = pairing.redeem(req.body?.code);
    if (!entry) return res.status(400).json({ error: 'That code is wrong, used or expired.' });
    pairLimit.reset(req.ip);
    const device = store.createDevice(entry.name || cleanName(req.body?.model) || 'Phone');
    log(`Paired device "${device.name}"`);
    hub.notifyPaired(device);
    res.json({ deviceId: device.id, name: device.name, key: device.key });
  });

  const api = express.Router();
  app.use('/api', api);

  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && !sameOrigin(req)) {
      return res.status(403).json({ error: 'Request blocked: it came from another site. Check PUBLIC_URL.' });
    }
    next();
  });

  function startSession(req, res, userId) {
    res.cookie(COOKIE, store.createSession(userId), {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.secure,
      maxAge: SESSION_MS,
    });
  }

  api.get('/status', (req, res) => {
    const session = store.getSession(readCookie(req, COOKIE));
    res.json({
      needsSetup: !store.hasUser(),
      username: session?.username ?? null,
      publicUrl: session ? publicUrl : undefined,
    });
  });

  api.post('/setup', async (req, res) => {
    if (store.hasUser()) return res.status(409).json({ error: 'Setup is already done. Sign in instead.' });
    if (!loginLimit.allow(req.ip)) {
      return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
    }
    if (!setupCode) {
      return res.status(409).json({ error: 'Restart the server to get a setup code in its log.' });
    }
    if (normalizeCode(req.body?.setupCode) !== normalizeCode(setupCode)) {
      return res.status(403).json({ error: 'Wrong setup code. Look for it in the server log.' });
    }
    const username = cleanName(req.body?.username);
    const password = text(req.body?.password);
    if (!username) return res.status(400).json({ error: 'Choose a username.' });
    if (password.length < MIN_PASSWORD || password.length > 200) {
      return res.status(400).json({ error: `Use a password of ${MIN_PASSWORD} to 200 characters.` });
    }
    const userId = await store.createFirstUser(username, password);
    if (!userId) return res.status(409).json({ error: 'Setup is already done. Sign in instead.' });
    loginLimit.reset(req.ip);
    startSession(req, res, userId);
    res.json({ ok: true });
  });

  api.post('/login', async (req, res) => {
    if (!loginLimit.allow(req.ip)) {
      return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
    }
    const password = text(req.body?.password).slice(0, 200);
    const userId = await store.verifyUser(cleanName(req.body?.username), password);
    if (!userId) return res.status(401).json({ error: 'Wrong username or password.' });
    loginLimit.reset(req.ip);
    startSession(req, res, userId);
    res.json({ ok: true });
  });

  // Everything below needs a login.
  api.use((req, res, next) => {
    req.session = store.getSession(readCookie(req, COOKIE));
    if (!req.session) return res.status(401).json({ error: 'Please sign in.' });
    next();
  });

  api.post('/logout', (req, res) => {
    store.deleteSession(req.session.id);
    hub.disconnectSession(req.session.id);
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict' });
    res.json({ ok: true });
  });

  api.post('/pairing-codes', async (req, res) => {
    const serverUrl = cleanServerUrl(req.body?.serverUrl);
    if (!serverUrl) return res.status(400).json({ error: 'Enter an address like https://sentry.example.com' });
    const { code, expiresAt } = pairing.create(cleanName(req.body?.name));
    const link = `pocketsentry://pair?server=${encodeURIComponent(serverUrl)}&code=${code}`;
    const qr = await QRCode.toDataURL(link, { margin: 2, width: 480 });
    res.json({ code, expiresInMs: expiresAt - Date.now(), serverUrl, qr });
  });

  api.patch('/devices/:id', (req, res) => {
    const name = cleanName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'Enter a name.' });
    if (!store.renameDevice(req.params.id, name)) return res.status(404).json({ error: 'Device not found.' });
    hub.broadcastDevices();
    res.json({ ok: true });
  });

  api.delete('/devices/:id', (req, res) => {
    if (!store.deleteDevice(req.params.id)) return res.status(404).json({ error: 'Device not found.' });
    hub.disconnectDevice(req.params.id);
    res.json({ ok: true });
  });

  api.use((_req, res) => res.status(404).json({ error: 'Not found.' }));

  app.use((err, _req, res, _next) => {
    if (!err.status || err.status >= 500) console.error(err);
    res.status(err.status || 500).json({ error: 'The server could not handle that request.' });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const reject = (status, headers = '') => {
      socket.end(`HTTP/1.1 ${status}\r\n${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`);
    };

    if (req.url.split('?')[0] !== '/ws') return reject('404 Not Found');

    // Phones send "Authorization: Bearer <deviceId>.<key>"; browsers send the login cookie.
    const { authorization } = req.headers;
    if (authorization) {
      const [, id, key] = /^Bearer ([^.\s]+)\.(\S+)$/.exec(authorization) || [];
      if (!id || !store.verifyDevice(id, key)) {
        // The header tells the app this came from PocketSentry and not from a proxy's own login.
        return reject('401 Unauthorized', 'X-PocketSentry: unpaired\r\n');
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        accept(ws);
        hub.addDevice(ws, id);
      });
      return;
    }

    if (!sameOrigin(req)) return reject('403 Forbidden');
    const session = store.getSession(readCookie(req, COOKIE));
    if (!session) return reject('401 Unauthorized');
    wss.handleUpgrade(req, socket, head, (ws) => {
      accept(ws);
      ws.sessionId = session.id;
      hub.addViewer(ws);
    });
  });

  function accept(ws) {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => ws.terminate());
  }

  // Drops dead mobile connections and browsers whose login has ended.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
      } else if (ws.sessionId && !store.isSessionActive(ws.sessionId)) {
        ws.close(4001, 'Signed out');
      } else {
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();

  async function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    // Socket close handlers still write to the store, so it has to close last.
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    store.close();
  }

  return { server, store, setupCode, close };
}

module.exports = { createServer, cleanServerUrl };
