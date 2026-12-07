const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { vite } = require('../test-helpers/vite.js');
const ihVARP = require('../lib/ih-varp.js');

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

describe('watch mode', () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(fn, timeoutMs = 4000, intervalMs = 25) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await fn()) {
        return true;
      }
      await wait(intervalMs);
    }
    return false;
  }

  async function watch({
    files,
    reference,
    attr = 'src',
    assetDir,
    options = {},
    during,
    until
  }) {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': `<img ${attr}="${reference}">`,
      ...files
    });

    let builds = 0;
    let firstBuildDone = false;
    const watcher = await vite.build({
      root,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: path.join(root, 'out', 'site'),
        watch: {}
      },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, assetDir)],
          verbose: false,
          ...options
        }),
        {
          name: 'count-builds',
          closeBundle() {
            builds++;
            firstBuildDone = true;
          }
        }
      ]
    });

    try {
      await waitFor(() => firstBuildDone);
      await during?.(root);
      if (until) {
        await waitFor(() => until(root));
      } else {
        await wait(500);
      }
    } finally {
      if (watcher && typeof watcher.close === 'function') {
        await watcher.close();
      }
    }
    return { root, builds };
  }

  it('updates the output when a referenced file changes', async () => {
    const { root } = await watch({
      files: { 'assets/a.txt': 'one' },
      reference: 'a.txt',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/a.txt': 'two' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/a.txt'), 'utf8'),
      'two'
    );
  });

  it('copies a missing referenced file when it appears later', async () => {
    const { root } = await watch({
      files: { 'assets/.keep': '' },
      reference: 'late.txt',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/late.txt': 'appeared' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/late.txt'), 'utf8'),
      'appeared'
    );
  });

  it('does not rebuild forever if the source is the destination', async () => {
    const { builds } = await watch({
      files: { 'out/logo.png': 'x' },
      reference: '../logo.png',
      assetDir: 'out/site'
    });
    assert.ok(
      builds >= 1 && builds <= 2,
      `${builds} builds without any change`
    );
  });

  it('copies an existing .map file when the referenced JS file appears later', async () => {
    const { root } = await watch({
      files: { 'assets/late.js.map': '{"version":3}' },
      reference: 'late.js',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/late.js': 'console.log(1);' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/late.js'), 'utf8'),
      'console.log(1);'
    );
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/late.js.map'), 'utf8'),
      '{"version":3}'
    );
  });

  it('updates output when a higher-priority file in assetPaths appears later', async () => {
    const { root } = await watch({
      files: { 'p.png': 'from-root', 'assets/.keep': '' },
      reference: 'p.png',
      attr: 'data-src',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/p.png': 'from-assets' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/p.png'), 'utf8'),
      'from-assets'
    );
  });

  for (const verbose of [true, false]) {
    it(`survives an unreadable file update in watch mode and warns (verbose: ${verbose})`, async () => {
      const warnings = [];
      const { log, warn } = console;
      console.log = () => {};
      console.warn = (line) => warnings.push(String(line));
      let lockedPath;
      try {
        await watch({
          files: { 'assets/a.txt': 'one' },
          reference: 'a.txt',
          assetDir: 'assets',
          options: { verbose },
          during: (dir) => {
            lockedPath = path.join(dir, 'assets/a.txt');
            fs.writeFileSync(lockedPath, 'two');
            fs.chmodSync(lockedPath, 0o000);
          },
          until: () => warnings.some((w) => w.includes('a.txt'))
        });
      } finally {
        if (lockedPath && fs.existsSync(lockedPath)) {
          fs.chmodSync(lockedPath, 0o644);
        }
        console.log = log;
        console.warn = warn;
      }

      assert.ok(
        warnings.some((w) => w.includes('a.txt')),
        `Expected warning for unreadable a.txt, got: ${warnings.join('; ')}`
      );
    });
  }

  it('logs copied files in watch mode when verbose is true and stays silent when false', async () => {
    const logs = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = () => {};
    try {
      await watch({
        files: { 'assets/a.txt': 'one' },
        reference: 'a.txt',
        assetDir: 'assets',
        options: { verbose: true },
        during: (dir) => write(dir, { 'assets/a.txt': 'two' }),
        until: () =>
          logs.filter(
            (l) => l.includes('[OK] copied file:') && l.includes('a.txt')
          ).length >= 2
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    const copiedLogs = logs.filter(
      (l) => l.includes('[OK] copied file:') && l.includes('a.txt')
    );
    assert.equal(
      copiedLogs.length,
      2,
      `Expected 2 copied file logs (initial + watch update), got ${copiedLogs.length}: ${logs.join('\n')}`
    );

    const silentLogs = [];
    const silentWarnings = [];
    console.log = (line) => silentLogs.push(String(line));
    console.warn = (line) => silentWarnings.push(String(line));
    try {
      await watch({
        files: { 'assets/b.txt': 'one' },
        reference: 'b.txt',
        assetDir: 'assets',
        options: { verbose: false },
        during: (dir) => write(dir, { 'assets/b.txt': 'two' })
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.deepEqual(silentLogs, []);
    assert.deepEqual(silentWarnings, []);
  });

  it('handles delete and recreate in watch mode', async () => {
    const { root } = await watch({
      files: { 'assets/a.txt': 'one' },
      reference: 'a.txt',
      assetDir: 'assets',
      during: async (dir) => {
        const file = path.join(dir, 'assets/a.txt');
        fs.unlinkSync(file);
        await wait(150);
        fs.writeFileSync(file, 'recreated');
      }
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/a.txt'), 'utf8'),
      'recreated'
    );
  });

  it('settles on final content after rapid writes in watch mode', async () => {
    const { root } = await watch({
      files: { 'assets/a.txt': 'v0' },
      reference: 'a.txt',
      assetDir: 'assets',
      during: (dir) => {
        const file = path.join(dir, 'assets/a.txt');
        for (let i = 1; i <= 10; i++) {
          fs.writeFileSync(file, `v${i}`);
        }
      }
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/a.txt'), 'utf8'),
      'v10'
    );
  });

  it('copies a missing file when its new subdirectory is created later in watch mode', async () => {
    const { root } = await watch({
      files: { 'assets/.keep': '' },
      reference: 'sub/dir/b.txt',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/sub/dir/b.txt': 'nested' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/sub/dir/b.txt'), 'utf8'),
      'nested'
    );
  });

  it('does not write after watcher.close() and logs nothing when idle', async () => {
    const logs = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = () => {};
    let root;
    let builds = 0;
    let outFile;
    let srcFile;
    let logsAtIdleStart = 0;
    let logsAtIdleEnd = 0;
    try {
      const res = await watch({
        files: { 'assets/a.txt': 'one' },
        reference: 'a.txt',
        assetDir: 'assets',
        options: { verbose: true },
        during: async () => {
          await wait(300);
          logsAtIdleStart = logs.length;
          await wait(300);
          logsAtIdleEnd = logs.length;
        }
      });
      root = res.root;
      builds = res.builds;
      outFile = path.join(root, 'out/site/a.txt');
      srcFile = path.join(root, 'assets/a.txt');
    } finally {
      console.log = log;
      console.warn = warn;
    }

    const copiedLogs = logs.filter((l) => l.includes('[OK] copied file:'));
    assert.equal(copiedLogs.length, builds);
    assert.equal(logsAtIdleEnd, logsAtIdleStart);

    fs.unlinkSync(outFile);
    fs.writeFileSync(srcFile, 'after-close');
    await wait(300);
    assert.equal(fs.existsSync(outFile), false);
  });

  it('updates output when source is modified during initial build before watchers start', async () => {
    const origReadFile = fs.promises.readFile.bind(fs.promises);
    let injected = false;
    fs.promises.readFile = async (filePath, ...rest) => {
      const result = await origReadFile(filePath, ...rest);
      if (
        !injected &&
        typeof filePath === 'string' &&
        filePath.endsWith(`${path.sep}assets${path.sep}a.txt`)
      ) {
        injected = true;
        fs.writeFileSync(filePath, 'two');
        await wait(800);
      }
      return result;
    };
    try {
      const { root } = await watch({
        files: { 'assets/a.txt': 'one' },
        reference: 'a.txt',
        assetDir: 'assets',
        until: (dir) => {
          const outFile = path.join(dir, 'out/site/a.txt');
          return (
            fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8') === 'two'
          );
        }
      });
      const outFile = path.join(root, 'out/site/a.txt');
      assert.equal(fs.readFileSync(outFile, 'utf8'), 'two');
    } finally {
      fs.promises.readFile = origReadFile;
    }
  });

  it('updates output when source is modified during watch reprocess', async () => {
    const origReadFile = fs.promises.readFile.bind(fs.promises);
    let injected = false;
    fs.promises.readFile = async (filePath, ...rest) => {
      const result = await origReadFile(filePath, ...rest);
      if (
        !injected &&
        typeof filePath === 'string' &&
        filePath.endsWith(`${path.sep}assets${path.sep}a.txt`) &&
        Buffer.isBuffer(result) &&
        result.toString('utf8') === 'two'
      ) {
        injected = true;
        fs.writeFileSync(filePath, 'three');
        await wait(800);
      }
      return result;
    };
    try {
      const { root } = await watch({
        files: { 'assets/a.txt': 'one' },
        reference: 'a.txt',
        assetDir: 'assets',
        during: (dir) => write(dir, { 'assets/a.txt': 'two' }),
        until: (dir) => {
          const outFile = path.join(dir, 'out/site/a.txt');
          return (
            fs.existsSync(outFile) &&
            fs.readFileSync(outFile, 'utf8') === 'three'
          );
        }
      });
      const outFile = path.join(root, 'out/site/a.txt');
      assert.equal(fs.readFileSync(outFile, 'utf8'), 'three');
    } finally {
      fs.promises.readFile = origReadFile;
    }
  });

  it('copies missing file created during initial build before watchers start', async () => {
    const origReadFile = fs.promises.readFile.bind(fs.promises);
    let injected = false;
    fs.promises.readFile = async (filePath, ...rest) => {
      const result = await origReadFile(filePath, ...rest);
      if (
        !injected &&
        typeof filePath === 'string' &&
        filePath.endsWith(`${path.sep}assets${path.sep}first.txt`)
      ) {
        injected = true;
        fs.writeFileSync(
          path.join(path.dirname(filePath), 'late.txt'),
          'appeared-mid-build'
        );
        await wait(800);
      }
      return result;
    };
    try {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
      );
      tempDirs.push(root);
      write(root, {
        'index.html': '<img src="late.txt"><img src="first.txt">',
        'assets/first.txt': 'first'
      });
      const watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir: path.join(root, 'out', 'site'),
          watch: {}
        },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      try {
        const outFile = path.join(root, 'out/site/late.txt');
        const deadline = Date.now() + 2500;
        while (
          Date.now() < deadline &&
          (!fs.existsSync(outFile) ||
            fs.readFileSync(outFile, 'utf8') !== 'appeared-mid-build')
        ) {
          await wait(30);
        }
        assert.equal(fs.existsSync(outFile), true);
        assert.equal(fs.readFileSync(outFile, 'utf8'), 'appeared-mid-build');
      } finally {
        await watcher.close();
      }
    } finally {
      fs.promises.readFile = origReadFile;
    }
  });

  for (const [label, replace] of [
    [
      'replaces watched subdirectory by delete and recreate',
      (dir) => {
        fs.rmSync(path.join(dir, 'assets/sub'), { recursive: true });
        write(dir, { 'assets/sub/a.txt': 'two' });
      }
    ],
    [
      'replaces watched subdirectory by rename swap',
      (dir) => {
        write(dir, { 'assets/new/a.txt': 'two' });
        fs.renameSync(
          path.join(dir, 'assets/sub'),
          path.join(dir, 'assets/old')
        );
        fs.renameSync(
          path.join(dir, 'assets/new'),
          path.join(dir, 'assets/sub')
        );
      }
    ],
    [
      'replaces watched parent assets directory by delete and recreate',
      (dir) => {
        fs.rmSync(path.join(dir, 'assets'), { recursive: true });
        write(dir, { 'assets/sub/a.txt': 'two' });
      }
    ]
  ]) {
    it(`${label} and keeps watching subsequent saves`, async () => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-dir-'))
      );
      tempDirs.push(root);
      write(root, {
        'index.html': '<img data-src="sub/a.txt">',
        'assets/sub/a.txt': 'one'
      });
      const outFile = path.join(root, 'out/site/sub/a.txt');
      const watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir: path.join(root, 'out/site'), watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      try {
        await waitFor(
          () =>
            fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8') === 'one'
        );
        await wait(150);
        replace(root);
        const firstOk = await waitFor(
          () => fs.readFileSync(outFile, 'utf8') === 'two'
        );
        assert.equal(firstOk, true, 'output did not update to "two"');

        await wait(150);
        write(root, { 'assets/sub/a.txt': 'three' });
        const secondOk = await waitFor(
          () => fs.readFileSync(outFile, 'utf8') === 'three'
        );
        assert.equal(secondOk, true, 'output did not update to "three"');
      } finally {
        await watcher.close();
      }
    });
  }

  it('survives fs.watch error event and restores watching', async () => {
    const origWatch = fs.watch;
    const watchers = [];
    fs.watch = (...args) => {
      const w = origWatch(...args);
      if (typeof args[1] === 'function') {
        watchers.push(w);
      }
      return w;
    };
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    try {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-werr-'))
      );
      tempDirs.push(root);
      write(root, {
        'index.html': '<img data-src="a.txt">',
        'assets/a.txt': 'one'
      });
      const outFile = path.join(root, 'out/site/a.txt');
      const watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir: path.join(root, 'out/site'), watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      try {
        await waitFor(() => fs.existsSync(outFile));
        await waitFor(() => watchers.some((w) => w.listenerCount('error') > 0));
        const targetWatcher = watchers.find(
          (w) => w.listenerCount('error') > 0
        );
        assert.ok(targetWatcher);
        targetWatcher.emit('error', new Error('EPERM: simulated watch error'));
        await wait(150);
        write(root, { 'assets/a.txt': 'after-error' });
        const ok = await waitFor(
          () => fs.readFileSync(outFile, 'utf8') === 'after-error'
        );
        assert.equal(ok, true);
        assert.ok(
          warnings.some((w) => w.includes('EPERM: simulated watch error'))
        );
      } finally {
        await watcher.close();
      }
    } finally {
      fs.watch = origWatch;
      console.warn = warn;
    }
  });

  it('keeps watching after a writeDirectFile error in writeBundle', async () => {
    const base = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-werr2-'))
    );
    tempDirs.push(base);
    const root = path.join(base, 'project');
    const outDir = path.join(base, 'out', 'site');
    write(root, {
      'index.html': '<img data-src="../up.txt"><img data-src="a.txt">',
      'assets/a.txt': 'a1',
      'up.txt': 'u1'
    });
    fs.mkdirSync(path.join(base, 'out', 'up.txt'), { recursive: true });
    const { warn, error } = console;
    console.warn = () => {};
    console.error = () => {};
    let watcher;
    try {
      watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true, watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      await wait(400);
      write(root, { 'assets/a.txt': 'a2' });
      const ok = await waitFor(() => {
        try {
          return fs.readFileSync(path.join(outDir, 'a.txt'), 'utf8') === 'a2';
        } catch {
          return false;
        }
      });
      assert.equal(ok, true, 'output did not update to "a2" after write error');
    } finally {
      console.warn = warn;
      console.error = error;
      await watcher?.close();
    }
  });

  it('updates all outputs when rollupOptions.output is an array in watch mode', async () => {
    const base = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-multi-'))
    );
    tempDirs.push(base);
    const root = path.join(base, 'project');
    write(root, {
      'index.html': '<img data-src="a.txt">',
      'assets/a.txt': 'a1'
    });
    const outOne = path.join(base, 'one');
    const outTwo = path.join(base, 'two');
    let endCount = 0;
    const watcher = await vite.build({
      root,
      publicDir: false,
      logLevel: 'silent',
      build: {
        watch: {},
        rollupOptions: {
          output: [{ dir: outOne }, { dir: outTwo }]
        }
      },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    watcher.on('event', ({ code }) => {
      if (code === 'END') {
        endCount++;
      }
    });
    try {
      const initialOk = await waitFor(
        () =>
          endCount >= 1 &&
          fs.existsSync(path.join(outOne, 'a.txt')) &&
          fs.existsSync(path.join(outTwo, 'a.txt'))
      );
      assert.equal(initialOk, true, 'both outputs missing after initial build');
      assert.equal(fs.readFileSync(path.join(outOne, 'a.txt'), 'utf8'), 'a1');
      assert.equal(fs.readFileSync(path.join(outTwo, 'a.txt'), 'utf8'), 'a1');

      await wait(150);
      const endsAfterInitial = endCount;
      write(root, { 'assets/a.txt': 'a2' });
      const updatedOk = await waitFor(
        () =>
          fs.readFileSync(path.join(outOne, 'a.txt'), 'utf8') === 'a2' &&
          fs.readFileSync(path.join(outTwo, 'a.txt'), 'utf8') === 'a2'
      );
      assert.equal(updatedOk, true, 'not all outputs updated to "a2"');
      assert.equal(
        endCount,
        endsAfterInitial,
        'unexpected extra watch cycle after asset update'
      );
    } finally {
      await watcher.close();
    }
  });

  it('retries failed watch write on next watch update', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-retry-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img data-src="a.txt"><img data-src="b.txt">',
      'assets/a.txt': 'a1',
      'assets/b.txt': 'b1'
    });
    const outA = path.join(root, 'out/site/a.txt');
    const outB = path.join(root, 'out/site/b.txt');
    const { warn, error } = console;
    console.warn = () => {};
    console.error = () => {};
    let watcher;
    try {
      watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir: path.join(root, 'out/site'), watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      await waitFor(() => fs.existsSync(outA) && fs.existsSync(outB));
      fs.chmodSync(outA, 0o444);
      write(root, { 'assets/a.txt': 'a2-new' });
      await wait(300);
      fs.chmodSync(outA, 0o644);
      write(root, { 'assets/b.txt': 'b2' });
      const ok = await waitFor(
        () =>
          fs.readFileSync(outA, 'utf8') === 'a2-new' &&
          fs.readFileSync(outB, 'utf8') === 'b2'
      );
      assert.equal(ok, true, 'failed write was not retried on next update');
    } finally {
      if (fs.existsSync(outA)) {
        fs.chmodSync(outA, 0o644);
      }
      console.warn = warn;
      console.error = error;
      await watcher?.close();
    }
  });

  it('restores externally deleted output file on next watch update', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-delout-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img data-src="a.txt"><img data-src="b.txt">',
      'assets/a.txt': 'a1',
      'assets/b.txt': 'b1'
    });
    const outA = path.join(root, 'out/site/a.txt');
    const outB = path.join(root, 'out/site/b.txt');
    const watcher = await vite.build({
      root,
      publicDir: false,
      logLevel: 'silent',
      build: { outDir: path.join(root, 'out/site'), watch: {} },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await waitFor(() => fs.existsSync(outA) && fs.existsSync(outB));
      fs.unlinkSync(outA);
      write(root, { 'assets/b.txt': 'b2' });
      const ok = await waitFor(
        () =>
          fs.existsSync(outA) &&
          fs.readFileSync(outA, 'utf8') === 'a1' &&
          fs.readFileSync(outB, 'utf8') === 'b2'
      );
      assert.equal(ok, true, 'deleted output file was not restored');
    } finally {
      await watcher.close();
    }
  });

  it('writes remaining direct files and retries failed ones when an earlier direct file errors in writeBundle', async () => {
    const base = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-werr3-'))
    );
    tempDirs.push(base);
    const root = path.join(base, 'project');
    const outDir = path.join(base, 'out', 'site');
    const secondOut = path.join(base, 'out', 'two.txt');
    write(root, {
      'index.html':
        '<img data-src="../one.txt"><img data-src="../two.txt"><img data-src="a.txt">',
      'assets/a.txt': 'a1',
      'one.txt': 'one',
      'two.txt': 'two-new'
    });
    fs.mkdirSync(path.join(base, 'out', 'one.txt'), { recursive: true });
    write(base, { 'out/two.txt': 'two-OLD' });
    const { warn, error } = console;
    console.warn = () => {};
    console.error = () => {};
    let watcher;
    try {
      watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true, watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      await wait(400);
      fs.rmSync(path.join(base, 'out', 'one.txt'), { recursive: true });
      write(root, { 'assets/a.txt': 'a2' });
      const ok = await waitFor(
        () =>
          fs.readFileSync(secondOut, 'utf8') === 'two-new' &&
          fs.readFileSync(path.join(outDir, 'a.txt'), 'utf8') === 'a2'
      );
      assert.equal(
        ok,
        true,
        'second direct file stayed stale after first error'
      );
    } finally {
      console.warn = warn;
      console.error = error;
      await watcher?.close();
    }
  });

  it('warns once and falls back to periodic check when fs.watch throws ENOSPC (verbose: false)', async () => {
    const origWatch = fs.watch;
    const warnings = [];
    const { warn } = console;
    fs.watch = (...args) => {
      if (typeof args[1] === 'function') {
        const err = new Error(
          'ENOSPC: System limit for number of file watchers reached'
        );
        err.code = 'ENOSPC';
        throw err;
      }
      return origWatch(...args);
    };
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-enospc-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img data-src="a.txt">',
      'assets/a.txt': 'a1'
    });
    const outFile = path.join(root, 'out/site/a.txt');
    let watcher;
    try {
      watcher = await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: { outDir: path.join(root, 'out/site'), watch: {} },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      const initialReady = await waitFor(
        () =>
          fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8') === 'a1'
      );
      assert.equal(initialReady, true, 'initial output a1 was not written');
      const enospcWarnings = warnings.filter(
        (w) => w.includes('ENOSPC') && w.includes('assets')
      );
      assert.equal(enospcWarnings.length, 1);

      write(root, { 'assets/a.txt': 'a2' });
      const updated = await waitFor(
        () =>
          fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8') === 'a2'
      );
      assert.equal(
        updated,
        true,
        'fallback did not update output after ENOSPC'
      );
    } finally {
      fs.watch = origWatch;
      console.warn = warn;
      await watcher?.close();
    }
  });

  it('updates output when a shadowed source is deleted and falls back to an unchanged higher-level source', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img data-src="x.txt">',
      'sub/page.html': '<img data-src="x.txt">',
      'assets/x.txt': 'from-root',
      'assets/sub/x.txt': 'from-sub'
    });
    const outRoot = path.join(root, 'out/site');
    const subOut = path.join(outRoot, 'sub/x.txt');
    const watcher = await vite.build({
      root,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: outRoot,
        watch: {},
        rollupOptions: {
          input: {
            main: path.join(root, 'index.html'),
            sub: path.join(root, 'sub/page.html')
          }
        }
      },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      const ready = await waitFor(
        () =>
          fs.existsSync(subOut) &&
          fs.readFileSync(subOut, 'utf8') === 'from-sub'
      );
      assert.equal(ready, true);

      fs.rmSync(path.join(root, 'assets/sub/x.txt'));
      const updated = await waitFor(
        () =>
          fs.existsSync(subOut) &&
          fs.readFileSync(subOut, 'utf8') === 'from-root'
      );
      assert.equal(
        updated,
        true,
        'sub/x.txt did not fall back to assets/x.txt after deleting assets/sub/x.txt'
      );
    } finally {
      await watcher.close();
    }
  });
});
