const $ = (id) => document.getElementById(id);
const show = (el, visible) => el.classList.toggle('hidden', !visible);

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

let ws = null;
let signedIn = false;
let publicUrl = '';
let reconnectTimer = null;
const cards = new Map(); // deviceId -> DeviceCard

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && signedIn) showAuth();
    throw new Error(data.error || 'Something went wrong. Try again.');
  }
  return data;
}

function send(payload) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

// ---------- Sign in and first-time setup ----------

let needsSetup = false;

async function showAuth() {
  signedIn = false;
  clearTimeout(reconnectTimer);
  ws?.close();
  if ($('pairDialog').open) $('pairDialog').close();
  for (const card of cards.values()) card.remove();
  show($('appView'), false);
  show($('authView'), true);
  const status = await api('GET', '/api/status').catch(() => ({}));
  setSetupMode(Boolean(status.needsSetup));
}

function setSetupMode(on) {
  needsSetup = on;
  $('authTitle').textContent = on ? 'Set up PocketSentry' : 'Sign in';
  $('authBtn').textContent = on ? 'Create account' : 'Sign in';
  show($('authHint'), on);
  show($('setupCodeField'), on);
  $('setupCode').required = on;
  $('password').autocomplete = on ? 'new-password' : 'current-password';
  if (on) $('password').minLength = 10;
  else $('password').removeAttribute('minlength');
}

$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('authError').textContent = '';
  $('authBtn').disabled = true;
  try {
    await api('POST', needsSetup ? '/api/setup' : '/api/login', {
      setupCode: $('setupCode').value,
      username: $('username').value,
      password: $('password').value,
    });
    $('authForm').reset();
    await init();
  } catch (err) {
    $('authError').textContent = err.message;
  } finally {
    $('authBtn').disabled = false;
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('POST', '/api/logout').catch(() => {});
  showAuth();
});

// ---------- Live connection ----------

function setServerBadge(online) {
  $('wsBadge').textContent = online ? 'Connected' : 'Reconnecting…';
  $('wsBadge').className = `badge ${online ? 'online' : 'offline'}`;
}

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${proto}//${location.host}/ws`);
  ws = socket;
  socket.onopen = () => setServerBadge(true);
  socket.onmessage = (event) => onMessage(JSON.parse(event.data));
  socket.onclose = () => {
    if (ws !== socket) return;
    setServerBadge(false);
    for (const card of cards.values()) card.endStream('Lost the connection to the server.');
    if (!signedIn) return;
    // The login may have ended, so check it before trying again.
    reconnectTimer = setTimeout(async () => {
      const status = await api('GET', '/api/status').catch(() => null);
      if (!signedIn) return;
      if (status && !status.username) showAuth();
      else connect();
    }, 3000);
  };
}

function onMessage(msg) {
  if (msg.type === 'devices') {
    renderDevices(msg.devices);
    return;
  }
  if (msg.type === 'paired') {
    if ($('pairDialog').open) $('pairDialog').close();
    return;
  }
  const card = cards.get(msg.deviceId);
  if (!card) return;
  if (msg.type === 'offer') card.onOffer(msg);
  else if (msg.type === 'ice') card.onIce(msg);
  else if (msg.type === 'stream_stopped') card.endStream(msg.reason);
  else if (msg.type === 'busy') card.onBusy();
  else if (msg.type === 'error') card.endStream(msg.message);
}

function renderDevices(devices) {
  const ids = new Set(devices.map((d) => d.id));
  for (const [id, card] of cards) if (!ids.has(id)) card.remove();
  for (const device of devices) {
    if (!cards.has(device.id)) cards.set(device.id, new DeviceCard(device.id));
    cards.get(device.id).update(device);
  }
  show($('empty'), devices.length === 0);
}

// ---------- One phone ----------

class DeviceCard {
  constructor(id) {
    this.id = id;
    this.device = null;
    this.pc = null;
    this.recorder = null;
    this.wantedMode = null;
    this.el = $('deviceTemplate').content.firstElementChild.cloneNode(true);
    this.q = (selector) => this.el.querySelector(selector);
    this.button = (action) => this.q(`[data-action="${action}"]`);
    this.video = this.q('video');
    this.button('video').onclick = () => this.start('video');
    this.button('audio').onclick = () => this.start('audio');
    this.button('stop').onclick = () => {
      send({ type: 'stop', deviceId: this.id });
      this.endStream('Stopped.');
    };
    this.button('record').onclick = () => this.toggleRecording();
    this.button('rename').onclick = () => this.rename();
    this.button('remove').onclick = () => this.unpair();
    $('devices').append(this.el);
  }

  message(text) {
    this.q('.message').textContent = text;
  }

