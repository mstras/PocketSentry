// Loaded after app.js, which provides $, show, api and signedIn.

// ---------- Recording a live stream ----------

const PIECE_MS = 2000; // stays under the 1 MB upload limit that some proxies have
const activeUploads = new Set();

// Sends a recording to the server in small pieces while it is being made.
class RecordingUpload {
  constructor(stream, { deviceId, kind, onEnd }) {
    this.onEnd = onEnd;
    this.pieces = [];
    this.seq = 0;
    this.startedAt = Date.now();
    const types = kind === 'audio'
      ? ['audio/webm;codecs=opus', 'audio/mp4']
      : ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type));
    this.recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    this.recorder.ondataavailable = ({ data }) => {
      if (data.size) this.pieces.push(data);
      this.pump();
    };
    this.recorder.onstop = () => {
      this.ended = true;
      this.pump();
    };
    this.recorder.start(PIECE_MS);
    activeUploads.add(this);
    api('POST', '/api/recordings', { deviceId, kind }).then(
      ({ id }) => { this.id = id; this.pump(); },
      (err) => this.close(err.message)
    );
  }

  stop() {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
  }

  async pump() {
    if (this.busy || !this.id || this.closed) return;
    this.busy = true;
    try {
      while (this.pieces.length) {
        await this.send(`chunks/${this.seq}`, this.pieces[0]);
        this.pieces.shift();
        this.seq += 1;
      }
      if (this.ended) {
        await this.send('finish');
        this.close();
      }
    } catch (err) {
      this.close(err.message);
    }
    this.busy = false;
  }

  // Keeps trying through short network drops. The server waits two minutes.
  async send(path, body) {
    const giveUpAt = Date.now() + 110 * 1000;
    for (;;) {
      let res = null;
      try {
        res = await fetch(`/api/recordings/${this.id}/${path}`, {
          method: 'POST',
          headers: body ? { 'Content-Type': 'application/octet-stream' } : {},
          body,
        });
      } catch { /* offline: try again below */ }
      if (res?.ok) return;
      const retry = !res || (res.status >= 500 && res.status !== 507);
      if (!retry || Date.now() > giveUpAt) {
        const data = await res?.json().catch(() => null);
        throw new Error(data?.error || 'The server could not be reached.');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  close(error) {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    activeUploads.delete(this);
    this.onEnd(error);
  }
}

// Closing the page ends the stream too, so ask first while something is being recorded.
addEventListener('beforeunload', (event) => {
  if (activeUploads.size) event.preventDefault();
});

// ---------- Small helpers ----------

function clock(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
}

function fileSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function dayOf(ms) {
  const day = new Date(ms).toDateString();
  if (day === new Date().toDateString()) return 'Today';
  if (day === new Date(Date.now() - 864e5).toDateString()) return 'Yesterday';
  const thisYear = new Date(ms).getFullYear() === new Date().getFullYear();
  return new Date(ms).toLocaleDateString([], {
    weekday: 'long', month: 'long', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }),
  });
}

let toastTimer = null;
function toast(text, actionText, action) {
  $('toastText').textContent = text;
  show($('toastAction'), Boolean(actionText));
  $('toastAction').textContent = actionText || '';
  $('toastAction').onclick = () => {
    show($('toast'), false);
    action?.();
  };
  show($('toast'), true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show($('toast'), false), 7000);
}

