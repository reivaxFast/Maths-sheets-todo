// Writes the app's version (from package.json) into version.js, which Settings shows.
// Runs by itself after `npm version` (the "version" script in package.json).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
fs.writeFileSync(path.join(root, 'version.js'),
  `// Written by scripts/write-version.js from package.json. Don't edit by hand.\nconst APP_VERSION = '${version}';\n`);
console.log(`version.js: ${version}`);
