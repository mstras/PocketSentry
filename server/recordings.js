const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');

const run = promisify(execFile);

const PEAKS = 96;
const PEAK_RATE = 8000;
const MIN_FREE_BYTES = 500 * 1024 * 1024;

class RecordingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Keeps recordings in <dataDir>/recordings/<id>/.
// The browser uploads while it records, so a closed tab loses a few seconds at most.
// ffmpeg then turns the upload into files that seek properly and play everywhere.
class Recordings {
  constructor({ store, dataDir, onChange = () => {}, idleMs = 2 * 60 * 1000, log = console.log }) {
    this.store = store;
    this.root = dataDir && path.join(dataDir, 'recordings');
    this.onChange = onChange;
    this.idleMs = idleMs;
    this.log = log;
    this.uploads = new Map(); // id -> { next, lastAt }
    this.queue = Promise.resolve();
    if (this.root) fs.mkdirSync(this.root, { recursive: true });
    // Pick up whatever a restart interrupted.
    for (const { id } of store.unfinishedRecordings()) this.finish(id);
  }

  dir(id) {
    return path.join(this.root, id);
  }

  start({ deviceId, kind }) {
    if (!this.root) throw new RecordingError(503, 'Recordings need a data folder.');
    const device = this.store.listDevices().find((d) => d.id === deviceId);
    if (!device) throw new RecordingError(404, 'Device not found.');
    this.checkSpace();
    const id = crypto.randomUUID();
    fs.mkdirSync(this.dir(id), { recursive: true });
    this.store.createRecording({ id, deviceName: device.name, kind: kind === 'audio' ? 'audio' : 'video' });
    this.uploads.set(id, { next: 0, lastAt: Date.now() });
    this.onChange();
    return id;
  }

  checkSpace() {
    const { bavail, bsize } = fs.statfsSync(this.root);
    if (bavail * bsize < MIN_FREE_BYTES) throw new RecordingError(507, 'The server is almost out of disk space.');
  }

  addChunk(id, seq, data) {
    const upload = this.uploads.get(id);
    if (!upload) throw new RecordingError(409, 'This recording has already ended.');
    upload.lastAt = Date.now();
    if (seq < upload.next) return; // a retry of a piece that did arrive
    if (seq > upload.next) throw new RecordingError(409, 'A piece of the recording is missing.');
    this.checkSpace();
    fs.appendFileSync(path.join(this.dir(id), 'source'), data);
    upload.next += 1;
  }

  // Ends the upload and prepares the files. One at a time, to go easy on small servers.
  finish(id) {
    this.uploads.delete(id);
    this.store.updateRecording(id, { status: 'processing' });
    this.onChange();
    this.queue = this.queue.then(() => this.process(id)).catch((err) => {
      this.log(`Recording ${id}: ${err.message}`);
    });
    return this.queue;
  }

  // Finishes recordings whose browser went away. Called regularly.
  finishIdle() {
    for (const [id, upload] of this.uploads) {
      if (Date.now() - upload.lastAt > this.idleMs) this.finish(id);
    }
  }

  async process(id) {
    const recording = this.store.getRecording(id);
    if (!recording) return; // deleted in the meantime
    const dir = this.dir(id);
    const source = path.join(dir, 'source');
    if (!fs.existsSync(source) || fs.statSync(source).size === 0) {
      this.remove(id);
      return;
    }
    try {
      const { stdout } = await run('ffprobe', [
        '-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=format_name', '-of', 'json', source,
      ]);
      const probe = JSON.parse(stdout);
      const codec = (type) => probe.streams.find((s) => s.codec_type === type)?.codec_name;
      if (!codec('audio') && !codec('video')) throw new Error('nothing was recorded');

      const changes = { kind: codec('video') ? 'video' : 'audio', video: null, audio: null, peaks: null };
      let duration = 0;

      if (codec('video')) {
        const mp4 = probe.format.format_name.includes('mp4');
        changes.video = mp4 ? 'video.mp4' : 'video.webm';
        const file = path.join(dir, changes.video);
        // Browsers leave out the length and index, so without this you couldn't skip around.
        await this.ffmpeg(['-i', source, '-c', 'copy', ...(mp4 ? ['-movflags', '+faststart'] : []), file]);
        duration = await this.duration(file);
        const at = String(Math.min(1, duration / 2));
        await this.ffmpeg([
          '-ss', at, '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', path.join(dir, 'thumb.jpg'),
        ]);
      }
      if (codec('audio')) {
        changes.audio = 'audio.m4a';
        const file = path.join(dir, changes.audio);
        const encode = codec('audio') === 'aac' ? ['copy'] : ['aac', '-b:a', '96k'];
        await this.ffmpeg(['-i', source, '-vn', '-c:a', ...encode, '-movflags', '+faststart', file]);
        duration = Math.max(duration, await this.duration(file));
        changes.peaks = JSON.stringify(await this.peaks(file, duration));
      }
      if (!this.store.getRecording(id)) return;
      fs.rmSync(source);
      const size = fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
      this.store.updateRecording(id, { ...changes, duration, size, status: 'ready', error: null });
    } catch (err) {
      if (!this.store.getRecording(id)) return;
      const missing = err.code === 'ENOENT';
      this.log(`Recording ${id} could not be prepared: ${missing ? 'ffmpeg is not installed' : err.message}`);
      this.store.updateRecording(id, {
        status: 'failed',
        size: fs.statSync(source).size,
        error: missing
          ? 'ffmpeg is not installed on the server. You can still download the original.'
          : 'This recording could not be prepared. You can still download the original.',
      });
    }
    this.onChange();
  }

  ffmpeg(args) {
    return run('ffmpeg', ['-v', 'error', '-y', ...args]);
  }

  async duration(file) {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    return Number(stdout) || 0;
  }

  // The loudest moment in each slice, from 0 to 100, for drawing the waveform.
  peaks(file, duration) {
    return new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', [
        '-v', 'error', '-i', file, '-ac', '1', '-ar', String(PEAK_RATE), '-f', 's16le', '-',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
      const slice = Math.max(1, Math.ceil((duration * PEAK_RATE) / PEAKS));
      const peaks = new Array(PEAKS).fill(0);
      let index = 0;
      let rest = Buffer.alloc(0);
      child.stdout.on('data', (chunk) => {
        const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
        const end = data.length - (data.length % 2);
        for (let i = 0; i < end; i += 2, index += 1) {
          const at = Math.min(PEAKS - 1, Math.floor(index / slice));
          const level = Math.abs(data.readInt16LE(i));
          if (level > peaks[at]) peaks[at] = level;
        }
        rest = data.subarray(end);
      });
      child.on('error', reject);
      child.on('close', () => {
        const top = Math.max(1, ...peaks);
        resolve(peaks.map((level) => Math.round((level / top) * 100)));
      });
    });
  }

  // The path of one of a recording's files, or null.
  file(recording, which) {
    const name = {
      video: recording.video,
      audio: recording.audio,
      thumb: recording.video && 'thumb.jpg',
      original: recording.status === 'failed' && 'source',
    }[which];
    return name ? path.join(this.dir(recording.id), name) : null;
  }

  remove(id) {
    this.uploads.delete(id);
    const removed = this.store.deleteRecording(id);
    if (removed) fs.rmSync(this.dir(id), { recursive: true, force: true });
    this.onChange();
    return removed;
  }
}

module.exports = { Recordings, RecordingError };
