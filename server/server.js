const path = require('path');
const { createServer } = require('./app');

const PORT = process.env.PORT || 8080;

const { server, close } = createServer({
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  publicUrl: process.env.PUBLIC_URL || '',
  trustProxy: process.env.TRUST_PROXY || undefined,
});

server.listen(PORT, () => {
  console.log(`PocketSentry is listening on port ${PORT}`);
  if (process.env.AUTH_TOKEN) {
    console.warn('AUTH_TOKEN is no longer used and can be removed. Devices are paired from the dashboard.');
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => close().then(() => process.exit(0)));
}
