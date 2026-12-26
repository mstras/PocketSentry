const fs = require('fs');

class PocketSyncError extends Error {}

// Talks to pocket-sync's upload API (docs/api.md, "Uploads" in mstras/pocket-sync).
// Its upload tokens can add recordings and nothing else.
async function post(url, token, form, timeoutMs) {
  let res;
  try {
    res = await fetch(`${url}/api/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: 'manual', // never hand the token to another address
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') throw new PocketSyncError('pocket-sync took too long to answer.');
    throw new PocketSyncError(`Couldn't reach pocket-sync (${err.cause?.code || err.message}). Check the address.`);
  }
  const body = await res.json().catch(() => null);
  if (!body || typeof body.ok !== 'boolean') {
    throw new PocketSyncError(
      'That address answered, but not as pocket-sync. If a proxy login protects it, let /api/upload through.'
    );
  }
  return { status: res.status, body };
}

// pocket-sync checks the token before it looks for a file, so an empty form tests both.
async function checkConnection(url, token) {
  const form = new FormData();
  form.append('title', 'Connection test');
  const { status, body } = await post(url, token, form, 15000);
  if (status === 401) throw new PocketSyncError('pocket-sync refused that token. Create a new upload token there.');
  if (status !== 400) throw new PocketSyncError(body.detail || 'pocket-sync gave an unexpected answer.');
}

async function sendAudio({ url, token, file, title, recordedAt }) {
  const form = new FormData();
  form.append('title', title);
  form.append('recorded_at', new Date(recordedAt).toISOString());
  form.append('file', await fs.openAsBlob(file, { type: 'audio/mp4' }), 'recording.m4a');
  const { status, body } = await post(url, token, form, 10 * 60 * 1000);
  if (status === 401) throw new PocketSyncError('pocket-sync refused the token. Connect it again with a new one.');
  if (!body.ok || !/^[\w-]+$/.test(body.id)) {
    throw new PocketSyncError(body.detail || 'pocket-sync did not accept the recording.');
  }
  return { id: body.id, duplicate: Boolean(body.duplicate) };
}

module.exports = { checkConnection, sendAudio, PocketSyncError };
