const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { vite } = require('../test-helpers/vite.js');
const ihVARP = require('../lib/ih-varp.js');
const internal = require('../lib/internal.js');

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

function listFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath ?? entry.path, entry.name))
        .split(path.sep)
        .join('/')
    )
    .sort();
}

// Emits virtual HTML pages in generateBundle, or builds real HTML entry points.
async function build({
  pages,
  files = {},
  options = {},
  base,
  publicDir = false,
  plugins = [],
  emptyOutDir = true
}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
  );
  tempDirs.push(root);
  write(root, { 'main.js': '', ...files });

  const outDir = path.join(root, 'out', 'site');
  const pageNames = Object.keys(pages);
  const input = {};
  for (const name of pageNames) {
    const htmlPath = path.join(root, name);
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, pages[name]);
    input[name] = htmlPath;
  }

  await vite.build({
    root,
    base,
    publicDir,
    logLevel: 'silent',
    build: {
      outDir,
      emptyOutDir,
      rollupOptions: {
        input: pageNames.length > 0 ? input : path.join(root, 'main.js')
      }
    },
    plugins: [
      ...plugins,
      ihVARP({
        assetPaths: [path.join(root, 'assets')],
        verbose: false,
        ...options
      })
    ]
  });

  return {
    root,
    outDir,
    copied: listFiles(outDir).filter(
      (name) => !name.startsWith('assets/') && !(name in pages)
    )
  };
}

function assets(...names) {
  return Object.fromEntries(names.map((name) => [`assets/${name}`, name]));
}

