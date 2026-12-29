const path = require('path');
const { tests } = require('@iobroker/testing');

// Starts the adapter in a real js-controller, without a connection to Aqara
tests.integration(path.join(__dirname, '..'));