  update(device) {
    this.device = device;
    const { online, stream } = device;
    this.q('.name').textContent = device.name;
    const badge = this.q('.badge');
    badge.textContent = !online ? 'Offline' : stream ? (stream.mode === 'audio' ? 'Audio live' : 'Video live') : 'Online';
    badge.className = `badge ${!online ? 'offline' : stream ? 'live' : 'online'}`;
    this.q('.seen').textContent = online
      ? (stream && !stream.mine ? 'Being watched in another browser' : '')
      : device.lastSeen
        ? `Last seen ${new Date(device.lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
        : 'Never connected';
    this.refresh();
  }

  refresh() {
    const { online, stream } = this.device;
    this.button('video').disabled = !online;
    this.button('audio').disabled = !online;
    show(this.button('stop'), Boolean(stream?.mine));
    show(this.button('record'), Boolean(this.video.srcObject));
    show(this.q('.media'), Boolean(this.pc));
  }

  start(mode, takeOver = false) {
    this.wantedMode = mode;
    this.endStream(mode === 'audio' ? 'Starting audio…' : 'Starting video…');
    send({ type: 'start', deviceId: this.id, mode, takeOver });
  }

  onBusy() {
    const box = this.q('.message');
    box.textContent = 'Another browser is watching this device. ';
    const button = document.createElement('button');
    button.className = 'link';
    button.textContent = 'Take over';
    button.onclick = () => this.start(this.wantedMode, true);
    box.append(button);
  }

  async onOffer({ sdp, sessionId }) {
    this.endStream('Connecting…');
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;
    this.sessionId = sessionId;
    const signal = (payload) => send({ ...payload, deviceId: this.id, sessionId });

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      signal({
        type: 'ice',
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
      });
    };
    pc.ontrack = ({ streams: [stream] }) => {
      if (!stream || this.pc !== pc) return;
      this.video.srcObject = stream;
      show(this.q('.audio-placeholder'), stream.getVideoTracks().length === 0);
      this.refresh();
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') this.message('');
      else if (pc.connectionState === 'disconnected') this.message('Connection is weak. Trying to recover…');
      else if (pc.connectionState === 'failed') {
        send({ type: 'stop', deviceId: this.id });
        this.endStream('Could not connect to the phone. Its network may be blocking direct streams.');
      }
    };

    try {
      this.refresh();
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      signal({ type: 'answer', sdp: pc.localDescription.sdp });
    } catch (err) {
      if (this.pc !== pc) return;
      console.error(err);
      send({ type: 'stop', deviceId: this.id });
      this.endStream('Could not start the stream.');
    }
  }

  onIce({ candidate, sdpMid, sdpMLineIndex, sessionId }) {
    if (!this.pc || sessionId !== this.sessionId || !candidate) return;
    this.pc.addIceCandidate({ candidate, sdpMid, sdpMLineIndex }).catch((err) => console.warn(err));
  }

  endStream(reason) {
    if (this.recorder) this.toggleRecording();
    const pc = this.pc;
    this.pc = null;
    pc?.close();
    // Don't replace a useful message with a generic one when nothing was playing.
    if (reason !== undefined) this.message(reason);
    this.video.srcObject = null;
    show(this.q('.audio-placeholder'), false);
    if (this.device) this.refresh();
  }

  toggleRecording() {
    const button = this.button('record');
    if (this.recorder) {
      if (this.recorder.state !== 'inactive') this.recorder.stop();
      this.recorder = null;
      button.textContent = 'Record';
      button.classList.remove('recording');
      return;
    }
    if (!this.video.srcObject) return;
    const chunks = [];
    const recorder = new MediaRecorder(this.video.srcObject);
    const name = this.device.name.replace(/[^\p{L}\p{N}]+/gu, '-');
    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
    recorder.onstop = () => {
      if (!chunks.length) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(chunks, { type: chunks[0].type || 'video/webm' }));
      link.download = `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    };
    recorder.start(1000);
    this.recorder = recorder;
    button.textContent = 'Stop recording';
    button.classList.add('recording');
  }

  async rename() {
    const name = prompt('Device name', this.device.name);
    if (!name?.trim()) return;
    await api('PATCH', `/api/devices/${this.id}`, { name }).catch((err) => this.message(err.message));
  }

  async unpair() {
    if (!confirm(`Remove “${this.device.name}”? It will need to be paired again to reconnect.`)) return;
    await api('DELETE', `/api/devices/${this.id}`).catch((err) => this.message(err.message));
  }

  remove() {
    this.endStream();
    this.el.remove();
    cards.delete(this.id);
  }
}

// ---------- Pairing ----------

let pairTimer = null;

function showPairForm() {
  clearInterval(pairTimer);
  $('pairError').textContent = '';
  show($('pairForm'), true);
  show($('pairCodeView'), false);
}

function checkPairUrl() {
  show($('pairWarning'), /^\w+:\/\/(localhost|127\.|\[::1\])/i.test($('pairUrl').value.trim()));
}

$('addBtn').addEventListener('click', () => {
  $('pairName').value = '';
  $('pairUrl').value = publicUrl || location.origin;
  checkPairUrl();
  showPairForm();
  $('pairDialog').showModal();
});
$('pairUrl').addEventListener('input', checkPairUrl);
$('pairAgain').addEventListener('click', showPairForm);
$('pairDialog').addEventListener('close', () => clearInterval(pairTimer));
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => $('pairDialog').close());
}

$('pairForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('pairError').textContent = '';
  try {
    const pairing = await api('POST', '/api/pairing-codes', {
      name: $('pairName').value,
      serverUrl: $('pairUrl').value,
    });
    $('pairQr').src = pairing.qr;
    $('pairServer').textContent = pairing.serverUrl;
    $('pairCode').textContent = pairing.code;
    show($('pairForm'), false);
    show($('pairCodeView'), true);
    const endsAt = Date.now() + pairing.expiresInMs;
    const tick = () => {
      const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      $('pairTimer').textContent = left
        ? `Works once. Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`
        : 'This code has expired. Create a new one.';
      if (!left) clearInterval(pairTimer);
    };
    clearInterval(pairTimer);
    pairTimer = setInterval(tick, 1000);
    tick();
  } catch (err) {
    $('pairError').textContent = err.message;
  }
});

// ---------- Start ----------

async function init() {
  const status = await api('GET', '/api/status');
  if (!status.username) {
    showAuth();
    return;
  }
  signedIn = true;
  publicUrl = status.publicUrl || '';
  show($('authView'), false);
  show($('appView'), true);
  connect();
}

localStorage.removeItem('remote_av_token'); // left over from versions before 0.2
init().catch(showAuth);