describe('output', () => {
  it('copies referenced files and their .map files', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<link rel="stylesheet" href="a.css">' },
      files: assets('a.css', 'a.css.map')
    });
    assert.deepEqual(copied, ['a.css', 'a.css.map']);
  });

  it('logs "no map file" only once when multiple pages reference the same file', async () => {
    const logs = [];
    const { log, warn } = console;
    console.log = (line) => logs.push(String(line));
    console.warn = () => {};
    try {
      await build({
        pages: {
          'index.html': '<link rel="stylesheet" href="theme.css">',
          'en/index.html': '<link rel="stylesheet" href="../theme.css">'
        },
        files: assets('theme.css'),
        options: { verbose: true }
      });
    } finally {
      console.log = log;
      console.warn = warn;
    }

    const mapLogs = logs.filter(
      (l) => l.includes('no map file') && l.includes('theme.css.map')
    );
    assert.equal(
      mapLogs.length,
      1,
      `Expected 1 no map file log for theme.css.map, got ${mapLogs.length}`
    );
  });

  it('warns "not found" only once when multiple pages reference the same missing file', async () => {
    const warnings = [];
    const { log, warn } = console;
    console.log = () => {};
    console.warn = (line) => warnings.push(String(line));
    try {
      await build({
        pages: {
          'index.html': '<img src="missing.png">',
          'en/index.html': '<img src="../missing.png">'
        },
        files: assets('keep'),
        options: { verbose: true }
      });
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

  it('handles referenced files whose names differ only in case without FILE_NAME_CONFLICT', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img src="logo.png"><img src="LOGO.png">',
      'assets/logo.png': 'logo-content'
    });
    const outDir = path.join(root, 'out', 'site');
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    try {
      await vite.build({
        root,
        publicDir: false,
        logLevel: 'warn',
        build: {
          outDir,
          rollupOptions: {
            onwarn(warning, defaultHandler) {
              warnings.push(
                `${warning.code || ''}: ${warning.message || String(warning)}`
              );
              defaultHandler(warning);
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
    } finally {
      console.warn = warn;
    }

    const conflictWarnings = warnings.filter((w) =>
      w.includes('FILE_NAME_CONFLICT')
    );
    assert.deepEqual(conflictWarnings, []);
  });

  it('keeps the copied files with emptyOutDir', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<link rel="stylesheet" href="a.css">' },
      files: assets('a.css', 'a.css.map'),
      emptyOutDir: true
    });
    assert.deepEqual(copied, ['a.css', 'a.css.map']);
  });

  it('copies above the output directory if the reference points there', async () => {
    const { root } = await build({
      pages: { 'index.html': '<img src="../up.png">' },
      files: { 'up.png': 'x', 'assets/keep': '' },
      emptyOutDir: true
    });
    assert.deepEqual(listFiles(path.join(root, 'out')), [
      'site/index.html',
      'up.png'
    ]);
  });

  it('resolves "../" from a page in a subdirectory', async () => {
    const { copied } = await build({
      pages: { 'en/index.html': '<img src="../img/a.png">' },
      files: assets('img/a.png')
    });
    assert.deepEqual(copied, ['img/a.png']);
  });

  const subPages = {
    'a relative reference': ['<img src="img/a.png">', 'en/img/a.png'],
    'a root relative reference': ['<img src="/img/a.png">', 'img/a.png'],
    '<base href="/">': ['<base href="/"><img src="img/a.png">', 'img/a.png'],
    'a relative <base href>': [
      '<base href="sub/"><img src="img/a.png">',
      'en/sub/img/a.png'
    ]
  };

  for (const [title, [html, expected]] of Object.entries(subPages)) {
    it(`copies where the browser looks: ${title} in a subdirectory`, async () => {
      const { copied } = await build({
        pages: { 'en/index.html': html },
        files: assets('img/a.png')
      });
      assert.deepEqual(copied, [expected]);
    });
  }

  const published = {
    // [base, HTML, expected files]
    'default base ("/"), <base href="/my-app/">': [
      undefined,
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png', 'my-app/img/a.png']
    ],
    'base matching the <base href>': [
      '/my-app/',
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png']
    ],
    'base "/" and a deeper <base href>': [
      '/',
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png', 'my-app/img/a.png']
    ],
    'a reference starting with base': [
      '/my-app/',
      '<img src="/my-app/img/a.png?v=1">',
      ['img/a.png']
    ],
    'a full URL starting with base': [
      'https://cdn.example.com/x/',
      '<img src="https://cdn.example.com/x/img/a.png">',
      ['img/a.png']
    ],
    'a reference outside base': [
      '/static/',
      '<img src="/img/a.png">',
      ['img/a.png']
    ],
    'a relative base "./"': ['./', '<img src="img/a.png">', ['img/a.png']],
    '<base href=".">': [
      undefined,
      '<base href="."><img src="img/a.png">',
      ['img/a.png']
    ]
  };

  for (const [title, [base, html, expected]] of Object.entries(published)) {
    it(`handles ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('img/a.png'),
        base
      });
      assert.deepEqual(copied, expected);
    });
  }

  it('resolves a <base href> without trailing slash like the browser', async () => {
    for (const [baseHref, expected] of [
      ['.', 'a/b/img/a.png'],
      ['..', 'a/img/a.png'],
      ['?v', 'a/b/img/a.png'],
      ['page.html', 'a/b/img/a.png']
    ]) {
      const { copied } = await build({
        pages: {
          'a/b/index.html': `<base href="${baseHref}"><img src="img/a.png">`
        },
        files: assets('img/a.png')
      });
      assert.deepEqual(copied, [expected], `<base href="${baseHref}">`);
    }
  });

  it('prefers the source that matches the directory of the page', async () => {
    const { outDir } = await build({
      pages: { 'en/index.html': '<img src="img/a.png">' },
      files: assets('img/a.png', 'en/img/a.png')
    });
    assert.equal(
      fs.readFileSync(path.join(outDir, 'en/img/a.png'), 'utf8'),
      'en/img/a.png'
    );
  });

  it('copies files whose names contain "#" or "?"', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="n%231.png"><img src="sub/q%3F1.png?v=2">'
      },
      files: assets('n#1.png', 'sub/q?1.png'),
      emptyOutDir: true
    });
    assert.deepEqual(copied, ['n#1.png', 'sub/q?1.png']);
  });

  it('decodes named character references', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<img src="caf&eacute;.png"><img src="&Odblac;r.png">' +
          '<!-- <img src="t&uuml;z.png"> -->'
      },
      files: assets('café.png', 'Őr.png', 'tüz.png')
    });
    assert.deepEqual(copied, ['café.png', 'tüz.png', 'Őr.png'].sort());
  });

  it('honours exceptHTML and exceptAssets', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="a.png?v=1"><img src="b.png">',
        'skip.html': '<img src="c.png">'
      },
      files: assets('a.png', 'b.png', 'c.png'),
      options: { exceptHTML: 'skip.html', exceptAssets: 'a.png' }
    });
    assert.deepEqual(copied, ['b.png']);
  });

  it('gives public/ priority over assetPaths in build', async () => {
    const { outDir } = await build({
      pages: { 'index.html': '<img src="logo.png"><img src="other.png">' },
      files: {
        'public/logo.png': 'from-public',
        'assets/logo.png': 'from-assets',
        'assets/other.png': 'from-assets'
      },
      publicDir: 'public'
    });
    assert.equal(
      fs.readFileSync(path.join(outDir, 'logo.png'), 'utf8'),
      'from-public'
    );
    assert.equal(
      fs.readFileSync(path.join(outDir, 'other.png'), 'utf8'),
      'from-assets'
    );
  });

  it('copies from assetPaths when build.copyPublicDir is false even if file exists in public/', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<img src="logo.png">',
      'public/logo.png': 'from-public',
      'assets/logo.png': 'from-assets'
    });
    const outDir = path.join(root, 'out', 'site');
    await vite.build({
      root,
      publicDir: 'public',
      logLevel: 'silent',
      build: {
        outDir,
        copyPublicDir: false,
        rollupOptions: { input: path.join(root, 'index.html') }
      },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    assert.equal(
      fs.readFileSync(path.join(outDir, 'logo.png'), 'utf8'),
      'from-assets'
    );
  });

  for (const verbose of [true, false]) {
    it(`fails the build on unreadable referenced file when verbose is ${verbose}`, async () => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
      );
      tempDirs.push(root);
      write(root, {
        'index.html': '<img src="secret.png">',
        'assets/secret.png': 'hidden'
      });
      const secretPath = path.join(root, 'assets/secret.png');
      fs.chmodSync(secretPath, 0o000);
      const { log } = console;
      console.log = () => {};
      try {
        await assert.rejects(
          vite.build({
            root,
            publicDir: false,
            logLevel: 'silent',
            build: {
              outDir: path.join(root, 'out', 'site'),
              rollupOptions: { input: path.join(root, 'index.html') }
            },
            plugins: [
              ihVARP({
                assetPaths: [path.join(root, 'assets')],
                verbose
              })
            ]
          })
        );
      } finally {
        console.log = log;
        fs.chmodSync(secretPath, 0o644);
      }
    });
  }

  it('skips assets whose name starts with ".." like ..a.txt with a warning even when verbose is false', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<a href="..a.txt">bad</a><a href="ok.txt">good</a>',
      'assets/..a.txt': 'bad',
      'assets/ok.txt': 'good'
    });
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir: path.join(root, 'out'),
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({
            assetPaths: [path.join(root, 'assets')],
            verbose: false
          })
        ]
      });
      assert.equal(fs.existsSync(path.join(root, 'out', 'ok.txt')), true);
      assert.equal(fs.existsSync(path.join(root, 'out', '..a.txt')), false);
      assert.equal(
        warnings.some((w) => w.includes('[WARNING]') && w.includes('..a.txt')),
        true
      );
    } finally {
      console.warn = warn;
    }
  });

  it('overwrites a large direct file when size matches and dest mtime is newer but content differs', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    const limit = internal.LARGE_FILE;
    internal.LARGE_FILE = 1024;
    const size = internal.LARGE_FILE + 1024;
    const srcFile = path.join(root, 'assets/big.bin');
    const outDir = path.join(root, 'out');
    const destFile = path.join(outDir, 'big.bin');
    write(root, {
      'index.html': '<a href="big.bin">big</a>'
    });
    fs.mkdirSync(path.dirname(srcFile), { recursive: true });
    fs.writeFileSync(srcFile, Buffer.alloc(size, 0x41));
    try {
      await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir,
          emptyOutDir: false,
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({ assetPaths: [path.join(root, 'assets')], verbose: false })
        ]
      });
      assert.equal(fs.readFileSync(destFile)[0], 0x41);

      // Replace source with different content of exact same size, and make dest mtime newer.
      fs.writeFileSync(srcFile, Buffer.alloc(size, 0x42));
      const future = new Date(Date.now() + 60_000);
      fs.utimesSync(destFile, future, future);

      await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir,
          emptyOutDir: false,
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({ assetPaths: [path.join(root, 'assets')], verbose: false })
        ]
      });
      assert.equal(fs.readFileSync(destFile)[0], 0x42);
    } finally {
      internal.LARGE_FILE = limit;
    }
  });

  it('treats ..a.txt inside publicDir as inside the directory (not outside)', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html': '<a href="..a.txt">link</a>',
      'public/..a.txt': 'from-public',
      'assets/..a.txt': 'from-assets'
    });
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      await vite.build({
        root,
        logLevel: 'silent',
        build: {
          outDir: path.join(root, 'out'),
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({ assetPaths: [path.join(root, 'assets')], verbose: false })
        ]
      });
      assert.equal(
        fs.readFileSync(path.join(root, 'out', '..a.txt'), 'utf8'),
        'from-public'
      );
      assert.deepEqual(warnings, []);
    } finally {
      console.warn = warn;
    }
  });

  it('never copies .env, .env.*, *.pem, or *.crt files (including in comments) and warns even when verbose is false', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
    );
    tempDirs.push(root);
    write(root, {
      'index.html':
        '<!-- <img src=".env.local"><a href=".ENV"></a><a href="cert.PEM"></a><a href="ca.crt"></a> --><a href="ok.txt">ok</a>',
      'assets/.env': 'SECRET=1',
      'assets/.env.local': 'SECRET=2',
      'assets/cert.PEM': 'KEY',
      'assets/ca.crt': 'CERT',
      'assets/ok.txt': 'ok'
    });
    const warnings = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      await vite.build({
        root,
        publicDir: false,
        logLevel: 'silent',
        build: {
          outDir: path.join(root, 'out'),
          rollupOptions: { input: path.join(root, 'index.html') }
        },
        plugins: [
          ihVARP({ assetPaths: [path.join(root, 'assets')], verbose: false })
        ]
      });
      assert.equal(fs.existsSync(path.join(root, 'out', 'ok.txt')), true);
      assert.equal(fs.existsSync(path.join(root, 'out', '.env')), false);
      assert.equal(fs.existsSync(path.join(root, 'out', '.env.local')), false);
      assert.equal(fs.existsSync(path.join(root, 'out', 'cert.PEM')), false);
      assert.equal(fs.existsSync(path.join(root, 'out', 'ca.crt')), false);
      assert.equal(
        warnings.some((w) => w.includes('.env.local')),
        true
      );
      assert.equal(
        warnings.some((w) => w.includes('cert.PEM')),
        true
      );
    } finally {
      console.warn = warn;
    }
  });
});

function project(files) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
  );
  tempDirs.push(root);
  for (const [name, content] of Object.entries({
    'src/main.js': '',
    ...files
  })) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

async function regBuild(root, html, settings = {}) {
  const { options = {}, base, rollupOptions = {}, plugins = [] } = settings;
  fs.writeFileSync(path.join(root, 'index.html'), html);
  const warnings = [];
  const { log, warn } = console;
  console.log = () => {};
  console.warn = (line) => warnings.push(String(line));
  try {
    await vite.build({
      root,
      base,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: path.join(root, 'dist'),
        emptyOutDir: true,
        rollupOptions: {
          input: path.join(root, 'index.html'),
          ...rollupOptions
        }
      },
      plugins: [
        ...plugins,
        ihVARP({ assetPaths: [path.join(root, 'assets')], ...options })
      ]
    });
    return { warnings };
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const list = (root) =>
  fs.readdirSync(path.join(root, 'dist'), { recursive: true }).sort();

describe('files generated by Vite', () => {
  it('does not warn about Vite generated assets', async () => {
    const root = project({
      'src/main.js': 'console.log(1);'
    });
    const { warnings } = await regBuild(
      root,
      '<script type="module" src="/src/main.js"></script>'
    );
    assert.deepEqual(warnings, []);
  });

  it('copies files whose names differ only in case', async () => {
    const root = project({ 'assets/x/Main.js': 'other' });
    await regBuild(root, '<script src="x/Main.js"></script>', {
      rollupOptions: {
        output: {
          entryFileNames: 'x/main.js'
        }
      }
    });
    assert.ok(list(root).some((name) => name.startsWith('x')));
  });
});

describe('base option', () => {
  it('may be protocol relative', async () => {
    const root = project({ 'assets/img/a.png': 'a' });
    await regBuild(root, '<img src="https://cdn.example.com/x/img/a.png">', {
      base: '//cdn.example.com/x/'
    });
    assert.equal(read(root, 'dist/img/a.png'), 'a');
  });
});

describe('warnings and verbose option', () => {
  it('warns on missing referenced file when verbose is true', async () => {
    const root = project({ 'assets/.keep': '' });
    const { warnings } = await regBuild(root, '<img src="missing.png">');
    assert.ok(
      warnings.some((w) => w.includes('missing.png')),
      `Expected warning for missing.png, got: ${warnings.join('; ')}`
    );
  });

  it('stays silent on missing referenced file when verbose is false', async () => {
    const root = project({ 'assets/.keep': '' });
    const { warnings } = await regBuild(root, '<img src="missing.png">', {
      options: { verbose: false }
    });
    assert.deepEqual(warnings, []);
  });
});

function usrProject(files) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-'))
  );
  tempDirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

const usrRead = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const exists = (root, name) => fs.existsSync(path.join(root, name));

// The path which the browser requests for a reference of a page.
const requested = (page, reference) =>
  decodeURIComponent(
    new URL(reference, `http://site.test/${page}`).pathname
  ).slice(1);

const REFERENCES = [
  'img/a.png',
  'img/b.png?v=2',
  '/img/c.png',
  'img/d%20e.png',
  './img/f.png'
];
const SOURCES = [
  'img/a.png',
  'img/b.png',
  'img/c.png',
  'img/d e.png',
  'img/f.png'
];

describe('with Vite production build', () => {
  it('puts every file where the browser asks for it, on every page', async () => {
    const html = REFERENCES.map((ref) => `<img src="${ref}">`).join('');
    const root = usrProject({
      'index.html': `<!doctype html><html><body>${html}</body></html>`,
      'en/index.html': `<!doctype html><html><body>${html}</body></html>`,
      'a/b/page.html': `<!doctype html><html><body>${html}</body></html>`,
      ...Object.fromEntries(SOURCES.map((s) => [`assets/${s}`, s]))
    });
    const pages = ['index.html', 'en/index.html', 'a/b/page.html'];

    await vite.build({
      root,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: path.join(root, 'dist'),
        rollupOptions: {
          input: Object.fromEntries(pages.map((p) => [p, path.join(root, p)]))
        }
      },
      plugins: [
        ihVARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });

    for (const page of pages) {
      for (let i = 0; i < REFERENCES.length; i++) {
        const dest = requested(page, REFERENCES[i]);
        assert.equal(usrRead(root, path.join('dist', dest)), SOURCES[i]);
      }
    }
  });

  it('works with base "/app/" and <base href>', async () => {
    const root = usrProject({
      'index.html':
        '<!doctype html><html><head><base href="/app/sub/"></head>' +
        '<body><img src="img/a.png"><img src="/app/img/b.png"></body></html>',
      'assets/img/a.png': 'a',
      'assets/img/b.png': 'b'
    });

    await vite.build({
      root,
      base: '/app/',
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

    assert.equal(usrRead(root, 'dist/sub/img/a.png'), 'a');
    assert.equal(usrRead(root, 'dist/img/b.png'), 'b');
  });
});

describe('ESM and CJS usage', () => {
  it('can be imported with ESM import and CJS require', async () => {
    const cjsPlugin = require('../lib/ih-varp.js');
    assert.equal(typeof cjsPlugin, 'function');
    assert.equal(cjsPlugin().name, 'ih-varp');
    assert.equal(typeof cjsPlugin.ihVARP, 'function');
    assert.equal(cjsPlugin.ihVARP, cjsPlugin);
    assert.equal(cjsPlugin.ihVARP().name, 'ih-varp');
    assert.equal(cjsPlugin.LARGE_FILE, undefined);
    assert.equal(cjsPlugin._findReferences, undefined);
    assert.equal(cjsPlugin._parseOption, undefined);

    const esmUrl = pathToFileURL(
      path.resolve(__dirname, '../lib/ih-varp.mjs')
    ).href;
    const esm = await import(esmUrl);
    assert.equal(typeof esm.default, 'function');
    assert.equal(typeof esm.ihVARP, 'function');
    assert.equal(esm.default().name, 'ih-varp');
  });
});

describe('packed npm tarball', () => {
  it('contains only the required files and installs nothing else in an empty project', () => {
    const pkgRoot = path.resolve(__dirname, '..');
    const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihvarp-pack-'));
    tempDirs.push(packDir);

    const tgzName = execFileSync(
      'npm',
      ['pack', '--pack-destination', packDir, '--silent'],
      { cwd: pkgRoot, encoding: 'utf8' }
    ).trim();
    const tgzPath = path.join(packDir, tgzName);

    const tarList = execFileSync('tar', ['-tf', tgzPath], {
      encoding: 'utf8'
    })
      .trim()
      .split('\n')
      .sort();

    assert.deepEqual(tarList, [
      'package/LICENSE',
      'package/README.md',
      'package/lib/entities.json',
      'package/lib/html-tags.js',
      'package/lib/ih-varp.d.mts',
      'package/lib/ih-varp.d.ts',
      'package/lib/ih-varp.js',
      'package/lib/ih-varp.mjs',
      'package/lib/internal.js',
      'package/lib/watch.js',
      'package/package.json'
    ]);

    const appDir = usrProject({
      'package.json': JSON.stringify({ name: 'empty-app', private: true })
    });
    execFileSync('npm', ['install', '--offline', tgzPath], {
      cwd: appDir,
      stdio: 'pipe'
    });

    const installed = fs
      .readdirSync(path.join(appDir, 'node_modules', '@inebhedj'))
      .sort();
    assert.deepEqual(installed, ['ih-varp']);
    assert.deepEqual(
      fs
        .readdirSync(path.join(appDir, 'node_modules'))
        .filter((d) => !d.startsWith('.')),
      ['@inebhedj']
    );
    assert.ok(exists(appDir, 'node_modules/@inebhedj/ih-varp/lib/ih-varp.js'));
    assert.equal(
      require(path.join(appDir, 'node_modules/@inebhedj/ih-varp/package.json'))
        .name,
      '@inebhedj/ih-varp'
    );
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          ['-e', "require('@inebhedj/ih-varp/lib/internal.js')"],
          { cwd: appDir, stdio: 'pipe' }
        ),
      /ERR_PACKAGE_PATH_NOT_EXPORTED/
    );
    assert.equal(
      execFileSync(
        process.execPath,
        ['-p', "require('@inebhedj/ih-varp/package.json').name"],
        { cwd: appDir, encoding: 'utf8' }
      ).trim(),
      '@inebhedj/ih-varp'
    );
  });
});
