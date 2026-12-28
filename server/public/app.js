const $ = (id) => document.getElementById(id);
const show = (el, visible) => el.classList.toggle('hidden', !visible);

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
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const card of cards.values()) card.remove();
  show($('appView'), false);
  show($('authView'), true);
  const status = await api('GET', '/api/status').catch(() => ({}));
  setSetupMode(Boolean(status.needsSetup));
}

function setSetupMode(on) {
  needsSetup = on;
  $('authTitle').textContent = on ? 'Create your account' : 'Sign in';
  $('authBtn').textContent = on ? 'Create account' : 'Sign in';
  show($('authHint'), on);
  show($('setupCodeField'), on);
  show($('passwordHint'), on);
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

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${proto}//${location.host}/ws`);
  ws = socket;
  socket.onopen = () => {
    show($('offline'), false);
    loadRecordings();
  };
  socket.onmessage = (event) => onMessage(JSON.parse(event.data));
  socket.onclose = () => {
    if (ws !== socket) return;
    for (const card of cards.values()) card.endStream();
    if (!signedIn) return;
    show($('offline'), true);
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
  if (msg.type === 'recordings') {
    loadRecordings();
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
  else if (msg.type === 'camera') card.showCamera(msg.camera);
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
  refreshSections();
}

function refreshSections() {
  const all = [...cards.values()];
  const live = all.filter((card) => card.tile).length;
  show($('liveSection'), live > 0);
  show($('restSection'), live < all.length);
  show($('liveDot'), live > 0);
  $('restTitle').textContent = live ? 'Other devices' : 'Your devices';
}

// ---------- Devices and Recordings tabs ----------

function showView() {
  const recordings = location.hash === '#recordings';
  // Streams keep playing while you look through recordings.
  show($('devicesView'), !recordings);
  show($('recordingsView'), recordings);
  show($('addBtn'), !recordings);
  $('devicesTab').toggleAttribute('aria-current', !recordings);
  $('recordingsTab').toggleAttribute('aria-current', recordings);
  scrollTo(0, 0);
}
addEventListener('hashchange', showView);

// ---------- One phone ----------

// Each phone has a row in the list. While this browser is watching it,
// the row is hidden and a tile in "Live now" takes its place.
class DeviceCard {
  constructor(id) {
    this.id = id;
    this.device = null;
    this.tile = null;
    this.pc = null;
    this.recorder = null;
    this.mode = null;
    this.note = ''; // why the last stream ended
    this.row = $('rowTemplate').content.firstElementChild.cloneNode(true);
    this.rowButton('watch').onclick = () => this.start('video');
    this.rowButton('listen').onclick = () => this.start('audio');
    const more = this.rowButton('more');
    more.popoverTargetElement = $('menu');
    more.addEventListener('click', () => { menuFor = { card: this, button: more }; });
    $('rest').append(this.row);
  }

  rowButton(action) {
    return this.row.querySelector(`[data-action="${action}"]`);
  }

  tileButton(action) {
    return this.tile.querySelector(`[data-action="${action}"]`);
  }

  get video() {
    return this.tile?.querySelector('video');
  }

  update(device) {
    this.device = device;
    this.row.querySelector('.name').textContent = device.name;
    this.rowButton('more').setAttribute('aria-label', `More options for ${device.name}`);
    show(this.rowButton('watch'), device.online);
    show(this.rowButton('listen'), device.online);
    if (this.tile) this.tile.querySelector('.name').textContent = device.name;
    if (!this.busy) this.refreshStatus();
  }

  refreshStatus() {
    const { online, lastSeen, stream } = this.device;
    let text = 'Ready';
    if (!online) {
      text = lastSeen
        ? `Offline. Last seen ${new Date(lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
        : 'Offline. Never connected';
    } else if (stream && !stream.mine) {
      text = 'Being watched in another browser';
    }
    // Being offline or watched elsewhere already explains why a stream ended.
    if (text !== 'Ready') this.note = '';
    const status = this.row.querySelector('.status');
    status.textContent = this.note ? this.note : text;
    status.classList.toggle('ready', !this.note && text === 'Ready');
  }

  openTile() {
    if (this.tile) return;
    this.tile = $('tileTemplate').content.firstElementChild.cloneNode(true);
    this.tile.querySelector('.name').textContent = this.device.name;
    this.tileButton('swap').onclick = () => this.start(this.mode === 'audio' ? 'video' : 'audio');
    this.tileButton('camera').onclick = () => {
      this.tileButton('camera').disabled = true; // until the phone answers
      send({ type: 'camera', deviceId: this.id, camera: this.camera === 'front' ? 'rear' : 'front' });
    };
    this.tileButton('record').onclick = () => this.toggleRecording();
    this.tileButton('stop').onclick = () => {
      send({ type: 'stop', deviceId: this.id });
      this.endStream();
    };
    $('live').append(this.tile);
    show(this.row, false);
    refreshSections();
  }

  // The buttons keep their size and place. Only the icon and the short word change.
  setControl(action, on, word, description) {
    const button = this.tileButton(action);
    button.classList.toggle('on', on);
    button.querySelector('span').textContent = word;
    button.title = description;
    button.setAttribute('aria-label', description);
  }

  // The red dot shows only once the stream is really playing.
  label(text, live = false) {
    const label = this.tile.querySelector('.live-label');
    label.textContent = text;
    label.classList.toggle('on', live);
  }

  start(mode, takeOver = false) {
    this.closePeer();
    this.mode = mode;
    this.note = '';
    this.busy = false;
    this.openTile();
    this.label('Connecting…');
    if (mode === 'audio') this.setControl('swap', true, 'Video', 'Turn video on');
    else this.setControl('swap', false, 'Sound', 'Sound only');
    this.setControl('record', false, 'Record', 'Start recording');
    this.tileButton('record').disabled = true;
    show(this.tileButton('camera'), false);
    send({ type: 'start', deviceId: this.id, mode, takeOver });
  }

  onBusy() {
    const { mode } = this;
    this.endStream();
    this.busy = true;
    const status = this.row.querySelector('.status');
    status.classList.remove('ready');
    status.textContent = 'Another browser is watching this device. ';
    const button = document.createElement('button');
    button.className = 'link';
    button.textContent = 'Take over';
    button.onclick = () => this.start(mode, true);
    status.append(button);
  }

  async onOffer({ sdp, sessionId, iceServers, cameras, camera }) {
    if (!this.tile) return;
    this.closePeer();
    // Phones with one camera, and apps before 0.2.5, have nothing to switch.
    show(this.tileButton('camera'), this.mode === 'video' && cameras?.length > 1);
    this.showCamera(camera);
    const pc = new RTCPeerConnection({ iceServers });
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
      if (!stream || this.pc !== pc || this.video.srcObject === stream) return;
      this.video.srcObject = stream;
      if (this.mode === 'audio') this.showLevels(stream);
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        this.label(this.mode === 'audio' ? 'Live, audio only' : 'Live', true);
        this.tileButton('record').disabled = false;
      } else if (pc.connectionState === 'disconnected') {
        this.label('Weak connection. Trying to recover…');
      } else if (pc.connectionState === 'failed') {
        this.fail('Could not connect to the phone. A network in between may be blocking the stream.');
      }
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      signal({ type: 'answer', sdp: pc.localDescription.sdp });
    } catch (err) {
      if (this.pc !== pc) return;
      console.error(err);
      this.fail('Could not start the stream.');
    }
  }

  onIce({ candidate, sdpMid, sdpMLineIndex, sessionId }) {
    if (!this.pc || sessionId !== this.sessionId || !candidate) return;
    this.pc.addIceCandidate({ candidate, sdpMid, sdpMLineIndex }).catch((err) => console.warn(err));
  }

  showCamera(camera) {
    if (!this.tile) return;
    this.camera = camera;
    const button = this.tileButton('camera');
    this.setControl('camera', false, 'Flip', camera === 'front' ? 'Use rear camera' : 'Use front camera');
    button.disabled = false;
  }

  // Draws the real sound level, so you can tell a quiet room from a dead stream.
  showLevels(stream) {
    const box = this.tile.querySelector('.levels');
    const bars = Array.from({ length: 28 }, () => document.createElement('span'));
    box.replaceChildren(...bars);
    show(box, true);
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 128;
    audio.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setInterval(() => {
      analyser.getByteFrequencyData(data);
      const middle = (bars.length - 1) / 2;
      bars.forEach((bar, i) => {
        // Low sounds in the middle, higher ones towards both ends.
        const level = data[Math.floor(Math.abs(i - middle) * 2)] / 255;
        bar.style.height = `${5 + level * 65}%`;
      });
    }, calm ? 1000 : 60);
    this.stopLevels = () => {
      clearInterval(timer);
      audio.close();
      show(box, false);
      this.stopLevels = null;
    };
  }

  fail(reason) {
    send({ type: 'stop', deviceId: this.id });
    this.endStream(reason);
  }

  closePeer() {
    if (this.recorder) this.toggleRecording();
    this.stopLevels?.();
    const { pc } = this;
    this.pc = null;
    pc?.close();
    if (this.tile) this.video.srcObject = null;
  }

  endStream(reason = '') {
    this.closePeer();
    this.busy = false;
    // Without a tile, keep an earlier reason instead of blanking it.
    if (this.tile || reason) this.note = reason;
    this.tile?.remove();
    this.tile = null;
    show(this.row, true);
    this.refreshStatus();
    refreshSections();
  }

  toggleRecording() {
    const time = this.tile.querySelector('.record-time');
    if (this.recorder) {
      this.recorder.stop();
      this.recorder = null;
      clearInterval(this.recordTimer);
      show(time, false);
      this.setControl('record', false, 'Record', 'Start recording');
      return;
    }
    if (!this.video.srcObject) return;
    const upload = new RecordingUpload(this.video.srcObject, {
      deviceId: this.id,
      kind: this.mode,
      onEnd: (error) => {
        // It can also end by itself, such as when the server's disk is full.
        if (this.recorder === upload) this.toggleRecording();
        if (error) toast(`Recording stopped. ${error}`);
        else toast('Saved to Recordings', 'View', () => { location.hash = 'recordings'; });
      },
    });
    this.recorder = upload;
    const tick = () => { time.textContent = clock((Date.now() - upload.startedAt) / 1000); };
    this.recordTimer = setInterval(tick, 1000);
    tick();
    show(time, true);
    this.setControl('record', true, 'Finish', 'Finish recording');
  }

  remove() {
    this.closePeer();
    this.tile?.remove();
    this.tile = null;
    this.row.remove();
    cards.delete(this.id);
  }
}

// ---------- Rename and remove ----------

let menuFor = null; // { card, button } of the open "…" menu

$('menu').addEventListener('toggle', (event) => {
  if (event.newState !== 'open') return;
  const at = menuFor.button.getBoundingClientRect();
  const { offsetWidth, offsetHeight } = $('menu');
  const below = at.bottom + 4;
  const top = below + offsetHeight > innerHeight ? at.top - offsetHeight - 4 : below;
  $('menu').style.top = `${top}px`;
  $('menu').style.left = `${Math.max(8, at.right - offsetWidth)}px`;
  $('menuRename').focus({ focusVisible: false });
});
addEventListener('scroll', () => $('menu').hidePopover(), { passive: true });

$('menuRename').addEventListener('click', () => {
  $('menu').hidePopover();
  $('renameError').textContent = '';
  $('renameInput').value = menuFor.card.device.name;
  $('renameDialog').showModal();
  $('renameInput').select();
});

$('menuRemove').addEventListener('click', () => {
  $('menu').hidePopover();
  $('removeError').textContent = '';
  $('removeTitle').textContent = `Remove ${menuFor.card.device.name}?`;
  $('removeDialog').showModal();
});

function onDialogSubmit(kind, action) {
  $(`${kind}Form`).addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await action(`/api/devices/${menuFor.card.id}`);
      $(`${kind}Dialog`).close();
    } catch (err) {
      $(`${kind}Error`).textContent = err.message;
    }
  });
}
onDialogSubmit('rename', (url) => api('PATCH', url, { name: $('renameInput').value }));
onDialogSubmit('remove', (url) => api('DELETE', url));

// ---------- Theme ----------

const themeButtons = document.querySelectorAll('[data-theme-choice]');
function refreshThemeButtons() {
  for (const button of themeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme.choice));
  }
}
for (const button of themeButtons) {
  button.addEventListener('click', () => {
    theme.set(button.dataset.themeChoice);
    refreshThemeButtons();
  });
}
refreshThemeButtons();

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
  button.addEventListener('click', () => button.closest('dialog').close());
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
    $('pairTitle').textContent = $('pairName').value.trim() ? `Pair ${$('pairName').value.trim()}` : 'Pair a phone';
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
  showView();
  loadRecordings();
  connect();
}

localStorage.removeItem('remote_av_token'); // left over from versions before 0.2
// Waits for recordings.js too.
addEventListener('DOMContentLoaded', () => init().catch(showAuth));
