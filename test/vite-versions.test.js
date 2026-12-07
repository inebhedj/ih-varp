// Runs the core tests with Vite 6 and Vite 7.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { supportsVite7Plus } = require('../test-helpers/vite.js');

const files = [
  path.join(__dirname, 'references.test.js'),
  path.join(__dirname, 'build.test.js'),
  path.join(__dirname, 'watch.test.js'),
  path.join(__dirname, 'dev-server.test.js')
];

for (const pkg of ['vite6', 'vite7']) {
  const skip =
    pkg === 'vite7' && !supportsVite7Plus
      ? 'Vite 7 requires Node >= 20.19'
      : false;
  describe(pkg, { skip }, () => {
    for (const file of files) {
      it(`passes ${path.basename(file)} with ${pkg}`, () => {
        const result = spawnSync(process.execPath, [file], {
          env: { ...process.env, IHVARP_VITE: pkg },
          encoding: 'utf8'
        });
        assert.equal(
          result.status,
          0,
          `${result.stdout}\n${result.stderr}`.trim()
        );
      });
    }
  });
}
