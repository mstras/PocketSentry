// Forgot the password? Run this, then restart the server for a new setup code.
// Paired devices are kept.
const path = require('path');
const { Store } = require('./store');

const store = new Store(process.env.DATA_DIR || path.join(__dirname, 'data'));
store.resetLogin();
store.close();
console.log('Login removed. Restart the server, then use the setup code from its log.');
