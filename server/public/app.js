const wsBadge = document.getElementById('wsBadge');
const deviceBadge = document.getElementById('deviceBadge');
const tokenInput = document.getElementById('tokenInput');
const connectBtn = document.getElementById('connectBtn');
const startVideoBtn = document.getElementById('startVideoBtn');
const startAudioBtn = document.getElementById('startAudioBtn');
const stopBtn = document.getElementById('stopBtn');
const recordBtn = document.getElementById('recordBtn');
const statusText = document.getElementById('statusText');
const remoteVideo = document.getElementById('remoteVideo');
const audioPlaceholder = document.getElementById('audioPlaceholder');

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

let ws = null;
let pc = null;
let deviceOnline = false;
let mediaRecorder = null;
let recordedChunks = [];

// Restore saved token
tokenInput.value = localStorage.getItem('remote_av_token') || '';

function setBadge(el, online, label) {
  el.textContent = label;
  el.classList.toggle('online', online);
  el.classList.toggle('offline', !online);
}

function updateControls() {
  const wsConnected = ws && ws.readyState === WebSocket.OPEN;
  const canCommand = wsConnected && deviceOnline;
  startVideoBtn.disabled = !canCommand;
  startAudioBtn.disabled = !canCommand;
  stopBtn.disabled = !canCommand;
  recordBtn.disabled = !remoteVideo.srcObject;
}

function sendSignal(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function closePeerConnection() {
  stopLocalRecording();
  if (pc) {
    pc.close();
    pc = null;
  }
  remoteVideo.srcObject = null;
  audioPlaceholder.classList.add('hidden');
  updateControls();
}

function createPeerConnection() {
  closePeerConnection();
  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendSignal({
        type: 'ice',
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      });
    }
  };

  pc.ontrack = (event) => {
    const [stream] = event.streams;
    if (!stream) return;
    remoteVideo.srcObject = stream;
    const hasVideo = stream.getVideoTracks().length > 0;
    audioPlaceholder.classList.toggle('hidden', hasVideo);
    updateControls();
  };

  pc.onconnectionstatechange = () => {
    if (!pc) return;
    statusText.textContent = `WebRTC state: ${pc.connectionState}`;
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      closePeerConnection();
    }
  };

  return pc;
}

async function handleOffer(msg) {
  const peer = createPeerConnection();
  await peer.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
  const answer = await peer.createAnswer();
  await peer.setLocalDescription(answer);
  sendSignal({ type: 'answer', sdp: answer.sdp });
  statusText.textContent = 'Connected to device stream.';
}

async function handleIce(msg) {
  if (!pc || !msg.candidate) return;
  try {
    await pc.addIceCandidate({
      candidate: msg.candidate,
      sdpMid: msg.sdpMid,
      sdpMLineIndex: msg.sdpMLineIndex,
    });
  } catch (err) {
    console.error('Failed to add ICE candidate', err);
  }
}

function connectWebSocket() {
  const token = tokenInput.value.trim();
  if (!token) {
    statusText.textContent = 'Please enter an auth token.';
    return;
  }
  localStorage.setItem('remote_av_token', token);

  if (ws) {
    ws.close();
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?role=viewer&token=${encodeURIComponent(token)}`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    setBadge(wsBadge, true, 'Server: Connected');
    statusText.textContent = 'Connected to server.';
    updateControls();
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'device_status') {
      deviceOnline = Boolean(msg.online);
      setBadge(deviceBadge, deviceOnline, deviceOnline ? 'Device: Online' : 'Device: Offline');
      if (!deviceOnline) {
        closePeerConnection();
      }
      updateControls();
    } else if (msg.type === 'offer') {
      await handleOffer(msg);
    } else if (msg.type === 'ice') {
      await handleIce(msg);
    } else if (msg.type === 'stream_stopped') {
      closePeerConnection();
      statusText.textContent = 'Stream stopped by device.';
    } else if (msg.type === 'error') {
      statusText.textContent = `Error: ${msg.message}`;
    }
  };

  ws.onclose = (event) => {
    setBadge(wsBadge, false, 'Server: Disconnected');
    setBadge(deviceBadge, false, 'Device: Offline');
    deviceOnline = false;
    closePeerConnection();
    updateControls();
    statusText.textContent = event.reason ? `Disconnected: ${event.reason}` : 'Disconnected from server.';
  };
}

function stopLocalRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  mediaRecorder = null;
  recordBtn.textContent = 'Record Locally';
  recordBtn.classList.remove('recording');
}

recordBtn.addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    stopLocalRecording();
    return;
  }

  const stream = remoteVideo.srcObject;
  if (!stream) return;

  recordedChunks = [];
  mediaRecorder = new MediaRecorder(stream);
  mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) recordedChunks.push(e.data);
  };
  mediaRecorder.onstop = () => {
    const blob = new Blob(recordedChunks, { type: recordedChunks[0]?.type || 'video/webm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `remote-capture-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
    a.click();
    URL.revokeObjectURL(url);
  };

  mediaRecorder.start();
  recordBtn.textContent = 'Stop Recording';
  recordBtn.classList.add('recording');
});

connectBtn.addEventListener('click', connectWebSocket);

startVideoBtn.addEventListener('click', () => {
  statusText.textContent = 'Requesting video + audio stream...';
  sendSignal({ type: 'start_video' });
});

startAudioBtn.addEventListener('click', () => {
  statusText.textContent = 'Requesting audio-only stream...';
  sendSignal({ type: 'start_audio' });
});

stopBtn.addEventListener('click', () => {
  sendSignal({ type: 'stop' });
  closePeerConnection();
  statusText.textContent = 'Sent stop command.';
});