const SVG = 'http://www.w3.org/2000/svg';
function waveform(peaks) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${peaks.length * 4} 100`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('waveform');
  peaks.forEach((peak, i) => {
    const bar = document.createElementNS(SVG, 'rect');
    const height = Math.max(3, peak);
    bar.setAttribute('x', i * 4 + 0.6);
    bar.setAttribute('y', 50 - height / 2);
    bar.setAttribute('width', 2.8);
    bar.setAttribute('height', height);
    svg.append(bar);
  });
  return svg;
}

// ---------- The library ----------

const library = { items: [], pocketSync: null, filter: 'all', openId: null };
const titleOf = (rec) => rec.title || rec.deviceName;
const fileUrl = (rec, file) => `/api/recordings/${rec.id}/${file}`;

async function loadRecordings() {
  if (!signedIn) return;
  try {
    const data = await api('GET', '/api/recordings');
    library.items = data.recordings;
    library.pocketSync = data.pocketSync;
  } catch {
    return; // the next change loads it again
  }
  renderRecordings();
  refreshPlayer();
}

function renderRecordings() {
  const { items, filter } = library;
  $('recordingCount').textContent = items.length || '';
  const total = items.reduce((sum, rec) => sum + rec.size, 0);
  $('librarySummary').textContent = items.length
    ? `${items.length} ${items.length === 1 ? 'recording' : 'recordings'}, ${fileSize(total)}`
    : '';
  $('pocketSyncBtn').textContent = library.pocketSync ? 'pocket-sync connected' : 'Connect pocket-sync';

  const words = $('recordingSearch').value.trim().toLowerCase().split(/\s+/);
  const matches = items.filter((rec) => {
    const text = `${rec.title} ${rec.deviceName} ${dayOf(rec.startedAt)}`.toLowerCase();
    return (filter === 'all' || rec.kind === filter) && words.every((word) => text.includes(word));
  });

  const days = new Map();
  for (const rec of matches) {
    const day = dayOf(rec.startedAt);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(rec);
  }
  $('recordingDays').replaceChildren(...[...days].map(([day, recs]) => {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = day;
    const grid = document.createElement('div');
    grid.className = 'recording-grid';
    grid.append(...recs.map(recordingCard));
    section.append(heading, grid);
    return section;
  }));

  show($('recordingTools'), items.length > 0);
  show($('noRecordings'), items.length === 0);
  show($('noMatches'), items.length > 0 && matches.length === 0);
}

function recordingCard(rec) {
  const card = $('recordingTemplate').content.firstElementChild.cloneNode(true);
  const q = (selector) => card.querySelector(selector);
  const ready = rec.status === 'ready';
  if (ready && rec.videoType) {
    const img = document.createElement('img');
    img.src = fileUrl(rec, 'thumb');
    img.alt = '';
    img.loading = 'lazy';
    q('.cover').prepend(img);
  } else if (ready) {
    q('.cover').prepend(waveform(rec.peaks));
  }
  const state = { recording: 'Recording now', processing: 'Preparing…', failed: 'Needs attention' }[rec.status];
  q('.length').textContent = state || clock(rec.duration);
  q('.length').classList.toggle('on', rec.status === 'recording');
  show(q('.play'), ready);
  q('.name').textContent = titleOf(rec);
  q('.status').textContent = [timeOf(rec.startedAt), rec.title && rec.deviceName, rec.kind === 'audio' && 'Sound only']
    .filter(Boolean).join(' · ');
  show(q('.sent'), rec.sent);
  const finished = ready || rec.status === 'failed';
  q('.clip').disabled = !finished;
  q('.clip').onclick = () => openPlayer(rec.id);
  show(q('.clip-delete'), finished);
  q('.clip-delete').setAttribute('aria-label', `Delete ${titleOf(rec)}, ${timeOf(rec.startedAt)}`);
  q('.clip-delete').onclick = () => askToDelete(rec);
  return card;
}

for (const button of document.querySelectorAll('[data-kind]')) {
  button.addEventListener('click', () => {
    library.filter = button.dataset.kind;
    for (const other of document.querySelectorAll('[data-kind]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    renderRecordings();
  });
}
$('recordingSearch').addEventListener('input', renderRecordings);

// ---------- Player ----------

const openRecording = () => library.items.find((rec) => rec.id === library.openId);
let media = null;

function openPlayer(id) {
  library.openId = id;
  const rec = openRecording();
  $('playerError').textContent = '';
  media = null;
  if (rec.status === 'ready') {
    media = document.createElement(rec.videoType ? 'video' : 'audio');
    media.controls = true;
    media.playsInline = true;
    media.src = fileUrl(rec, rec.videoType ? 'video' : 'audio');
    media.setAttribute('aria-label', titleOf(rec));
    media.addEventListener('timeupdate', drawProgress);
    media.addEventListener('seeked', drawProgress);
  }
  $('playerMedia').replaceChildren(...(media ? [media] : []));
  $('playerMedia').classList.toggle('sound', !rec.videoType);
  $('playerWave').replaceChildren(...(rec.peaks.length ? [waveform(rec.peaks)] : []));
  show($('playerWave'), Boolean(media && rec.peaks.length));
  refreshPlayer();
  $('playerDialog').showModal();
}

// Fills in everything that can change while the player is open.
function refreshPlayer() {
  if (!library.openId) return;
  const rec = openRecording();
  if (!rec) {
    $('playerDialog').close();
    return;
  }
  $('playerTitle').textContent = titleOf(rec);
  $('playerInfo').textContent = [
    rec.title && rec.deviceName, `${dayOf(rec.startedAt)}, ${timeOf(rec.startedAt)}`,
    rec.duration && clock(rec.duration), fileSize(rec.size),
  ].filter(Boolean).join(' · ');
  if (rec.status === 'failed') $('playerError').textContent = rec.error;
  show($('playerSend'), rec.hasAudio && !rec.sent);
  show($('playerSent'), rec.sent);
  show($('playerSentLink'), Boolean(rec.sentUrl));
  if (rec.sentUrl) $('playerSentLink').href = rec.sentUrl;
  const files = [];
  if (rec.videoType) files.push(['video', 'Video', `video/${rec.videoType}`, `.${rec.videoType}`]);
  if (rec.hasAudio) files.push(['audio', 'Sound', 'audio/mp4', '.m4a']);
  if (rec.status === 'failed') files.push(['original', 'Original', 'video/webm', '.webm']);
  $('playerFiles').replaceChildren(...files.map((file) => fileRow(rec, file)));
}

const canShare = Boolean(navigator.canShare?.({ files: [new File(['x'], 'x.m4a', { type: 'audio/mp4' })] }));

function fileRow(rec, [file, label, type, extension]) {
  const row = document.createElement('div');
  row.className = 'file-row';
  const name = document.createElement('span');
  name.textContent = label;
  row.append(name);
  if (canShare && file !== 'original') {
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'btn';
    share.textContent = 'Share';
    share.setAttribute('aria-label', `Share ${label.toLowerCase()}`);
    let ready = null;
    share.onclick = async () => {
      share.disabled = true;
      try {
        if (!ready) {
          share.textContent = 'Getting file…';
          const res = await fetch(fileUrl(rec, file));
          if (!res.ok) throw new Error('The file could not be loaded.');
          ready = new File([await res.blob()], `${titleOf(rec)}${extension}`, { type });
        }
        await navigator.share({ files: [ready], title: titleOf(rec) });
        share.textContent = 'Share';
      } catch (err) {
        // Phones only allow sharing right after a tap, and a big file can take longer than that.
        share.textContent = err.name === 'NotAllowedError' && ready ? 'Ready, tap again' : 'Share';
        if (!['AbortError', 'NotAllowedError'].includes(err.name)) $('playerError').textContent = err.message;
      }
      share.disabled = false;
    };
    row.append(share);
  }
  const download = document.createElement('a');
  download.className = 'btn';
  download.href = `${fileUrl(rec, file)}?download`;
  download.textContent = 'Download';
  download.setAttribute('aria-label', `Download ${label.toLowerCase()}`);
  row.append(download);
  return row;
}

function drawProgress() {
  if (!media) return;
  const { duration } = openRecording() || {};
  const bars = $('playerWave').querySelectorAll('rect');
  const played = (media.currentTime / duration) * bars.length;
  bars.forEach((bar, i) => bar.classList.toggle('played', i < played));
}

$('playerWave').addEventListener('click', (event) => {
  const box = $('playerWave').getBoundingClientRect();
  media.currentTime = ((event.clientX - box.left) / box.width) * openRecording().duration;
});

$('playerDialog').addEventListener('close', () => {
  media?.pause();
  media = null;
  library.openId = null;
  $('playerMedia').replaceChildren();
});

$('playerRename').addEventListener('click', () => {
  $('titleError').textContent = '';
  $('titleInput').value = openRecording().title;
  $('titleInput').placeholder = openRecording().deviceName;
  $('titleDialog').showModal();
});
$('titleForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('PATCH', `/api/recordings/${library.openId}`, { title: $('titleInput').value });
    $('titleDialog').close();
  } catch (err) {
    $('titleError').textContent = err.message;
  }
});

let deleteId = null;

function askToDelete(rec) {
  deleteId = rec.id;
  const what = `${dayOf(rec.startedAt)}, ${timeOf(rec.startedAt)}${rec.duration ? `, ${clock(rec.duration)} long` : ''}.`;
  $('deleteError').textContent = '';
  $('deleteTitle').textContent = `Delete ${titleOf(rec)}?`;
  $('deleteText').textContent = rec.sent
    ? `${what} It is deleted from PocketSentry for good. The copy in pocket-sync stays.`
    : `${what} It is deleted for good.`;
  $('deleteDialog').showModal();
}
$('playerDelete').addEventListener('click', () => askToDelete(openRecording()));
$('deleteForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('DELETE', `/api/recordings/${deleteId}`);
    $('deleteDialog').close();
  } catch (err) {
    $('deleteError').textContent = err.message;
  }
});

// ---------- pocket-sync ----------

let sendAfterConnecting = false;

async function sendToPocketSync() {
  const rec = openRecording();
  $('playerError').textContent = '';
  $('playerSend').disabled = true;
  $('playerSend').textContent = 'Sending…';
  try {
    const when = new Date(rec.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    await api('POST', `/api/recordings/${rec.id}/send`, { title: rec.title || `${rec.deviceName}, ${when}` });
    await loadRecordings();
  } catch (err) {
    $('playerError').textContent = err.message;
  }
  $('playerSend').disabled = false;
  $('playerSend').textContent = 'Send to pocket-sync';
}

$('playerSend').addEventListener('click', () => {
  if (library.pocketSync) sendToPocketSync();
  else openPocketSync(true);
});

function openPocketSync(thenSend) {
  sendAfterConnecting = thenSend;
  $('pocketSyncError').textContent = '';
  $('pocketSyncUrl').value = library.pocketSync || '';
  $('pocketSyncToken').value = '';
  show($('pocketSyncDisconnect'), Boolean(library.pocketSync));
  $('pocketSyncDialog').showModal();
}
$('pocketSyncBtn').addEventListener('click', () => openPocketSync(false));

$('pocketSyncForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('pocketSyncError').textContent = '';
  $('pocketSyncSave').disabled = true;
  try {
    await api('PUT', '/api/pocketsync', { url: $('pocketSyncUrl').value, token: $('pocketSyncToken').value });
    $('pocketSyncDialog').close();
    await loadRecordings();
    if (sendAfterConnecting && openRecording()) sendToPocketSync();
    else toast('pocket-sync is connected');
  } catch (err) {
    $('pocketSyncError').textContent = err.message;
  }
  $('pocketSyncSave').disabled = false;
});

$('pocketSyncDisconnect').addEventListener('click', async () => {
  await api('DELETE', '/api/pocketsync').catch(() => {});
  $('pocketSyncDialog').close();
  loadRecordings();
});
