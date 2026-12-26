const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const WebSocket = require('ws');
const { createServer, cleanServerUrl } = require('../app');
const { createIceServers } = require('../turn');

const PASSWORD = 'correct horse battery';

async function start(t, options = {}) {
  const instance = createServer({ log: () => {}, ...options });
  instance.server.listen(0, '127.0.0.1');
  await once(instance.server, 'listening');
  t.after(() => instance.close());
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  let cookie = '';
  const api = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', cookie, ...headers },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json(), setCookie: set };
  };
  return { ...instance, base, api, cookie: () => cookie };
}

const setup = (s) =>
  s.api('POST', '/api/setup', { setupCode: s.setupCode, username: 'michael', password: PASSWORD });

async function pair(s, name) {
  const { body } = await s.api('POST', '/api/pairing-codes', { name, serverUrl: s.base });
  const res = await s.api('POST', '/api/pair', { code: body.code, model: 'Pixel' }, { cookie: '' });
  assert.equal(res.status, 200);
  return res.body;
}

// WebSocket wrapper that lets a test wait for the next message of a type.
async function connect(s, headers) {
  const ws = new WebSocket(`${s.base.replace('http', 'ws')}/ws`, { headers });
  const queue = [];
  const waiting = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    const at = waiting.findIndex((w) => w.match(msg));
    if (at >= 0) waiting.splice(at, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('unexpected-response', (_req, res) =>
      reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { res })));
    ws.once('error', reject);
  });
  return {
    ws,
    queue,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next(type, where = () => true) {
      const match = (m) => m.type === type && where(m);
      const at = queue.findIndex(match);
      if (at >= 0) return Promise.resolve(queue.splice(at, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No "${type}" message`)), 2000);
        waiting.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
  };
}

const viewer = (s) => connect(s, { cookie: s.cookie(), origin: s.base });
const phone = (s, d) => connect(s, { authorization: `Bearer ${d.deviceId}.${d.key}` });

test('setup needs the code from the log and only works once', async (t) => {
  const s = await start(t);
  assert.equal((await s.api('GET', '/api/status')).body.needsSetup, true);
  const bad = await s.api('POST', '/api/setup', { setupCode: 'AAAA-AAAA', username: 'x', password: PASSWORD });
  assert.equal(bad.status, 403);
  const short = await s.api('POST', '/api/setup', { setupCode: s.setupCode, username: 'x', password: 'short' });
  assert.equal(short.status, 400);
  const ok = await setup(s);
  assert.equal(ok.status, 200);
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Strict/);
  assert.equal((await setup(s)).status, 409);
});

test('login, logout and rate limiting', async (t) => {
  const s = await start(t);
  await setup(s);
  const v = await viewer(s);
  const closed = once(v.ws, 'close');
  assert.equal((await s.api('POST', '/api/logout')).status, 200);
  assert.equal((await closed)[0], 4001);
  assert.equal((await s.api('POST', '/api/pairing-codes', { serverUrl: s.base })).status, 401);
  assert.equal((await s.api('POST', '/api/login', { username: 'Michael', password: PASSWORD })).status, 200);
  for (let i = 0; i < 10; i++) {
    assert.equal((await s.api('POST', '/api/login', { username: 'michael', password: 'nope' })).status, 401);
  }
  assert.equal((await s.api('POST', '/api/login', { username: 'michael', password: PASSWORD })).status, 429);
});

test('cookie is Secure behind an HTTPS proxy', async (t) => {
  const s = await start(t);
  await setup(s);
  const res = await s.api('POST', '/api/login', { username: 'michael', password: PASSWORD },
    { 'x-forwarded-proto': 'https' });
  assert.match(res.setCookie, /Secure/);
});

test('other sites cannot use the login', async (t) => {
  const s = await start(t);
  await setup(s);
  const evil = { origin: 'https://evil.example' };
  assert.equal((await s.api('POST', '/api/logout', undefined, evil)).status, 403);
  await assert.rejects(connect(s, { cookie: s.cookie(), ...evil }), /403/);
  await assert.rejects(connect(s, { origin: s.base }), /401/);
});

test('pairing codes work once, expire, and forgive formatting', async (t) => {
  const s = await start(t, { pairingTtlMs: 150 });
  await setup(s);
  const make = async () => (await s.api('POST', '/api/pairing-codes', { serverUrl: s.base })).body;
  const first = await make();
  assert.match(first.qr, /^data:image\/png/);
  const typed = first.code.toLowerCase().replace('-', ' ');
  const ok = await s.api('POST', '/api/pair', { code: typed, model: 'Pixel 8' });
  assert.equal(ok.body.name, 'Pixel 8');
  assert.equal((await s.api('POST', '/api/pair', { code: first.code })).status, 400);
  const second = await make();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await s.api('POST', '/api/pair', { code: second.code })).status, 400);
});

test('two phones stream to the same dashboard without mixing', async (t) => {
  const s = await start(t);
  await setup(s);
  const [a, b] = [await pair(s, 'Kitchen'), await pair(s, 'Hall')];
  const [pa, pb] = [await phone(s, a), await phone(s, b)];
  const v = await viewer(s);
  const list = await v.next('devices', (m) => m.devices.every((d) => d.online));
  assert.deepEqual(list.devices.map((d) => d.name), ['Kitchen', 'Hall']);

  v.send({ type: 'start', deviceId: a.deviceId, mode: 'video' });
  v.send({ type: 'start', deviceId: b.deviceId, mode: 'audio' });
  const sa = await pa.next('start_video');
  const sb = await pb.next('start_audio');
  pb.send({ type: 'offer', sdp: 'B', sessionId: sb.sessionId });
  pa.send({ type: 'offer', sdp: 'stale', sessionId: 'old' });
  pa.send({ type: 'offer', sdp: 'A', sessionId: sa.sessionId });
  assert.equal((await v.next('offer', (m) => m.deviceId === a.deviceId)).sdp, 'A');
  assert.equal((await v.next('offer', (m) => m.deviceId === b.deviceId)).sdp, 'B');
  v.send({ type: 'answer', sdp: 'ans', deviceId: a.deviceId, sessionId: sa.sessionId });
  assert.equal((await pa.next('answer')).sdp, 'ans');
  assert.equal(pb.queue.length, 0);
});

test('second viewer is told busy, can take over, and closing stops the camera', async (t) => {
  const s = await start(t);
  await setup(s);
  const d = await pair(s, 'Kitchen');
  const p = await phone(s, d);
  const [v1, v2] = [await viewer(s), await viewer(s)];
  v1.send({ type: 'start', deviceId: d.deviceId, mode: 'video' });
  const first = await p.next('start_video');
  v2.send({ type: 'start', deviceId: d.deviceId, mode: 'audio' });
  await v2.next('busy');
  v2.send({ type: 'stop', deviceId: d.deviceId }); // not the owner, ignored
  v2.send({ type: 'start', deviceId: d.deviceId, mode: 'audio', takeOver: true });
  const second = await p.next('start_audio');
  assert.equal(p.queue.length, 0);
  assert.notEqual(second.sessionId, first.sessionId);
  assert.match((await v1.next('stream_stopped')).reason, /took over/);
  v1.ws.close(); // old viewer leaving must not stop the new stream
  await v2.next('devices', (m) => m.devices[0].stream?.mine);
  v2.ws.close();
  assert.equal((await p.next('stop')).sessionId, second.sessionId);
});

test('removing a device cuts it off and leaves the others alone', async (t) => {
  const s = await start(t);
  await setup(s);
  const [a, b] = [await pair(s, 'A'), await pair(s, 'B')];
  const [pa, pb] = [await phone(s, a), await phone(s, b)];
  const closed = once(pa.ws, 'close');
  assert.equal((await s.api('DELETE', `/api/devices/${a.deviceId}`)).status, 200);
  assert.equal((await closed)[0], 4001);
  assert.equal(pb.ws.readyState, WebSocket.OPEN);
  await assert.rejects(phone(s, a), (err) => {
    assert.equal(err.res.statusCode, 401);
    assert.equal(err.res.headers['x-pocketsentry'], 'unpaired');
    return true;
  });
});

test('accounts and devices survive a restart; reset keeps devices', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
  const quiet = { dataDir, log: () => {} };
  const one = createServer(quiet);
  await one.store.createFirstUser('michael', PASSWORD);
  const device = one.store.createDevice('Kitchen');
  one.store.close();

  const two = createServer(quiet);
  assert.equal(two.setupCode, null);
  assert.ok(two.store.verifyDevice(device.id, device.key));
  assert.equal(two.store.verifyDevice(device.id, 'wrong'), false);
  two.store.resetLogin();
  assert.equal(two.store.hasUser(), false);
  assert.equal(two.store.listDevices().length, 1);
  two.store.close();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
});

test('each stream gets a temporary relay login, and the secret survives a restart', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const s = await start(t, { dataDir, turn: { host: 'turn.example.com', port: 3479 } });
  const conf = path.join(dataDir, 'turn', 'turnserver.conf');
  const secret = /^static-auth-secret=(.+)$/m.exec(fs.readFileSync(conf, 'utf8'))[1];
  assert.equal(fs.statSync(conf).mode & 0o777, 0o600);

  await setup(s);
  const d = await pair(s, 'Kitchen');
  const [p, v] = [await phone(s, d), await viewer(s)];
  v.send({ type: 'start', deviceId: d.deviceId, mode: 'video' });
  const started = await p.next('start_video');
  p.send({ type: 'offer', sdp: 'x', sessionId: started.sessionId, iceServers: 'ignored' });
  const offer = await v.next('offer');
  for (const [, relay] of [started.iceServers, offer.iceServers]) {
    assert.equal(relay.urls[0], 'turn:turn.example.com:3479?transport=udp');
    assert.ok(Number(relay.username.split(':')[0]) > Date.now() / 1000 + 3600);
    assert.equal(relay.credential, crypto.createHmac('sha1', secret).update(relay.username).digest('base64'));
  }

  createIceServers({ dataDir, host: 'turn.example.com', log: () => {} });
  assert.ok(fs.readFileSync(conf, 'utf8').includes(secret));
});

test('switching camera reaches the phone, and its answer is remembered', async (t) => {
  const s = await start(t);
  await setup(s);
  const d = await pair(s, 'Kitchen');
  const [p, v, other] = [await phone(s, d), await viewer(s), await viewer(s)];
  const { deviceId } = d;
  v.send({ type: 'start', deviceId, mode: 'video' });
  const { sessionId, camera } = await p.next('start_video');
  assert.equal(camera, 'rear');

  other.send({ type: 'camera', deviceId, camera: 'front' }); // not watching, ignored
  v.send({ type: 'camera', deviceId, camera: 'sideways' }); // not a camera, ignored
  v.send({ type: 'camera', deviceId, camera: 'front' });
  assert.deepEqual(await p.next('camera'), { type: 'camera', camera: 'front', sessionId });
  assert.equal(p.queue.length, 0);
  assert.equal(s.store.getCamera(deviceId), 'rear'); // until the phone confirms
  p.send({ type: 'camera', camera: 'front', sessionId });
  assert.equal((await v.next('camera')).camera, 'front');

  v.send({ type: 'start', deviceId, mode: 'video' });
  assert.equal((await p.next('start_video')).camera, 'front');
});

test('a 0.2.0 database is upgraded and keeps its devices', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const old = new DatabaseSync(path.join(dataDir, 'pocketsentry.db'));
  old.exec(`CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL,
              created_at INTEGER NOT NULL, last_seen INTEGER);
            INSERT INTO devices VALUES ('a', 'Kitchen', 'x', 1, NULL)`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const { store } = createServer({ dataDir, log: () => {} });
    assert.equal(store.listDevices()[0].name, 'Kitchen');
    assert.equal(store.getCamera('a'), 'rear');
    store.close();
  }
});

// A real recording like a browser makes: no length, no index.
function sampleRecording(dir, video) {
  const file = path.join(dir, 'sample.webm');
  const sound = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
  const picture = ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=3'];
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...(video ? picture : []), ...sound,
    ...(video ? ['-c:v', 'libvpx'] : []), '-c:a', 'libopus', '-live', '1', file]);
  return fs.readFileSync(file);
}

async function record(s, deviceId, kind, data) {
  const { body } = await s.api('POST', '/api/recordings', { deviceId, kind });
  const send = (seq, piece) => fetch(`${s.base}/api/recordings/${body.id}/chunks/${seq}`, {
    method: 'POST', headers: { cookie: s.cookie(), 'Content-Type': 'application/octet-stream' }, body: piece,
  });
  const half = Math.floor(data.length / 2);
  assert.equal((await send(0, data.subarray(0, half))).status, 200);
  assert.equal((await send(2, data.subarray(half))).status, 409); // out of order
  assert.equal((await send(1, data.subarray(half))).status, 200);
  assert.equal((await send(1, data.subarray(half))).status, 200); // retried, ignored
  return body.id;
}

const library = async (s) => (await s.api('GET', '/api/recordings')).body;

async function withData(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
  const s = await start(t, { dataDir, ...options });
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  await setup(s);
  return { ...s, dataDir, device: await pair(s, 'Front hall') };
}

test('a video recording becomes a seekable video, sound, a picture and a waveform', async (t) => {
  const s = await withData(t);
  const id = await record(s, s.device.deviceId, 'video', sampleRecording(s.dataDir, true));
  await s.api('POST', `/api/recordings/${id}/finish`);
  await s.recordings.queue;
  const [rec] = (await library(s)).recordings;
  assert.equal(rec.status, 'ready');
  assert.equal(rec.kind, 'video');
  assert.equal(rec.deviceName, 'Front hall');
  assert.ok(Math.abs(rec.duration - 3) < 0.3, `duration ${rec.duration}`);
  assert.equal(rec.peaks.length, 96);
  assert.ok(rec.peaks[40] > 50);
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'recordings', id, 'source')));

  const get = (file, headers = {}) => fetch(`${s.base}/api/recordings/${id}/${file}`, { headers: { cookie: s.cookie(), ...headers } });
  assert.equal((await get('video')).headers.get('content-type'), 'video/webm');
  assert.equal((await get('thumb')).headers.get('content-type'), 'image/jpeg');
  assert.equal((await get('audio', { range: 'bytes=0-9' })).status, 206);
  assert.match((await get('audio?download')).headers.get('content-disposition'), /Front-hall-.*\.m4a/);
  assert.equal((await get('original')).status, 404);
  assert.equal((await get('video', { cookie: '' })).status, 401);

  await s.api('PATCH', `/api/recordings/${id}`, { title: 'Parcel arrives' });
  assert.equal((await library(s)).recordings[0].title, 'Parcel arrives');
  await s.api('DELETE', `/api/recordings/${id}`);
  assert.equal((await library(s)).recordings.length, 0);
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'recordings', id)));
});

test('a recording whose browser disappeared is finished by the server', async (t) => {
  const s = await withData(t, { heartbeatMs: 40, recordingIdleMs: 60 });
  const id = await record(s, s.device.deviceId, 'audio', sampleRecording(s.dataDir, false));
  await new Promise((r) => setTimeout(r, 250));
  await s.recordings.queue;
  const [rec] = (await library(s)).recordings;
  assert.equal(rec.status, 'ready');
  assert.equal(rec.kind, 'audio');
  assert.equal((await s.api('POST', `/api/recordings/${id}/finish`)).status, 200); // late, harmless
  // One that never sent anything leaves nothing behind.
  await s.api('POST', '/api/recordings', { deviceId: s.device.deviceId, kind: 'audio' });
  await new Promise((r) => setTimeout(r, 250));
  await s.recordings.queue;
  assert.equal((await library(s)).recordings.length, 1);
});

test('a broken recording is kept as the original', async (t) => {
  const s = await withData(t);
  const id = await record(s, s.device.deviceId, 'audio', Buffer.from('not a recording at all'));
  await s.api('POST', `/api/recordings/${id}/finish`);
  await s.recordings.queue;
  const [rec] = (await library(s)).recordings;
  assert.equal(rec.status, 'failed');
  assert.equal((await fetch(`${s.base}/api/recordings/${id}/original`, { headers: { cookie: s.cookie() } })).status, 200);
});

test('sound goes to pocket-sync, and its token stays on the server', async (t) => {
  const s = await withData(t);
  const seen = [];
  const other = http.createServer(async (req, res) => {
    const pieces = [];
    for await (const piece of req) pieces.push(piece);
    const body = Buffer.concat(pieces).toString('latin1');
    const good = req.headers.authorization === 'Bearer psk_good';
    const hasFile = body.includes('filename="recording.m4a"');
    if (good && hasFile) seen.push(body);
    res.writeHead(!good ? 401 : hasFile ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(good && hasFile ? { ok: true, id: 'upl_1' } : { ok: false, detail: 'no' }));
  });
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const url = `http://127.0.0.1:${other.address().port}`;

  const id = await record(s, s.device.deviceId, 'video', sampleRecording(s.dataDir, true));
  await s.api('POST', `/api/recordings/${id}/finish`);
  await s.recordings.queue;
  assert.equal((await s.api('POST', `/api/recordings/${id}/send`)).status, 409);
  assert.match((await s.api('PUT', '/api/pocketsync', { url, token: 'psk_bad' })).body.error, /refused/);
  assert.match((await s.api('PUT', '/api/pocketsync', { url: s.base, token: 'psk_good' })).body.error, /not as pocket-sync/);
  assert.equal((await s.api('PUT', '/api/pocketsync', { url, token: 'psk_good' })).status, 200);
  assert.ok(!JSON.stringify(await library(s)).includes('psk_good'));

  const sent = await s.api('POST', `/api/recordings/${id}/send`, { title: 'Front hall, Dec 25' });
  assert.equal(sent.body.url, `${url}/#upl_1`);
  assert.match(seen[0], /Front hall, Dec 25/);
  assert.match(seen[0], /recorded_at"\r\n\r\n20\d\d-/);
  assert.equal((await library(s)).recordings[0].sentUrl, `${url}/#upl_1`);
});

test('without a valid TURN_HOST there is no relay', () => {
  const log = () => {};
  assert.equal(createIceServers({ log })().length, 1);
  assert.equal(createIceServers({ host: 'https://x.example', secret: 's', log })().length, 1);
  assert.equal(createIceServers({ host: 'x.example', secret: 's', log })().length, 2);
});

test('server addresses are normalized', () => {
  assert.equal(cleanServerUrl('wss://x.example/ws'), 'https://x.example');
  assert.equal(cleanServerUrl('http://10.0.0.5:8001/'), 'http://10.0.0.5:8001');
  assert.equal(cleanServerUrl('ftp://x'), null);
  assert.equal(cleanServerUrl('nonsense'), null);
});
