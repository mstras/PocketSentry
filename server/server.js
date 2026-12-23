const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const AUTH_TOKEN = process.env.AUTH_TOKEN || 'changeme-secret-token';

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, deviceConnected: Boolean(deviceSocket) });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

let deviceSocket = null;
const viewerSockets = new Set();

function safeSend(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastDeviceStatus() {
  const online = Boolean(deviceSocket && deviceSocket.readyState === deviceSocket.OPEN);
  for (const viewer of viewerSockets) {
    safeSend(viewer, { type: 'device_status', online });
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get('token');
  const role = url.searchParams.get('role'); // 'device' or 'viewer'

  if (token !== AUTH_TOKEN) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  if (role !== 'device' && role !== 'viewer') {
    ws.close(4002, 'Invalid role');
    return;
  }

  ws.role = role;
  ws.isAlive = true;

  if (role === 'device') {
    if (deviceSocket && deviceSocket !== ws) {
      deviceSocket.close(4003, 'Replaced by newer device connection');
    }
    deviceSocket = ws;
    console.log('[WS] Android device connected');
    broadcastDeviceStatus();
  } else {
    viewerSockets.add(ws);
    console.log(`[WS] Viewer connected (total: ${viewerSockets.size})`);
    safeSend(ws, {
      type: 'device_status',
      online: Boolean(deviceSocket && deviceSocket.readyState === deviceSocket.OPEN),
    });
  }

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (ws.role === 'viewer') {
      // Viewer -> Device: commands (start_video, start_audio, stop) and WebRTC answer/ice
      if (!deviceSocket || deviceSocket.readyState !== deviceSocket.OPEN) {
        safeSend(ws, { type: 'error', message: 'Device is offline' });
        return;
      }
      safeSend(deviceSocket, msg);
    } else if (ws.role === 'device') {
      // Device -> Viewers: state updates and WebRTC offer/ice
      for (const viewer of viewerSockets) {
        safeSend(viewer, msg);
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'device' && deviceSocket === ws) {
      deviceSocket = null;
      console.log('[WS] Android device disconnected');
      broadcastDeviceStatus();
    } else if (ws.role === 'viewer') {
      viewerSockets.delete(ws);
      console.log(`[WS] Viewer disconnected (total: ${viewerSockets.size})`);
    }
  });
});

// Keepalive ping to detect dropped mobile connections
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`Remote AV server listening on http://localhost:${PORT}`);
  console.log(`WebSocket endpoint: ws://localhost:${PORT}/ws`);
  if (AUTH_TOKEN === 'changeme-secret-token') {
    console.warn('WARNING: Using default AUTH_TOKEN. Set AUTH_TOKEN env var in production.');
  }
});
