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

describe('reference detection', () => {
  const cases = {
    'double quoted attributes': '<img src="a.png">',
    'single quoted attributes': "<img src='a.png'>",
    'unquoted attributes (minified HTML)': '<img src=a.png>',
    'poster attribute': '<video poster="a.png"></video>',
    'data-src attribute': '<img data-src="a.png">',
    'og:image meta': '<meta property="og:image" content="a.png">',
    'twitter:image meta, content first':
      '<meta content=a.png name=twitter:image>',
    'query string': '<img src="a.png?v=1">',
    fragment: '<svg><use href="a.png#icon"/></svg>',
    'root relative path': '<img src="/a.png">'
  };

  for (const [title, html] of Object.entries(cases)) {
    it(`copies the file referenced with ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('a.png')
      });
      assert.deepEqual(copied, ['a.png']);
    });
  }

  const embedded = {
    'an HTML comment': '<!-- <img src="a.png"> -->',
    'an inline script': '<script>image.src = "a.png";</script>',
    'a script template':
      '<script type="text/template"><a href="a.png"></a></script>',
    'an attribute value': '<div data-html=\'<img src="a.png">\'></div>',
    'a meta tag in a comment':
      '<!-- <meta property="og:image" content="a.png"> -->'
  };

  for (const [title, html] of Object.entries(embedded)) {
    it(`copies the file referenced inside ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('a.png')
      });
      assert.deepEqual(copied, ['a.png']);
    });
  }

  it('copies a file whose name really contains "%20"', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<img src="b%20c.png">' },
      files: assets('b%20c.png')
    });
    assert.deepEqual(copied, ['b%20c.png']);
  });

  it('finds a "../" source relative to the directory of the page', async () => {
    const { copied } = await build({
      pages: { 'en/index.html': '<img data-src="../img/a.png">' },
      files: { 'img/a.png': 'x' }
    });
    assert.deepEqual(copied, ['img/a.png']);
  });

  it('copies every candidate of srcset and imagesrcset', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<img srcset="a.png 1x, b.png 2x"><source srcset="c.png, d.png 2x">' +
          '<link imagesrcset="e.png?v=2 100w">'
      },
      files: assets('a.png', 'b.png', 'c.png', 'd.png', 'e.png')
    });
    assert.deepEqual(copied, ['a.png', 'b.png', 'c.png', 'd.png', 'e.png']);
  });

  it('decodes percent encoded and entity encoded references', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="my%20a.png"><img src="b&amp;c.png">'
      },
      files: assets('my a.png', 'b&c.png')
    });
    assert.deepEqual(copied, ['b&c.png', 'my a.png']);
  });

  it('ignores URLs with a scheme and protocol relative URLs', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<a href="mailto:a@b.com"></a><img src="data:image/png;base64,x">' +
          '<img src="https://example.com/a.png"><img src="//example.com/a.png">'
      },
      files: assets('a.png')
    });
    assert.deepEqual(copied, []);
  });

  it('copies a local file whose name starts with "http"', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<img src="http-logo.png">' },
      files: assets('http-logo.png')
    });
    assert.deepEqual(copied, ['http-logo.png']);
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

describe('encoded separators', () => {
  for (const reference of ['..%2FREADME.md', '..%5CREADME.md']) {
    it(`does not treat ${reference} as a path above the output`, async () => {
      const root = project({
        'README.md': 'original',
        'assets/keep': ''
      });
      await regBuild(root, `<a href="${reference}"></a>`);
      assert.equal(read(root, 'README.md'), 'original');
    });
  }
});

describe('large input', () => {
  it('survives a very long inline script and tag', () => {
    const script = `<script>for(i=0;i<n;i++){${'a+=1;'.repeat(2500000)}}</script>`;
    const tag = `<div data-x=1 ${'a '.repeat(6000000)}>`;
    for (const html of [script, tag]) {
      internal.findReferences(`${html}<img src=a.png>`);
    }
  });

  it('reads a srcset full of commas quickly', () => {
    const started = Date.now();
    internal.parseSrcset(`a${','.repeat(100000)}b 1x`);
    assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
  });

  it('streams a large file instead of reading it into memory', async () => {
    const limit = internal.LARGE_FILE;
    internal.LARGE_FILE = 10;
    const { readFile } = fs.promises;
    const loaded = [];
    fs.promises.readFile = (file, ...args) => {
      loaded.push(path.resolve(String(file)));
      return readFile(file, ...args);
    };
    try {
      const root = project({ 'assets/big.mp4': 'x'.repeat(1000) });
      for (let i = 0; i < 2; i++) {
        await regBuild(root, '<video src="big.mp4"></video>');
        assert.equal(read(root, 'dist/big.mp4'), 'x'.repeat(1000));
      }
      assert.ok(!loaded.includes(path.resolve(root, 'assets/big.mp4')));
    } finally {
      internal.LARGE_FILE = limit;
      fs.promises.readFile = readFile;
    }
  });
});

describe('copied HTML files', () => {
  it('are not searched for further references', async () => {
    const root = project({
      'assets/other.html': '<img src="deep.png">',
      'assets/deep.png': 'deep'
    });
    await regBuild(root, '<a href="other.html"></a>');
    assert.ok(list(root).includes('other.html'));
    assert.ok(!list(root).includes('deep.png'));
  });
});
