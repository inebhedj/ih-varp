// Tests from the point of view of a user: real Vite builds, real dev server,
// browser URL rules, ESM/CJS imports, and packed tarball contents.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir, cleanupTempDirs } = require('../test-helpers/temp.js');
const { vite } = require('../test-helpers/vite.js');
const ihVARP = require('../lib/ih-varp.js');

const tempDirs = [];

afterEach(() => cleanupTempDirs(tempDirs));

function project(files) {
  const root = makeTempDir(tempDirs);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');

describe('with Vite dev server', () => {
  async function withServer(root, base, pluginOptions, fn, usePlugin = true) {
    const server = await vite.createServer({
      root,
      base,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: usePlugin
        ? [
            ihVARP({
              assetPaths: [path.join(root, 'assets')],
              verbose: false,
              ...pluginOptions
            })
          ]
        : []
    });
    try {
      await server.listen();
      const address = server.httpServer.address();
      const origin = `http://127.0.0.1:${address.port}`;
      await fn(origin);
    } finally {
      await server.close();
    }
  }

  it('serves referenced files, respects public/ priority, and blocks unreferenced/traversal paths', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body>' +
        '<img src="img/a.png?v=1">' +
        '<img src="logo.png">' +
        '<img src="skip.png">' +
        '<link rel="stylesheet" href="app.css">' +
        '</body></html>',
      'skip.html':
        '<!doctype html><html><body><img src="from-skipped-html.png"></body></html>',
      'public/logo.png': 'from-public',
      'assets/logo.png': 'from-assets',
      'assets/img/a.png': 'asset-a',
      'assets/skip.png': 'skipped-asset',
      'assets/from-skipped-html.png': 'skipped-html',
      'assets/secret.txt': 'unreferenced',
      'assets/app.css': 'body{}',
      'assets/app.css.map': '{"version":3}'
    });

    await withServer(
      root,
      '/',
      { exceptHTML: ['skip.html'], exceptAssets: ['skip.png'] },
      async (origin) => {
        const resA = await fetch(`${origin}/img/a.png?v=1`);
        assert.equal(resA.status, 200);
        assert.equal(await resA.text(), 'asset-a');

        const resLogo = await fetch(`${origin}/logo.png`);
        assert.equal(resLogo.status, 200);
        assert.equal(await resLogo.text(), 'from-public');

        const resMap = await fetch(`${origin}/app.css.map`);
        assert.equal(resMap.status, 200);
        assert.equal(await resMap.text(), '{"version":3}');

        const assetHeaders = { headers: { accept: 'image/png, text/plain' } };
        const resUnref = await fetch(`${origin}/secret.txt`, assetHeaders);
        assert.equal(resUnref.status, 404);

        const resSkippedAsset = await fetch(`${origin}/skip.png`, assetHeaders);
        assert.equal(resSkippedAsset.status, 404);

        const resSkippedHtml = await fetch(
          `${origin}/from-skipped-html.png`,
          assetHeaders
        );
        assert.equal(resSkippedHtml.status, 404);

        const resTraversal = await fetch(
          `${origin}/../../package.json`,
          assetHeaders
        );
        assert.notEqual(resTraversal.status, 200);

        const resEncodedTraversal = await fetch(
          `${origin}/%2e%2e/%2e%2e/package.json`,
          assetHeaders
        );
        assert.notEqual(resEncodedTraversal.status, 200);
      }
    );
  });

  it('serves referenced files under base "/app/"', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img src="img/a.png"><img src="/app/img/b.png"></body></html>',
      'assets/img/a.png': 'asset-a',
      'assets/img/b.png': 'asset-b'
    });

    await withServer(root, '/app/', {}, async (origin) => {
      const resA = await fetch(`${origin}/app/img/a.png`);
      assert.equal(resA.status, 200);
      assert.equal(await resA.text(), 'asset-a');

      const resB = await fetch(`${origin}/app/img/b.png`);
      assert.equal(resB.status, 200);
      assert.equal(await resB.text(), 'asset-b');

      const resRoot = await fetch(`${origin}/img/a.png`, {
        headers: { accept: 'image/png' }
      });
      assert.equal(resRoot.status, 404);
    });
  });

  for (const base of ['/', '/app/']) {
    it(`does not break Vite transforms for root TS, module, CSS and plain script under base "${base}"`, async () => {
      const prefix = base === '/' ? '' : base.slice(0, -1);
      const root = project({
        'index.html':
          '<!doctype html><html><head>' +
          '<link rel="stylesheet" href="/src/style.css">' +
          '<link rel="stylesheet" href="ext.css">' +
          '</head><body>' +
          '<script type="module" src="/src/main.ts"></script>' +
          '<script src="/src/plain.js"></script>' +
          '<script src="ext.js"></script>' +
          '</body></html>',
        'src/main.ts':
          "import './dep';\nconst n: number = 1;\nconsole.log(n, import.meta.env.MODE);\n",
        'src/dep.ts': 'export {};\n',
        'src/style.css': 'body { color: red; }\n',
        'src/plain.js': 'window.plain = 1;\n',
        'assets/ext.css': 'body { margin: 0; }\n',
        'assets/ext.js': 'window.ext = 1;\n'
      });

      const fetchAll = async (origin) => {
        const urls = [
          `${origin}${prefix}/src/main.ts`,
          `${origin}${prefix}/src/style.css`,
          `${origin}${prefix}/src/plain.js`
        ];
        const results = [];
        for (const url of urls) {
          const res = await fetch(url);
          results.push({
            status: res.status,
            contentType: res.headers.get('content-type'),
            body: await res.text()
          });
        }
        return results;
      };

      let withoutPlugin;
      await withServer(
        root,
        base,
        {},
        async (origin) => {
          withoutPlugin = await fetchAll(origin);
        },
        false
      );

      let withPlugin;
      await withServer(root, base, {}, async (origin) => {
        withPlugin = await fetchAll(origin);

        const extCss = await fetch(`${origin}${prefix}/ext.css`);
        assert.equal(extCss.status, 200);
        assert.match(extCss.headers.get('content-type'), /text\/css/);
        assert.equal(await extCss.text(), 'body { margin: 0; }\n');

        const extJs = await fetch(`${origin}${prefix}/ext.js`);
        assert.equal(extJs.status, 200);
        assert.match(extJs.headers.get('content-type'), /javascript/);
        assert.equal(await extJs.text(), 'window.ext = 1;\n');
      });

      assert.deepEqual(withPlugin, withoutPlugin);
    });
  }

  it('serves assets created, moved, or deleted at runtime (including outside root)', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body>' +
        '<img src="img/late.png">' +
        '<link rel="stylesheet" href="app.css">' +
        '</body></html>',
      'assets/.keep': ''
    });

    await withServer(root, '/', {}, async (origin) => {
      const headers = { headers: { accept: 'image/png, text/css' } };

      // 1. Not created yet -> 404
      const resBefore = await fetch(`${origin}/img/late.png`, headers);
      assert.equal(resBefore.status, 404);

      // 2. Created at runtime in assetPaths -> 200
      fs.mkdirSync(path.join(root, 'assets/img'), { recursive: true });
      fs.writeFileSync(path.join(root, 'assets/img/late.png'), 'late-v1');
      fs.writeFileSync(path.join(root, 'assets/app.css'), 'body{}');
      fs.writeFileSync(path.join(root, 'assets/app.css.map'), '{"v":3}');

      const resAfter = await fetch(`${origin}/img/late.png`, headers);
      assert.equal(resAfter.status, 200);
      assert.equal(await resAfter.text(), 'late-v1');

      const resMap = await fetch(`${origin}/app.css.map`, headers);
      assert.equal(resMap.status, 200);
      assert.equal(await resMap.text(), '{"v":3}');

      // 3. Deleted at runtime -> 404
      fs.unlinkSync(path.join(root, 'assets/img/late.png'));
      const resDeleted = await fetch(`${origin}/img/late.png`, headers);
      assert.equal(resDeleted.status, 404);
    });
  });

  for (const base of ['/', '/app/']) {
    it(`prefers assetPaths over file next to HTML for plain script in dev server under base "${base}" (matching build)`, async () => {
      const prefix = base === '/' ? '' : base.slice(0, -1);
      const root = project({
        'index.html':
          '<!doctype html><html><body>' +
          '<script src="vendor.js"></script>' +
          '</body></html>',
        'vendor.js': 'from-root',
        'assets/vendor.js': 'from-assets'
      });

      await vite.build({
        root,
        base,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir: path.join(root, 'dist'),
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      assert.equal(read(root, 'dist/vendor.js'), 'from-assets');

      await withServer(root, base, {}, async (origin) => {
        const res = await fetch(`${origin}${prefix}/vendor.js`);
        assert.equal(res.status, 200);
        assert.equal(await res.text(), 'from-assets');
      });
    });
  }

  it('logs served files and warns on missing referenced files in dev server when verbose is true', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body>' +
        '<img src="img/a.png"><img src="missing.png">' +
        '</body></html>',
      'assets/img/a.png': 'asset-a'
    });

    const logs = [];
    const warnings = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = (line) => warnings.push(String(line));
    try {
      await withServer(root, '/', { verbose: true }, async (origin) => {
        const res = await fetch(`${origin}/img/a.png`);
        assert.equal(res.status, 200);
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.ok(
      warnings.some((w) => w.includes('missing.png')),
      `Expected warning for missing.png, got: ${warnings.join('; ')}`
    );
    assert.ok(
      logs.some((l) => l.includes('[OK] served file:') && l.includes('a.png')),
      `Expected [OK] served file log for a.png, got: ${logs.join('; ')}`
    );
  });

  it('stays silent in dev server when verbose is false', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body>' +
        '<img src="img/a.png"><img src="missing.png">' +
        '</body></html>',
      'assets/img/a.png': 'asset-a'
    });

    const logs = [];
    const warnings = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = (line) => warnings.push(String(line));
    try {
      await withServer(root, '/', { verbose: false }, async (origin) => {
        const res = await fetch(`${origin}/img/a.png`);
        assert.equal(res.status, 200);
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.deepEqual(logs, []);
    assert.deepEqual(warnings, []);
  });

  it('does not warn in dev server for root or public files referenced from a subdirectory HTML', async () => {
    const root = project({
      'en/index.html':
        '<!doctype html><html><body>' +
        '<script type="module" src="/src/main.ts"></script>' +
        '<img src="/logo.png">' +
        '<img src="/truly-missing.png">' +
        '</body></html>',
      'src/main.ts': 'export const x: number = 1;\n',
      'public/logo.png': 'logo'
    });

    const warnings = [];
    const { log, warn } = console;
    console.log = () => {};
    console.warn = (line) => warnings.push(String(line));
    try {
      await withServer(root, '/', { verbose: true }, async (origin) => {
        const resHtml = await fetch(`${origin}/en/index.html`);
        assert.equal(resHtml.status, 200);
        const res = await fetch(`${origin}/src/main.ts`);
        assert.equal(res.status, 200);
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.ok(
      !warnings.some((w) => w.includes('/src/main.ts')),
      `Unexpected warning for /src/main.ts: ${warnings.join('; ')}`
    );
    assert.ok(
      !warnings.some((w) => w.includes('/logo.png')),
      `Unexpected warning for /logo.png: ${warnings.join('; ')}`
    );
    assert.ok(
      warnings.some((w) => w.includes('/truly-missing.png')),
      `Expected warning for /truly-missing.png, got: ${warnings.join('; ')}`
    );
  });

  it('substitutes %BASE_URL% and %VITE_*% placeholders in dev server like in build', async () => {
    const root = project({
      '.env': 'VITE_DIR=img\n',
      'index.html':
        '<!doctype html><html><body>' +
        '<img data-src="%BASE_URL%a.png">' +
        '<img data-src="%VITE_DIR%/b.png">' +
        '</body></html>',
      'assets/a.png': 'asset-a',
      'assets/img/b.png': 'asset-b'
    });

    const warnings = [];
    const { log, warn } = console;
    console.log = () => {};
    console.warn = (line) => warnings.push(String(line));
    try {
      await withServer(root, '/app/', { verbose: true }, async (origin) => {
        const resA = await fetch(`${origin}/app/a.png`);
        assert.equal(resA.status, 200);
        assert.equal(await resA.text(), 'asset-a');

        const resB = await fetch(`${origin}/app/img/b.png`);
        assert.equal(resB.status, 200);
        assert.equal(await resB.text(), 'asset-b');
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.deepEqual(warnings, []);
  });

  it('handles HTTP Range requests (206, Accept-Ranges, 416) in dev server', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><video src="clip.mp4"></video></body></html>',
      'assets/clip.mp4': '0123456789'
    });

    await withServer(root, '/', {}, async (origin) => {
      const resFull = await fetch(`${origin}/clip.mp4`);
      assert.equal(resFull.status, 200);
      assert.equal(resFull.headers.get('accept-ranges'), 'bytes');

      const resPart = await fetch(`${origin}/clip.mp4`, {
        headers: { range: 'bytes=2-5' }
      });
      assert.equal(resPart.status, 206);
      assert.equal(resPart.headers.get('accept-ranges'), 'bytes');
      assert.equal(resPart.headers.get('content-range'), 'bytes 2-5/10');
      assert.equal(resPart.headers.get('content-length'), '4');
      assert.equal(await resPart.text(), '2345');

      const resSuffix = await fetch(`${origin}/clip.mp4`, {
        headers: { range: 'bytes=-3' }
      });
      assert.equal(resSuffix.status, 206);
      assert.equal(resSuffix.headers.get('content-range'), 'bytes 7-9/10');
      assert.equal(await resSuffix.text(), '789');

      const resBad = await fetch(`${origin}/clip.mp4`, {
        headers: { range: 'bytes=20-30' }
      });
      assert.equal(resBad.status, 416);
      assert.equal(resBad.headers.get('content-range'), 'bytes */10');
    });
  });

  it('ignores unrelated HTML files like coverage/report.html while supporting requested MPA pages', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img src="a.png"></body></html>',
      'coverage/report.html':
        '<!doctype html><html><body><img src="not-in-build.png"></body></html>',
      'extra/page.html':
        '<!doctype html><html><body><img src="b.png"></body></html>',
      'assets/a.png': 'asset-a',
      'assets/extra/b.png': 'asset-b'
    });

    const warnings = [];
    const { log, warn } = console;
    console.log = () => {};
    console.warn = (line) => warnings.push(String(line));
    try {
      await withServer(root, '/', { verbose: true }, async (origin) => {
        const resA = await fetch(`${origin}/a.png`);
        assert.equal(resA.status, 200);
        assert.equal(await resA.text(), 'asset-a');

        // Coverage report was not part of build or requested -> no warning.
        assert.deepEqual(warnings, []);

        // Browser requests MPA page -> transformIndexHtml indexes it, then asset works.
        const resPage = await fetch(`${origin}/extra/page.html`);
        assert.equal(resPage.status, 200);

        const resB = await fetch(`${origin}/extra/b.png`);
        assert.equal(resB.status, 200);
        assert.equal(await resB.text(), 'asset-b');
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.deepEqual(warnings, []);
  });

  it('does not log "no map file" for Vite-handled files and does not duplicate map logs', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><head>' +
        '<link rel="stylesheet" href="/src/s.css">' +
        '<link rel="stylesheet" href="/ext.css">' +
        '</head><body>' +
        '<script type="module" src="/src/main.js"></script>' +
        '<script data-src="/ext.js"></script>' +
        '</body></html>',
      'src/s.css': 'body {}\n',
      'src/main.js': 'console.log(1);\n',
      'assets/ext.css': 'body {}\n',
      'assets/ext.js': 'window.ext = 1;\n'
    });

    const logs = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = () => {};
    try {
      await withServer(root, '/', { verbose: true }, async (origin) => {
        const res = await fetch(`${origin}/index.html`);
        assert.equal(res.status, 200);
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    assert.ok(
      !logs.some((l) => l.includes('src/main.js.map')),
      `Unexpected map log for src/main.js: ${logs.join('\n')}`
    );
    assert.ok(
      !logs.some((l) => l.includes('src/s.css.map')),
      `Unexpected map log for src/s.css: ${logs.join('\n')}`
    );
    const extJsMapLogs = logs.filter(
      (l) => l.includes('no map file') && l.includes('ext.js.map')
    );
    assert.equal(
      extJsMapLogs.length,
      1,
      `Expected exactly 1 map log for ext.js.map, got: ${extJsMapLogs.length}`
    );
    const extCssMapLogs = logs.filter(
      (l) => l.includes('no map file') && l.includes('ext.css.map')
    );
    assert.equal(
      extCssMapLogs.length,
      1,
      `Expected exactly 1 map log for ext.css.map, got: ${extCssMapLogs.length}`
    );
  });

  it('logs "no map file" only once in dev server when multiple pages reference the same file', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body></body></html>',
      'en/index.html':
        '<!doctype html><html><head><link rel="stylesheet" href="../theme.css"></head><body></body></html>',
      'assets/theme.css': 'body {}\n'
    });

    const logs = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = () => {};
    try {
      const server = await vite.createServer({
        root,
        logLevel: 'silent',
        build: {
          rollupOptions: {
            input: {
              main: path.join(root, 'index.html'),
              en: path.join(root, 'en/index.html')
            }
          }
        },
        server: { host: '127.0.0.1', port: 0, strictPort: false },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: true
          })
        ]
      });
      try {
        await server.listen();
        const address = server.httpServer.address();
        await fetch(`http://127.0.0.1:${address.port}/index.html`);
      } finally {
        await server.close();
      }
    } finally {
      console.log = log;
      console.warn = warn;
    }

    const themeMapLogs = logs.filter(
      (l) => l.includes('no map file') && l.includes('theme.css.map')
    );
    assert.equal(
      themeMapLogs.length,
      1,
      `Expected exactly 1 map log for theme.css.map, got: ${themeMapLogs.length}`
    );
  });

  it('serves .vtt, .webmanifest, .m4a, .ogv, .mov, .csv, .zip, .docx, .apng with proper MIME types', async () => {
    const expectedTypes = {
      'a.vtt': /text\/vtt/,
      'a.webmanifest': /application\/manifest\+json/,
      'a.m4a': /audio\/mp4/,
      'a.ogv': /video\/ogg/,
      'a.mov': /video\/quicktime/,
      'a.csv': /text\/csv/,
      'a.zip': /application\/zip/,
      'a.docx':
        /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/,
      'a.apng': /image\/apng/
    };
    const tags = Object.keys(expectedTypes)
      .map((name) => `<a href="${name}"></a>`)
      .join('');
    const root = project({
      'index.html': `<!doctype html><html><body>${tags}</body></html>`,
      ...Object.fromEntries(
        Object.keys(expectedTypes).map((name) => [`assets/${name}`, name])
      )
    });

    await withServer(root, '/', {}, async (origin) => {
      for (const [name, pattern] of Object.entries(expectedTypes)) {
        const res = await fetch(`${origin}/${name}`);
        assert.equal(res.status, 200, name);
        assert.match(
          res.headers.get('content-type') || '',
          pattern,
          `Unexpected Content-Type for ${name}: ${res.headers.get('content-type')}`
        );
      }
    });
  });

  for (const verbose of [true, false]) {
    it(
      `returns an error response and warns without crashing when a referenced file is unreadable (chmod 000, verbose: ${verbose})`,
      {
        skip:
          process.platform === 'win32'
            ? 'chmod 0o000 does not deny read access on Windows'
            : false
      },
      async () => {
        const root = project({
          'index.html':
            '<!doctype html><html><body><img src="secret.png"></body></html>',
          'assets/secret.png': 'hidden'
        });
        const secretPath = path.join(root, 'assets/secret.png');
        fs.chmodSync(secretPath, 0o000);

        const warnings = [];
        const { log, warn } = console;
        console.log = () => {};
        console.warn = (line) => warnings.push(String(line));
        try {
          await withServer(root, '/', { verbose }, async (origin) => {
            const res = await fetch(`${origin}/secret.png`, {
              headers: { accept: 'image/png' }
            });
            assert.ok(
              res.status >= 400,
              `Expected error status, got ${res.status}`
            );
          });
        } finally {
          fs.chmodSync(secretPath, 0o644);
          console.log = log;
          console.warn = warn;
        }

        assert.ok(
          warnings.some((w) => w.includes('secret.png')),
          `Expected warning for unreadable secret.png, got: ${warnings.join('; ')}`
        );
      }
    );
  }

  it('serves a newly added reference after another HTML page is saved in dev server', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img src="a.png"></body></html>',
      'en/index.html': '<!doctype html><html><body><p>en</p></body></html>',
      'assets/a.png': 'asset-a'
    });

    await withServer(root, '/', {}, async (origin) => {
      const resA = await fetch(`${origin}/a.png`);
      assert.equal(resA.status, 200);

      fs.writeFileSync(
        path.join(root, 'en/index.html'),
        '<!doctype html><html><body><img src="new-pic.png"></body></html>'
      );
      fs.mkdirSync(path.join(root, 'assets/en'), { recursive: true });
      fs.writeFileSync(path.join(root, 'assets/en/new-pic.png'), 'new-pic');

      // Wait briefly for Vite watcher to invalidate HTML cache, then load page & asset.
      await new Promise((r) => setTimeout(r, 200));
      const resPage = await fetch(`${origin}/en/index.html`);
      assert.equal(resPage.status, 200);

      const resPic = await fetch(`${origin}/en/new-pic.png`);
      assert.equal(resPic.status, 200);
      assert.equal(await resPic.text(), 'new-pic');
    });
  });

  it('warns "not found" only once in dev server when multiple pages reference the same missing file', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img src="missing.png"></body></html>',
      'en/index.html':
        '<!doctype html><html><body><img src="../missing.png"></body></html>'
    });

    const warnings = [];
    const { log, warn } = console;
    console.log = () => {};
    console.warn = (line) => warnings.push(String(line));
    try {
      const server = await vite.createServer({
        root,
        logLevel: 'silent',
        build: {
          rollupOptions: {
            input: {
              main: path.join(root, 'index.html'),
              en: path.join(root, 'en/index.html')
            }
          }
        },
        server: { host: '127.0.0.1', port: 0, strictPort: false },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: true
          })
        ]
      });
      try {
        await server.listen();
        const address = server.httpServer.address();
        await fetch(`http://127.0.0.1:${address.port}/index.html`);
      } finally {
        await server.close();
      }
    } finally {
      console.log = log;
      console.warn = warn;
    }

    const missingWarnings = warnings.filter((w) => w.includes('missing.png'));
    assert.equal(
      missingWarnings.length,
      1,
      `Expected 1 not found warning for missing.png, got ${missingWarnings.length}`
    );
  });

  it('does not bypass Vite host check with a foreign Host header', async () => {
    const http = require('node:http');
    const root = project({
      'index.html':
        '<!doctype html><html><body><img data-src="secret.txt"></body></html>',
      'assets/secret.txt': 'CONTENT'
    });

    await withServer(root, '/', {}, async (origin) => {
      const { port } = new URL(origin);
      const status = await new Promise((resolve, reject) => {
        http
          .get(
            {
              host: '127.0.0.1',
              port: Number(port),
              path: '/secret.txt',
              headers: { Host: 'evil.example' }
            },
            (res) => {
              res.resume();
              res.on('end', () => resolve(res.statusCode));
            }
          )
          .on('error', reject);
      });
      assert.equal(status, 403);
    });
  });

  it('preserves priority of middleware registered by plugins listed before ihVARP', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img data-src="a.txt"></body></html>',
      'assets/a.txt': 'CONTENT'
    });
    const guard = {
      name: 'guard',
      configureServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url === '/a.txt') {
            res.statusCode = 401;
            res.end('denied');
            return;
          }
          next();
        });
      }
    };
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        guard,
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      const { port } = server.httpServer.address();
      const res = await fetch(`http://127.0.0.1:${port}/a.txt`);
      assert.equal(res.status, 401);
      assert.equal(await res.text(), 'denied');
    } finally {
      await server.close();
    }
  });

  it('recovers if ensureDevIndex rejects during dev server scan without crashing', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><img data-src="img/a.txt"></body></html>',
      'assets/img/a.txt': 'ok'
    });
    let failOnce = true;
    const bombPlugin = {
      name: 'bomb-input',
      configResolved(config) {
        const origInput = config.build.rollupOptions?.input;
        Object.defineProperty(config.build.rollupOptions, 'input', {
          configurable: true,
          get() {
            if (failOnce) {
              failOnce = false;
              throw new Error('simulated scan failure');
            }
            return origInput;
          }
        });
      }
    };
    const warnings = [];
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        bombPlugin,
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(unhandled, []);
      assert.ok(warnings.some((w) => w.includes('simulated scan failure')));

      const { port } = server.httpServer.address();
      const res = await fetch(`http://127.0.0.1:${port}/img/a.txt`, {
        headers: { connection: 'close' }
      });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'ok');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      console.warn = warn;
      server.httpServer?.closeAllConnections?.();
      await server.close();
    }
  });

  it('indexes references injected by transformIndexHtml and pages named ..a.html in dev server', async () => {
    const root = project({
      'index.html': '<!doctype html><html><body></body></html>',
      '..a.html':
        '<!doctype html><html><body><img data-src="dotdot.txt"></body></html>',
      'assets/injected.txt': 'injected',
      'assets/dotdot.txt': 'dotdot'
    });
    const injector = {
      name: 'inject-img',
      transformIndexHtml(html) {
        return html.replace('</body>', '<img data-src="injected.txt"></body>');
      }
    };
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        injector,
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      const { port } = server.httpServer.address();
      const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(htmlRes.status, 200);
      const injRes = await fetch(`http://127.0.0.1:${port}/injected.txt`);
      assert.equal(injRes.status, 200);
      assert.equal(await injRes.text(), 'injected');

      const dotHtmlRes = await fetch(`http://127.0.0.1:${port}/..a.html`);
      assert.equal(dotHtmlRes.status, 200);
      const dotRes = await fetch(`http://127.0.0.1:${port}/dotdot.txt`);
      assert.equal(dotRes.status, 200);
      assert.equal(await dotRes.text(), 'dotdot');
    } finally {
      server.httpServer?.closeAllConnections?.();
      await server.close();
    }
  });

  it('serves extended MIME_TYPES with proper Content-Type headers in dev server', async () => {
    const types = [
      ['a.md', 'text/markdown'],
      ['a.bmp', 'image/bmp'],
      ['a.tif', 'image/tiff'],
      ['a.tiff', 'image/tiff'],
      ['a.flac', 'audio/flac'],
      ['a.aac', 'audio/aac'],
      ['a.opus', 'audio/opus'],
      ['a.oga', 'audio/ogg'],
      ['a.m4v', 'video/x-m4v'],
      ['a.mkv', 'video/x-matroska'],
      ['a.jsonld', 'application/ld+json'],
      ['a.xhtml', 'application/xhtml+xml'],
      ['a.rtf', 'application/rtf'],
      ['a.doc', 'application/msword'],
      ['a.xls', 'application/vnd.ms-excel'],
      [
        'a.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ],
      [
        'a.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      ],
      ['a.epub', 'application/epub+zip'],
      ['a.gz', 'application/gzip'],
      ['a.tar', 'application/x-tar'],
      ['a.7z', 'application/x-7z-compressed'],
      ['a.ics', 'text/calendar'],
      ['a.svgz', 'image/svg+xml']
    ];
    const files = {
      'index.html': types.map(([f]) => `<a href="${f}">${f}</a>`).join('')
    };
    for (const [f] of types) {
      files[`assets/${f}`] = f;
    }
    const root = project(files);
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      const { port } = server.httpServer.address();
      for (const [f, expectedType] of types) {
        const res = await fetch(`http://127.0.0.1:${port}/${f}`);
        assert.equal(res.status, 200, f);
        assert.ok(
          (res.headers.get('content-type') || '').includes(expectedType),
          `${f}: got ${res.headers.get('content-type')}`
        );
      }
    } finally {
      server.httpServer?.closeAllConnections?.();
      await server.close();
    }
  });

  it('replaces dev index entries per HTML page and deduplicates resolveFrom searchPaths', async () => {
    const root = project({
      'index.html': '<!doctype html><html><body></body></html>',
      'assets/a.txt': 'ok',
      'assets/only-1.txt': 'stale'
    });
    let loadCount = 0;
    const dynamicHtml = {
      name: 'dynamic-html',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          loadCount += 1;
          return html.replace(
            '</body>',
            `<img data-src="a.txt?v=${loadCount}"><img data-src="only-${loadCount}.txt"></body>`
          );
        }
      }
    };
    const origStat = fs.promises.stat.bind(fs.promises);
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        dynamicHtml,
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      const { port } = server.httpServer.address();

      const measureAssetStats = async () => {
        let statCalls = 0;
        fs.promises.stat = async (target, ...args) => {
          if (String(target).endsWith('a.txt')) {
            statCalls += 1;
          }
          return origStat(target, ...args);
        };
        try {
          const res = await fetch(`http://127.0.0.1:${port}/a.txt`);
          assert.equal(res.status, 200);
          assert.equal(await res.text(), 'ok');
        } finally {
          fs.promises.stat = origStat;
        }
        return statCalls;
      };

      await fetch(`http://127.0.0.1:${port}/`);
      const afterOneLoad = await measureAssetStats();

      for (let i = 0; i < 49; i++) {
        await fetch(`http://127.0.0.1:${port}/`);
      }
      const afterFiftyLoads = await measureAssetStats();
      assert.equal(afterFiftyLoads, afterOneLoad);

      const removedRes = await fetch(`http://127.0.0.1:${port}/only-1.txt`);
      assert.notEqual(await removedRes.text(), 'stale');
    } finally {
      fs.promises.stat = origStat;
      server.httpServer?.closeAllConnections?.();
      await server.close();
    }
  });

  it('never serves .env, .env.*, *.pem, or *.crt files in dev server and warns even when verbose is false', async () => {
    const root = project({
      'index.html':
        '<!doctype html><html><body><!-- <a href=".env.local"></a><a href="key.PEM"></a><a href="ca.crt"></a> --></body></html>',
      'assets/.env.local': 'SECRET=1',
      'assets/key.PEM': 'PEMDATA',
      'assets/ca.crt': 'CRTDATA'
    });
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.join(' '));
    const server = await vite.createServer({
      root,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    try {
      await server.listen();
      const { port } = server.httpServer.address();
      for (const [name, secret] of [
        ['.env.local', 'SECRET=1'],
        ['key.PEM', 'PEMDATA'],
        ['ca.crt', 'CRTDATA']
      ]) {
        const res = await fetch(`http://127.0.0.1:${port}/${name}`);
        assert.notEqual(await res.text(), secret);
      }
      assert.equal(
        warnings.some((w) => w.includes('.env.local')),
        true
      );
      assert.equal(
        warnings.some((w) => w.includes('key.PEM')),
        true
      );
      assert.equal(
        warnings.some((w) => w.includes('ca.crt')),
        true
      );
    } finally {
      console.warn = warn;
      server.httpServer?.closeAllConnections?.();
      await server.close();
    }
  });
});
