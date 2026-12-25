const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STUN = { urls: ['stun:stun.l.google.com:19302'] };
const LOGIN_SECONDS = 24 * 60 * 60;

// Must match the ports that docker-compose.yml opens for the relay.
const RELAY_PORTS = [20160, 20209];

// Relays go to phones on the local network, so private addresses have to stay
// reachable. The host itself and Docker's own networks don't.
const BLOCKED_PEERS = [
  '0.0.0.0-0.255.255.255',
  '127.0.0.0-127.255.255.255',
  '169.254.0.0-169.254.255.255',
  '172.16.0.0-172.31.255.255',
  '::1',
  'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
];

function readOrCreateSecret(file) {
  try {
    const saved = /^static-auth-secret=(.+)$/m.exec(fs.readFileSync(file, 'utf8'));
    if (saved) return saved[1];
  } catch { /* first run */ }
  return crypto.randomBytes(32).toString('hex');
}

function writeConfig(file, secret) {
  const config = [
    '# Written by the PocketSentry server each time it starts. Changes are lost.',
    'listening-port=3478',
    `min-port=${RELAY_PORTS[0]}`,
    `max-port=${RELAY_PORTS[1]}`,
    'realm=pocketsentry',
    'fingerprint',
    'use-auth-secret',
    `static-auth-secret=${secret}`,
    'no-tls',
    'no-dtls',
    'no-tcp-relay',
    'no-multicast-peers',
    'no-cli',
    'log-file=stdout',
    ...BLOCKED_PEERS.map((range) => `denied-peer-ip=${range}`),
    '',
  ].join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Replace the file, because an older one may belong to the relay's user.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, config, { mode: 0o600 });
  try {
    fs.chownSync(file, 65534, 65534); // "nobody", which the coturn image runs as
  } catch { /* not root, so not in Docker */ }
}

// Returns a function that gives the addresses and a temporary login for one stream.
function createIceServers({ dataDir, host = '', port = 3478, secret = '', log = console.log } = {}) {
  if (!host) return () => [STUN];
  if (!/^[a-z0-9.-]+$/i.test(host)) {
    log('TURN_HOST must be a plain name or IPv4 address, like turn.example.com. The relay is off.');
    return () => [STUN];
  }

  let key = secret;
  if (dataDir) {
    const file = path.join(dataDir, 'turn', 'turnserver.conf');
    key = key || readOrCreateSecret(file);
    writeConfig(file, key);
  }
  if (!key) return () => [STUN];
  log(`Streams can use the relay at ${host}:${port}`);

  return () => {
    // coturn's shared-secret login: the name is its expiry time, the password its signature.
    const username = `${Math.floor(Date.now() / 1000) + LOGIN_SECONDS}:pocketsentry`;
    const credential = crypto.createHmac('sha1', key).update(username).digest('base64');
    return [
      STUN,
      {
        urls: [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`],
        username,
        credential,
      },
    ];
  };
}

module.exports = { createIceServers };
