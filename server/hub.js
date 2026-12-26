const crypto = require('crypto');

const CAMERAS = ['rear', 'front'];

function send(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

// Routes signaling between browsers (viewers) and phones (devices).
// Each device has at most one stream, owned by one viewer. Every stream gets its
// own sessionId, so late messages from an earlier stream are dropped.
class Hub {
  constructor(store, iceServers) {
    this.store = store;
    this.iceServers = iceServers;
    this.viewers = new Set();
    this.devices = new Map(); // deviceId -> { ws, stream: null | { id, viewer, mode } }
  }

  deviceListFor(viewer) {
    return this.store.listDevices().map((device) => {
      const live = this.devices.get(device.id);
      const stream = live?.stream;
      return {
        ...device,
        online: Boolean(live),
        stream: stream ? { mode: stream.mode, mine: stream.viewer === viewer } : null,
      };
    });
  }

  broadcastDevices() {
    for (const viewer of this.viewers) {
      send(viewer, { type: 'devices', devices: this.deviceListFor(viewer) });
    }
  }

  // Tells open dashboards to load the recordings list again.
  notifyRecordings() {
    for (const viewer of this.viewers) send(viewer, { type: 'recordings' });
  }

  notifyPaired(device) {
    for (const viewer of this.viewers) {
      send(viewer, { type: 'paired', deviceId: device.id, name: device.name });
    }
    this.broadcastDevices();
  }

  addViewer(ws) {
    this.viewers.add(ws);
    send(ws, { type: 'devices', devices: this.deviceListFor(ws) });
    ws.on('message', (raw) => this.onViewerMessage(ws, parse(raw)));
    ws.on('close', () => {
      this.viewers.delete(ws);
      // Never leave a camera or microphone running with nobody watching.
      for (const live of this.devices.values()) {
        if (live.stream?.viewer === ws) this.endStream(live);
      }
      this.broadcastDevices();
    });
  }

  addDevice(ws, deviceId) {
    const previous = this.devices.get(deviceId);
    if (previous) {
      this.dropDevice(deviceId, previous);
      previous.ws.close(4003, 'Replaced by a newer connection');
    }
    const live = { ws, stream: null };
    this.devices.set(deviceId, live);
    this.store.touchDevice(deviceId);
    ws.on('message', (raw) => this.onDeviceMessage(deviceId, live, parse(raw)));
    ws.on('close', () => {
      if (this.devices.get(deviceId) !== live) return;
      this.store.touchDevice(deviceId);
      this.dropDevice(deviceId, live);
      this.broadcastDevices();
    });
    this.broadcastDevices();
  }

  dropDevice(deviceId, live) {
    this.devices.delete(deviceId);
    if (live.stream) {
      send(live.stream.viewer, { type: 'stream_stopped', deviceId, reason: 'Device disconnected.' });
      live.stream = null;
    }
  }

  // Called after a device was deleted from the store.
  disconnectDevice(deviceId) {
    const live = this.devices.get(deviceId);
    if (live) {
      this.dropDevice(deviceId, live);
      live.ws.close(4001, 'Device removed');
    }
    this.broadcastDevices();
  }

  disconnectSession(sessionId) {
    for (const viewer of this.viewers) {
      if (viewer.sessionId === sessionId) viewer.close(4001, 'Signed out');
    }
  }

  endStream(live) {
    send(live.ws, { type: 'stop', sessionId: live.stream.id });
    live.stream = null;
  }

  onViewerMessage(viewer, msg) {
    if (!msg || typeof msg.deviceId !== 'string') return;
    const { deviceId } = msg;
    const live = this.devices.get(deviceId);

    if (msg.type === 'start') {
      if (!live) {
        send(viewer, { type: 'error', deviceId, message: 'Device is offline.' });
        return;
      }
      if (live.stream && live.stream.viewer !== viewer) {
        if (!msg.takeOver) {
          send(viewer, { type: 'busy', deviceId });
          return;
        }
        send(live.stream.viewer, {
          type: 'stream_stopped',
          deviceId,
          reason: 'Another browser took over this stream.',
        });
      }
      const mode = msg.mode === 'audio' ? 'audio' : 'video';
      live.stream = { id: crypto.randomUUID(), viewer, mode };
      send(live.ws, {
        type: mode === 'audio' ? 'start_audio' : 'start_video',
        sessionId: live.stream.id,
        camera: this.store.getCamera(deviceId),
        iceServers: this.iceServers(),
      });
      this.broadcastDevices();
      return;
    }

    if (!live?.stream || live.stream.viewer !== viewer) return;

    if (msg.type === 'stop') {
      this.endStream(live);
      this.broadcastDevices();
    } else if (msg.type === 'camera' && CAMERAS.includes(msg.camera)) {
      send(live.ws, { type: 'camera', camera: msg.camera, sessionId: live.stream.id });
    } else if ((msg.type === 'answer' || msg.type === 'ice') && msg.sessionId === live.stream.id) {
      const { deviceId: _omit, ...payload } = msg;
      send(live.ws, payload);
    }
  }

  onDeviceMessage(deviceId, live, msg) {
    if (!msg || !live.stream || msg.sessionId !== live.stream.id) return;
    const { viewer } = live.stream;
    if (msg.type === 'offer') {
      send(viewer, { ...msg, deviceId, iceServers: this.iceServers() });
    } else if (msg.type === 'ice') {
      send(viewer, { ...msg, deviceId });
    } else if (msg.type === 'camera' && CAMERAS.includes(msg.camera)) {
      // The phone says which camera it is using now. Start with that one next time.
      this.store.setCamera(deviceId, msg.camera);
      send(viewer, { type: 'camera', deviceId, camera: msg.camera });
    } else if (msg.type === 'stream_stopped') {
      live.stream = null;
      send(viewer, { type: 'stream_stopped', deviceId, reason: 'Stream stopped by the device.' });
      this.broadcastDevices();
    }
  }
}

function parse(raw) {
  try {
    const msg = JSON.parse(raw.toString());
    return msg && typeof msg === 'object' ? msg : null;
  } catch {
    return null;
  }
}

module.exports = { Hub };
