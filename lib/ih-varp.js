// Copyright (c) 2024-2026 inebhedj

/**
 *
 * INEBHEDJ - Vite Assets Replicator Plugin (ihVARP)
 *
 * @fileoverview
 * ENG: Vite plugin for copying assets referenced in HTML files.
 *       This plugin scans Vite's output HTML files, extracts asset references
 *       (from src, href, srcset, poster, meta tags, and quoted src/href),
 *       and copies the referenced files from specified directories (assetPaths)
 *       or next to the HTML file into the output directory, and serves them
 *       during development. Files can be excluded via exceptHTML (for HTML files)
 *       and exceptAssets (for asset references). Additionally, if the asset file's
 *       extension is listed in mapExtensions, a corresponding .map file will
 *       also be copied.
 *
 * HUN: Vite bővítmény a HTML fájlokban hivatkozott eszközök másolására.
 *       A bővítmény végigkeresi a Vite által generált HTML fájlokat,
 *       összegyűjti a bennük szereplő asset referenciákat (src, href, srcset,
 *       poster, meta tag, idézőjeles src/href), majd a megadott assetPaths
 *       könyvtárakból vagy a HTML fájl mellől átmásolja őket az output mappába,
 *       illetve kiszolgálja fejlesztői módban. Az exceptHTML tömbben megadott
 *       HTML fájlokat, illetve az exceptAssets tömbben szereplő asseteket
 *       kihagyja. Amennyiben egy fájl kiterjesztése szerepel a mapExtensions
 *       listában, a hozzá tartozó .map fájl is átmásolásra kerül.
 *
 * @param {Object} [options={}] - Plugin konfigurációs objektum.
 * @param {string|string[]} [options.assetPaths] - ENG: Array of directory/directories where the asset files are searched.
 *                                                 HUN: Könyvtárak tömbje, ahol az eszközök kereshetők.
 * @param {string|string[]} [options.exceptHTML] - ENG: Array of HTML file paths (relative) to be excluded.
 *                                                 HUN: Azoknak a HTML fájloknak az elérési útjaiból álló tömb, melyek kizárásra kerülnek.
 * @param {string|string[]} [options.exceptAssets] - ENG: Array of asset references to be omitted from processing.
 *                                                   HUN: A feldolgozásból kihagyandó asset hivatkozások tömbje.
 * @param {string|string[]} [options.mapExtensions=['.css', '.js']] - ENG: Array of file extensions for which associated .map files are copied. (default: ['.css', '.js'])
 *                                                                   HUN: Fájlkiterjesztések tömbje, melyekhez a .map fájlokat is átmásolja. (alapértelmezés: ['.css', '.js'])
 * @param {boolean} [options.verbose=true] - ENG: Enables verbose logging output.
 *                                           HUN: Bekapcsolja a részletes logolást.
 *
 * @example
 * // import ihVARP from '@inebhedj/ih-varp';
 * // export default {
 * //   plugins: [
 * //     ihVARP({
 * //       assetPaths: ['./src/assets'],
 * //       exceptHTML: ['ignore-this.html'],
 * //       exceptAssets: ['ignore-this.png'],
 * //       mapExtensions: ['.css', '.js'],
 * //       verbose: true
 * //     })
 * //   ]
 * // };
 */

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { forEachTag } = require('./html-tags.js');
const internal = require('./internal.js');
const { createWatcher, sameStat, statKey } = require('./watch.js');
const {
  EXTERNAL_URL,
  parseOption,
  findReferences,
  toFilePath,
  baseDir,
  belowPublicPath,
  toAssetName,
  fileNames
} = internal;

// ANSI escape sequences for colors
const COLOR_GREEN = '\x1b[32m';
const COLOR_RESET = '\x1b[0m';

const VITE_TRANSFORM_EXTS = new Set([
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.jsx',
  '.mjs',
  '.vue',
  '.svelte',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.styl',
  '.stylus',
  '.pcss',
  '.postcss'
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.vtt': 'text/vtt; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.apng': 'image/apng',
  '.md': 'text/markdown; charset=utf-8',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.oga': 'audio/ogg',
  '.m4v': 'video/x-m4v',
  '.mkv': 'video/x-matroska',
  '.jsonld': 'application/ld+json; charset=utf-8',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.rtf': 'application/rtf',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.epub': 'application/epub+zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.ics': 'text/calendar; charset=utf-8',
  '.svgz': 'image/svg+xml'
};

const PLUGIN_NAME = 'ihVARP';

/**
 * ENG: Checks whether a path stays inside a base directory.
 * HUN: Ellenőrzi, hogy az útvonal a megadott alapkönyvtáron belül marad-e.
 */
function isInsideDir(baseDirPath, targetPath) {
  const rel = path.relative(baseDirPath, targetPath);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith('../') &&
    !path.isAbsolute(rel)
  );
}

function isBlockedSensitiveFile(filePath) {
  const base = path.basename(filePath).toLowerCase();
  return (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.pem') ||
    base.endsWith('.crt')
  );
}

/**
 * ENG: Returns a slash-separated path relative to baseDirPath.
 * HUN: Visszaadja a baseDirPath-hoz képest relatív, /-szeparált útvonalat.
 */
function toPosixRelative(baseDirPath, targetPath) {
  return path.relative(baseDirPath, targetPath).split(path.sep).join('/');
}

/**
 * ENG: Checks whether a file exists inside a directory.
 * HUN: Ellenőrzi, hogy a fájl létezik-e a megadott könyvtárban.
 */
async function existsInDir(dir, name) {
  if (!dir) {
    return false;
  }
  const resolved = path.resolve(dir, name);
  if (!isInsideDir(dir, resolved)) {
    return false;
  }
  try {
    return (await fs.promises.stat(resolved)).isFile();
  } catch {
    return false;
  }
}

/**
 * ENG: Checks whether any candidate target of a reference exists in a directory.
 * HUN: Ellenőrzi, hogy a hivatkozás bármely célútvonala létezik-e a könyvtárban.
 */
async function anyTargetInDir(dir, wanted) {
  if (!dir) {
    return false;
  }
  for (const { candidates, dir: targetDir } of wanted) {
    for (const candidate of candidates) {
      const name = toAssetName(candidate, targetDir);
      if (await existsInDir(dir, name)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * ENG: Searches for an existing file across searchPaths.
 * HUN: Megkeres egy létező fájlt a keresési utakban.
 */
async function findExistingAssetPath(assetPath, searchPaths, trace = {}) {
  const { missingPaths = null, onWatchPath = null } = trace;
  for (const basePath of searchPaths) {
    const potentialPath = path.resolve(basePath, assetPath);
    onWatchPath?.(potentialPath);
    try {
      if ((await fs.promises.stat(potentialPath)).isFile()) {
        return potentialPath;
      }
    } catch {
      if (missingPaths) {
        missingPaths.add(potentialPath);
      }
    }
  }
  return null;
}

/**
 * ENG: Finds the source file of a reference. Returns its path and the output
 *      file name, or null.
 * HUN: Megkeresi egy hivatkozás forrásfájlját. Visszaadja az útvonalát és az
 *      output fájlnevet, vagy null-t.
 */
async function findReference(
  candidates,
  pageBaseDir,
  searchPaths,
  otherSources = [],
  trace = {}
) {
  for (const candidate of candidates) {
    const name = toAssetName(candidate, pageBaseDir);
    // The source is looked up by its output name, then as it is written.
    const lookups = [name, candidate, ...otherSources];
    for (const lookup of new Set(lookups.map((l) => l.replace(/^\/+/, '')))) {
      const srcPath = await findExistingAssetPath(lookup, searchPaths, trace);
      if (srcPath !== null) {
        return { name, srcPath };
      }
    }
  }
  return null;
}

async function readFullChunk(fh, buf, position) {
  let total = 0;
  while (total < buf.length) {
    const { bytesRead } = await fh.read(
      buf,
      total,
      buf.length - total,
      position + total
    );
    if (bytesRead === 0) {
      break;
    }
    total += bytesRead;
  }
  return total;
}

async function filesHaveSameContent(pathA, pathB) {
  let fhA = null;
  let fhB = null;
  try {
    [fhA, fhB] = await Promise.all([
      fs.promises.open(pathA, 'r'),
      fs.promises.open(pathB, 'r')
    ]);
    const bufA = Buffer.allocUnsafe(65536);
    const bufB = Buffer.allocUnsafe(65536);
    let pos = 0;
    for (;;) {
      const [lenA, lenB] = await Promise.all([
        readFullChunk(fhA, bufA, pos),
        readFullChunk(fhB, bufB, pos)
      ]);
      if (lenA !== lenB) {
        return false;
      }
      if (lenA === 0) {
        return true;
      }
      if (!bufA.subarray(0, lenA).equals(bufB.subarray(0, lenB))) {
        return false;
      }
      pos += lenA;
    }
  } catch {
    return false;
  } finally {
    await Promise.all([fhA?.close(), fhB?.close()]);
  }
}

/**
 * ENG: Writes a file directly to outDir, skipping if unchanged.
 * HUN: Közvetlenül az outDir-be ír egy fájlt, kihagyva, ha változatlan.
 */
async function writeDirectFile(outDir, name, { srcPath, content }) {
  const destPath = path.resolve(outDir, name);
  if (content === null) {
    const source = await fs.promises.stat(srcPath);
    let current = null;
    try {
      current = await fs.promises.stat(destPath);
    } catch {
      current = null;
    }
    if (
      path.resolve(srcPath) === destPath ||
      (current?.size === source.size &&
        current.mtime >= source.mtime &&
        (await filesHaveSameContent(srcPath, destPath)))
    ) {
      return false;
    }
  } else {
    try {
      const current = await fs.promises.readFile(destPath);
      if (content.equals(current)) {
        return false;
      }
    } catch {
      // Destination does not exist yet.
    }
  }

  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  if (content === null) {
    await pipeline(
      fs.createReadStream(srcPath),
      fs.createWriteStream(destPath)
    );
  } else {
    await fs.promises.writeFile(destPath, content);
  }
  return true;
}

/**
 * ENG: Replaces Vite %KEY% HTML placeholders using resolvedConfig.env.
 * HUN: Behelyettesíti a Vite %KEY% HTML helyőrzőket a resolvedConfig.env alapján.
 */
function replaceHtmlEnvPlaceholders(html, env) {
  if (!env) {
    return html;
  }
  return html.replace(/%([a-zA-Z0-9_]+)%/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(env, key) ? String(env[key]) : match
  );
}

/**
 * ENG: Parses an HTTP Range header (single byte range).
 * HUN: Feldolgozza a HTTP Range fejlécet (egyszeres bájt tartomány).
 */
function parseRangeHeader(rangeHeader, size) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }
  const spec = rangeHeader.slice(6).trim();
  if (!spec || spec.includes(',')) {
    return null;
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { unsatisfiable: true };
  }
  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') {
    return { unsatisfiable: true };
  }
  let start;
  let end;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0 || size === 0) {
      return { unsatisfiable: true };
    }
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? size - 1 : Math.min(Number(endStr), size - 1);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= size ||
      end < start
    ) {
      return { unsatisfiable: true };
    }
  }
  return { start, end, unsatisfiable: false };
}

/**
 * ENG: Returns HTML entry paths belonging to the Vite build configuration.
 * HUN: Visszaadja a Vite build konfigurációhoz tartozó HTML belépési pontokat.
 */
function getBuildHtmlEntries(config) {
  const root = config.root;
  const rawInput = config.build?.rollupOptions?.input;
  let candidates;
  if (!rawInput) {
    candidates = [path.join(root, 'index.html')];
  } else if (typeof rawInput === 'string') {
    candidates = [rawInput];
  } else if (Array.isArray(rawInput)) {
    candidates = rawInput;
  } else if (typeof rawInput === 'object') {
    candidates = Object.values(rawInput);
  } else {
    candidates = [];
  }

  const entries = [];
  for (const item of candidates) {
    if (typeof item !== 'string') {
      continue;
    }
    const resolved = path.resolve(root, item);
    if (!resolved.endsWith('.html') || !isInsideDir(root, resolved)) {
      continue;
    }
    if (fs.existsSync(resolved)) {
      entries.push(toPosixRelative(root, resolved));
    }
  }
  return Array.from(new Set(entries)).sort();
}

/**
 * ENG: Returns the server base pathname for dev server URL matching.
 * HUN: Visszaadja a fejlesztői szerver alap útvonalát az URL-egyeztetéshez.
 */
function serverBasePathname(base) {
  if (!base || base === './' || base === '.') {
    return '/';
  }
  if (/^https?:\/\//i.test(base)) {
    try {
      return new URL(base).pathname.replace(/\/?$/, '/');
    } catch {
      return '/';
    }
  }
  return base.startsWith('/')
    ? base.replace(/\/?$/, '/')
    : `/${base.replace(/\/?$/, '/')}`;
}

/**
 * ENG: Creates the ihVARP Vite plugin.
 * HUN: Létrehozza az ihVARP Vite plugint.
 */
function ihVARP(options = {}) {
  const assetPaths = parseOption(options?.assetPaths);
  const exceptHTML = parseOption(options?.exceptHTML);
  const exceptAssets = parseOption(options?.exceptAssets);
  const mapExtensions = parseOption(options?.mapExtensions, ['.css', '.js']);
  const verbose = options?.verbose === false ? false : true;

  let resolvedConfig = null;
  const directFilesByOutDir = new Map();

  function resolveAssetPaths() {
    return assetPaths.map((p) => path.resolve(resolvedConfig.root, p));
  }

  function resolveOutDir(outputOptions) {
    return (
      outputOptions.dir ||
      path.resolve(resolvedConfig.root, resolvedConfig.build.outDir)
    );
  }

  function warnError(label, error, targetPath = null) {
    const suffix = targetPath
      ? ` ${COLOR_GREEN}${targetPath}${COLOR_RESET}`
      : '';
    console.warn(
      `${PLUGIN_NAME} - [WARNING] ${label}${suffix}: ${error.message}`
    );
  }

  function warnSensitiveSkipped(warned, srcPath) {
    if (warned.has(srcPath)) {
      return;
    }
    warned.add(srcPath);
    console.warn(
      `${PLUGIN_NAME} - [WARNING] skipped sensitive file ${COLOR_GREEN}${srcPath}${COLOR_RESET}`
    );
  }

  function getSearchPaths(htmlFile) {
    return [
      ...resolveAssetPaths(),
      path.dirname(path.resolve(resolvedConfig.root, htmlFile))
    ];
  }

  function getBuildPublicDir() {
    return resolvedConfig.build?.copyPublicDir === false
      ? false
      : resolvedConfig.publicDir;
  }

  function logCopiedFile(srcPath, destPath, size) {
    if (verbose) {
      console.log(
        `${PLUGIN_NAME} - [OK] copied file: ${COLOR_GREEN}${srcPath}${COLOR_RESET} -> ${COLOR_GREEN}${destPath}${COLOR_RESET} (${(size / 1024).toFixed(1)} KiB)`
      );
    }
  }

  async function findMapAssetPath(name, srcPath, searchPaths, trace = {}) {
    if (!mapExtensions.some((ext) => name.endsWith(ext))) {
      return null;
    }
    const mapName = `${name}.map`;
    const mapSrcPath =
      (srcPath
        ? await findExistingAssetPath(
            `${path.basename(srcPath)}.map`,
            [path.dirname(srcPath)],
            trace
          )
        : null) ?? (await findExistingAssetPath(mapName, searchPaths, trace));
    return { mapName, mapSrcPath };
  }

  async function processHtmlReferences(
    htmlFile,
    html,
    { trace = {}, onMatch, onTarget, onUnresolved }
  ) {
    const searchPaths = getSearchPaths(htmlFile);
    const { references, baseHref } = findReferences(html);
    const pageBaseDir = baseDir(htmlFile, baseHref);
    const moduleRefs = new Set();
    if (onTarget) {
      forEachTag(html, (tag, attributes) => {
        if (
          tag === 'script' &&
          attributes.type?.trim().toLowerCase() === 'module' &&
          attributes.src
        ) {
          moduleRefs.add(attributes.src.trim());
        }
      });
    }

    for (const reference of references) {
      const isModule = moduleRefs.has(reference);
      const { filePath, wanted } = buildTargets(
        reference,
        baseHref,
        pageBaseDir,
        resolvedConfig.base
      );

      let found = false;
      for (const target of wanted) {
        const match = await findReference(
          target.candidates,
          target.dir,
          searchPaths,
          target.otherSources,
          trace
        );
        if (match !== null) {
          found = true;
          const map = await findMapAssetPath(
            match.name,
            match.srcPath,
            searchPaths,
            trace
          );
          await onMatch({ match, map, isModule, searchPaths });
        }
        if (onTarget) {
          onTarget({ target, isModule, searchPaths });
        }
      }

      if (onUnresolved) {
        await onUnresolved({ filePath, wanted, found, searchPaths });
      }
    }
  }

  async function logMissingMap(checkedMaps, mapName, searchPaths, publicDir) {
    if (checkedMaps.has(mapName)) {
      return;
    }
    checkedMaps.add(mapName);
    if (!(await existsInDir(publicDir, mapName))) {
      console.log(
        `${PLUGIN_NAME} - [INFO] no map file ${COLOR_GREEN}${mapName}${COLOR_RESET} found in ${searchPaths.join(', ')}`
      );
    }
  }

  function warnMissingRef(warned, filePath, wanted, searchPaths) {
    const key = toAssetName(wanted[0].candidates[0], wanted[0].dir);
    if (warned.has(key)) {
      return;
    }
    warned.add(key);
    console.warn(
      `${PLUGIN_NAME} - [WARNING] referenced file ${COLOR_GREEN}${filePath}${COLOR_RESET} not found in ${searchPaths.join(', ')}`
    );
  }

  async function collectPageCopies(pages, opts) {
    const knownFiles = new Map(opts.generatedFiles);
    const added = new Set();
    const checkedMaps = new Set();
    const warnedMissing = new Set();
    const warnedSensitive = new Set();
    const copies = [];

    const addCopy = async (name, srcPath) => {
      if (isBlockedSensitiveFile(srcPath) || isBlockedSensitiveFile(name)) {
        warnSensitiveSkipped(warnedSensitive, srcPath);
        return;
      }
      opts.watchTargetsSet?.set(srcPath, null);
      opts.trace?.onWatchPath?.(srcPath);
      try {
        const stat = await fs.promises.stat(srcPath);
        opts.watchTargetsSet?.set(srcPath, statKey(stat));
        const existing = knownFiles.get(name.toLowerCase());
        if (
          existing === name ||
          added.has(name) ||
          (await existsInDir(opts.publicDir, name))
        ) {
          return;
        }
        const large = stat.size > internal.LARGE_FILE;
        const direct =
          large ||
          existing !== undefined ||
          /[?#]/.test(name) ||
          name.startsWith('../') ||
          name === '..' ||
          path.isAbsolute(name);
        if (!direct) {
          knownFiles.set(name.toLowerCase(), name);
        }
        added.add(name);
        const prev = opts.prevTargets?.get(srcPath);
        const destPath = opts.outDir ? path.join(opts.outDir, name) : null;
        if (
          destPath &&
          !watcher.hasFailedOutput(destPath) &&
          opts.prevDestSources?.get(destPath) === srcPath &&
          sameStat(stat, prev) &&
          fs.existsSync(destPath)
        ) {
          opts.nextDestSources?.set(destPath, srcPath);
          return;
        }
        const content = large ? null : await fs.promises.readFile(srcPath);
        copies.push({ name, srcPath, direct, stat, content });
      } catch (error) {
        if (!opts.ignoreReadErrors) {
          throw error;
        }
        warnError('failed to copy', error, srcPath);
      }
    };

    for (const { htmlFile, html } of pages) {
      await processHtmlReferences(htmlFile, html, {
        trace: opts.trace ?? {},
        onMatch: async ({ match, map, searchPaths }) => {
          await addCopy(match.name, match.srcPath);
          if (!map) {
            return;
          }
          if (map.mapSrcPath !== null) {
            await addCopy(map.mapName, map.mapSrcPath);
          } else if (opts.warnAndLog) {
            await logMissingMap(
              checkedMaps,
              map.mapName,
              searchPaths,
              opts.publicDir
            );
          }
        },
        onUnresolved: async ({ filePath, wanted, found, searchPaths }) => {
          if (!opts.warnAndLog || found || wanted.length === 0) {
            return;
          }
          const generated = wanted.some(({ candidates, dir }) =>
            opts.generatedFiles.has(
              toAssetName(candidates[0], dir).toLowerCase()
            )
          );
          if (generated || (await anyTargetInDir(opts.publicDir, wanted))) {
            return;
          }
          warnMissingRef(warnedMissing, filePath, wanted, searchPaths);
        }
      });
    }

    return copies;
  }

  const watcher = createWatcher({
    getRoot: () => resolvedConfig.root,
    resolveAssetPaths,
    getBuildPublicDir,
    collectPageCopies,
    writeDirectFile,
    logCopiedFile,
    warnError
  });

  function buildTargets(reference, baseHref, pageBaseDir, publicPath) {
    const filePath = toFilePath(reference);
    const rest = belowPublicPath(reference, baseHref, publicPath);
    const publicFile = rest === null ? null : toFilePath(rest);
    if (
      [reference, filePath, publicFile].some((value) =>
        exceptAssets.includes(value)
      )
    ) {
      return { filePath, wanted: [] };
    }

    const targets = [];
    if (!EXTERNAL_URL.test(reference)) {
      // The reference as written is tried too: a file name may really
      // contain "%20".
      const candidates = /[?#]/.test(reference)
        ? [filePath]
        : [filePath, reference];
      targets.push({ candidates, dir: pageBaseDir, otherSources: [] });
    }
    if (publicFile !== null) {
      targets.push({
        candidates: [publicFile],
        dir: '.',
        otherSources: [filePath]
      });
    }

    const wanted = targets.filter((target) =>
      target.candidates.some((value) => path.posix.extname(value))
    );
    return { filePath, wanted };
  }

  const devState = {
    index: null,
    byHtml: new Map(),
    scanned: new Set(),
    checkedMaps: new Set(),
    warnedMissing: new Set(),
    warnedSensitive: new Set(),
    extraHtmlFiles: new Set(),
    transformedHtml: new Map(),
    promise: null
  };

  function resetDevState() {
    devState.index = new Map();
    devState.byHtml = new Map();
    devState.scanned = new Set();
    devState.checkedMaps = new Set();
    devState.warnedMissing = new Set();
    devState.warnedSensitive = new Set();
  }

  function rebuildDevIndex() {
    devState.index.clear();
    for (const fileEntries of devState.byHtml.values()) {
      for (const [urlPath, list] of fileEntries) {
        if (!devState.index.has(urlPath)) {
          devState.index.set(urlPath, []);
        }
        devState.index.get(urlPath).push(...list);
      }
    }
  }

  async function indexDevHtmlFile(htmlFile, rawHtml = null) {
    if (exceptHTML.includes(htmlFile) || devState.scanned.has(htmlFile)) {
      return;
    }
    devState.scanned.add(htmlFile);

    const root = resolvedConfig.root;
    const publicDir = resolvedConfig.publicDir;
    const basePath = serverBasePathname(resolvedConfig.base);

    let html = rawHtml;
    if (html === null) {
      try {
        html = await fs.promises.readFile(path.join(root, htmlFile), 'utf8');
      } catch {
        return;
      }
    }
    html = replaceHtmlEnvPlaceholders(html, resolvedConfig.env);

    const fileEntries = new Map();
    const addEntry = (urlPath, entry) => {
      if (!fileEntries.has(urlPath)) {
        fileEntries.set(urlPath, []);
      }
      fileEntries.get(urlPath).push(entry);
    };

    await processHtmlReferences(htmlFile, html, {
      onMatch: async ({ match, map, isModule, searchPaths }) => {
        if (isBlockedSensitiveFile(match.srcPath)) {
          warnSensitiveSkipped(devState.warnedSensitive, match.srcPath);
          return;
        }
        if (!verbose || !map || map.mapSrcPath !== null) {
          return;
        }
        const isViteHandled =
          (await existsInDir(publicDir, match.name)) ||
          ((await existsInDir(root, match.name)) &&
            (isModule ||
              VITE_TRANSFORM_EXTS.has(
                path.extname(match.srcPath).toLowerCase()
              )));
        if (!isViteHandled) {
          await logMissingMap(
            devState.checkedMaps,
            map.mapName,
            searchPaths,
            publicDir
          );
        }
      },
      onTarget: ({ target, isModule, searchPaths }) => {
        const seenNames = new Set();
        for (const candidate of target.candidates) {
          const assetName = toAssetName(candidate, target.dir);
          if (seenNames.has(assetName)) {
            continue;
          }
          seenNames.add(assetName);
          const variants = [{ name: assetName, isMap: false }];
          if (mapExtensions.some((ext) => assetName.endsWith(ext))) {
            variants.push({ name: `${assetName}.map`, isMap: true });
          }
          for (const variant of variants) {
            addEntry(path.posix.resolve(basePath, variant.name), {
              target,
              assetName,
              searchPaths,
              isModule,
              isMap: variant.isMap
            });
          }
        }
      },
      onUnresolved: async ({ filePath, wanted, found, searchPaths }) => {
        if (
          !found &&
          !(await anyTargetInDir(publicDir, wanted)) &&
          !(await anyTargetInDir(root, wanted)) &&
          wanted.length > 0 &&
          verbose
        ) {
          warnMissingRef(devState.warnedMissing, filePath, wanted, searchPaths);
        }
      }
    });

    devState.byHtml.set(htmlFile, fileEntries);
    rebuildDevIndex();
  }

  function ensureDevIndex() {
    if (devState.promise === null) {
      devState.promise = (async () => {
        resetDevState();
        const htmlFiles = Array.from(
          new Set([
            ...getBuildHtmlEntries(resolvedConfig),
            ...devState.extraHtmlFiles
          ])
        ).sort();
        if (verbose && htmlFiles.length > 0) {
          console.log(`--------- ${PLUGIN_NAME} ---------`);
          console.log(`${PLUGIN_NAME} - [INFO] DEV SERVER SCAN STARTED`);
        }
        for (const htmlFile of htmlFiles) {
          await indexDevHtmlFile(
            htmlFile,
            devState.transformedHtml.get(htmlFile) ?? null
          );
        }
        if (verbose && htmlFiles.length > 0) {
          console.log('--------------------------');
        }
        return devState.index;
      })().catch((error) => {
        devState.promise = null;
        throw error;
      });
    }
    return devState.promise;
  }

  return {
    name: 'ih-varp',

    configResolved(config) {
      resolvedConfig = config;
    },

    async transformIndexHtml(html, ctx) {
      if (
        ctx?.server &&
        ctx.filename &&
        isInsideDir(resolvedConfig.root, ctx.filename)
      ) {
        const relHtml = toPosixRelative(resolvedConfig.root, ctx.filename);
        const hadTransformed = devState.transformedHtml.get(relHtml) === html;
        devState.transformedHtml.set(relHtml, html);
        devState.extraHtmlFiles.add(relHtml);
        await ensureDevIndex();
        if (!hadTransformed) {
          devState.scanned.delete(relHtml);
          await indexDevHtmlFile(relHtml, html);
        }
      }
      return html;
    },

    configureServer(server) {
      server.httpServer?.once('listening', () => {
        ensureDevIndex().catch((error) => {
          warnError('dev server scan failed', error);
        });
      });

      server.watcher.on('all', (_event, changedPath) => {
        if (changedPath && changedPath.endsWith('.html')) {
          if (resolvedConfig && isInsideDir(resolvedConfig.root, changedPath)) {
            devState.transformedHtml.delete(
              toPosixRelative(resolvedConfig.root, changedPath)
            );
          }
          devState.promise = null;
        }
      });

      const ihVarpMiddleware = async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return next();
        }
        const rawUrl = (req.url || '/').split(/[?#]/, 1)[0];
        let decodedPath;
        try {
          decodedPath = rawUrl
            .split('/')
            .map((part) => decodeURIComponent(part))
            .join('/');
        } catch {
          return next();
        }
        if (decodedPath.includes('\0')) {
          return next();
        }
        const normalizedPath = path.posix.normalize(decodedPath);
        let index;
        try {
          index = await ensureDevIndex();
        } catch (error) {
          warnError('dev server scan failed', error);
          res.statusCode = 500;
          res.end('Internal Server Error');
          return;
        }
        const entries = index.get(normalizedPath);
        if (!entries) {
          return next();
        }

        const basePath = serverBasePathname(resolvedConfig.base);
        const relPath = normalizedPath.startsWith(basePath)
          ? normalizedPath.slice(basePath.length)
          : normalizedPath.replace(/^\/+/, '');

        // public/ always takes priority.
        if (await existsInDir(resolvedConfig.publicDir, relPath)) {
          return next();
        }

        const inRoot = await existsInDir(resolvedConfig.root, relPath);
        const ext = path.posix.extname(relPath).toLowerCase();
        // Let Vite transform/serve modules, TypeScript, and CSS in root.
        if (
          inRoot &&
          (VITE_TRANSFORM_EXTS.has(ext) || entries.some((e) => e.isModule))
        ) {
          return next();
        }

        const resolvedAssetPaths = resolveAssetPaths();
        const resolveFrom = async (paths) => {
          for (const entry of entries) {
            const match = await findReference(
              entry.target.candidates,
              entry.target.dir,
              paths,
              entry.target.otherSources
            );
            if (!entry.isMap) {
              if (match !== null && match.name === entry.assetName) {
                return match.srcPath;
              }
            } else {
              const map = await findMapAssetPath(
                entry.assetName,
                match?.srcPath ?? null,
                paths
              );
              if (map?.mapSrcPath) {
                return map.mapSrcPath;
              }
            }
          }
          return null;
        };

        // assetPaths takes priority over files in root (matching build).
        let srcPath = await resolveFrom(resolvedAssetPaths);
        if (!srcPath && inRoot) {
          return next();
        }
        if (!srcPath) {
          srcPath = await resolveFrom(
            Array.from(new Set(entries.flatMap((entry) => entry.searchPaths)))
          );
        }

        if (!srcPath) {
          return next();
        }

        if (
          isBlockedSensitiveFile(srcPath) ||
          isBlockedSensitiveFile(relPath)
        ) {
          warnSensitiveSkipped(devState.warnedSensitive, srcPath);
          return next();
        }

        try {
          const stat = await fs.promises.stat(srcPath);
          if (!stat.isFile()) {
            return next();
          }
          await fs.promises.access(srcPath, fs.constants.R_OK);
          const fileExt = path.extname(srcPath).toLowerCase();
          const contentType = MIME_TYPES[fileExt] || 'application/octet-stream';
          res.setHeader('Accept-Ranges', 'bytes');

          const range = req.headers.range
            ? parseRangeHeader(req.headers.range, stat.size)
            : null;
          if (range?.unsatisfiable) {
            res.statusCode = 416;
            res.setHeader('Content-Range', `bytes */${stat.size}`);
            res.end();
            return;
          }

          const length = range ? range.end - range.start + 1 : stat.size;
          res.statusCode = range ? 206 : 200;
          if (range) {
            res.setHeader(
              'Content-Range',
              `bytes ${range.start}-${range.end}/${stat.size}`
            );
          }
          res.setHeader('Content-Type', contentType);
          res.setHeader('Content-Length', length);
          if (verbose) {
            console.log(
              `${PLUGIN_NAME} - [OK] served file: ${COLOR_GREEN}${srcPath}${COLOR_RESET} -> ${COLOR_GREEN}${normalizedPath}${COLOR_RESET} (${(length / 1024).toFixed(1)} KiB)`
            );
          }
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          const stream = range
            ? fs.createReadStream(srcPath, {
                start: range.start,
                end: range.end
              })
            : fs.createReadStream(srcPath);
          await pipeline(stream, res);
        } catch (error) {
          if (error?.code === 'ERR_STREAM_PREMATURE_CLOSE') {
            return;
          }
          warnError('failed to serve', error, srcPath);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end('Internal Server Error');
          } else {
            res.destroy();
          }
        }
      };

      server.middlewares.use(ihVarpMiddleware);

      return () => {
        const stack = server.middlewares.stack;
        const hostIdx = stack.findIndex((layer) =>
          /^(?:viteHostCheckMiddleware|hostValidationMiddleware)/.test(
            layer.handle?.name || ''
          )
        );
        const myIdx = stack.findIndex(
          (layer) => layer.handle === ihVarpMiddleware
        );
        if (hostIdx !== -1 && myIdx !== -1 && myIdx < hostIdx) {
          const [layer] = stack.splice(myIdx, 1);
          stack.splice(hostIdx, 0, layer);
        }
      };
    },

    buildStart() {
      if (this.meta?.watchMode) {
        directFilesByOutDir.clear();
        watcher.startBuild();
      }
    },

    generateBundle: {
      order: 'post',
      async handler(outputOptions, bundle) {
        const outDir = resolveOutDir(outputOptions);
        const directFiles = new Map();
        directFilesByOutDir.set(outDir, directFiles);
        const files = fileNames(Object.keys(bundle));
        const publicDir = getBuildPublicDir();
        const isWatch = Boolean(this.meta?.watchMode);

        const htmlFiles = Object.keys(bundle)
          .filter(
            (fileName) =>
              fileName.endsWith('.html') &&
              bundle[fileName].type === 'asset' &&
              !exceptHTML.includes(fileName)
          )
          .sort();

        if (verbose && htmlFiles.length > 0) {
          console.log(`--------- ${PLUGIN_NAME} ---------`);
          console.log(`${PLUGIN_NAME} - [INFO] FILE COPY PROCESSING STARTED`);
        }

        const pages = htmlFiles.map((htmlFile) => {
          const src = bundle[htmlFile].source;
          return {
            htmlFile,
            html: typeof src === 'string' ? src : Buffer.from(src).toString()
          };
        });

        if (isWatch) {
          watcher.beginBundle();
        }

        let copies;
        try {
          copies = await collectPageCopies(pages, {
            publicDir,
            generatedFiles: files,
            warnAndLog: verbose,
            watchTargetsSet: isWatch ? watcher.getTargets() : null,
            trace: isWatch
              ? {
                  missingPaths: watcher.getMissing(),
                  onWatchPath: watcher.ensurePathWatched
                }
              : {}
          });
        } catch (error) {
          if (isWatch) {
            watcher.bundleDone();
          }
          throw error;
        }

        const skippedNames = new Set();
        for (const { name, srcPath, direct, stat, content } of copies) {
          if (direct) {
            directFiles.set(name, { srcPath, content });
          } else {
            try {
              this.emitFile({ type: 'asset', fileName: name, source: content });
            } catch (error) {
              warnError('failed to copy', error, srcPath);
              skippedNames.add(name);
              continue;
            }
          }
          logCopiedFile(
            srcPath,
            path.resolve(outDir, name),
            content?.length ?? stat.size
          );
        }

        if (isWatch) {
          watcher.recordBundle(outDir, pages, files, copies, skippedNames);
        }

        if (verbose && htmlFiles.length > 0) {
          console.log('--------------------------');
        }
      }
    },

    writeBundle: {
      order: 'post',
      async handler(outputOptions) {
        const outDir = resolveOutDir(outputOptions);
        const directFiles = directFilesByOutDir.get(outDir);
        const isWatch = Boolean(this.meta?.watchMode);
        try {
          if (directFiles && directFiles.size > 0) {
            let firstError = null;
            for (const [name, file] of directFiles) {
              const destPath = path.join(outDir, name);
              try {
                await writeDirectFile(outDir, name, file);
                watcher.clearFailedOutput(destPath);
              } catch (error) {
                if (isWatch) {
                  watcher.markFailedOutput(destPath);
                }
                if (!firstError) {
                  firstError = error;
                }
              }
            }
            if (firstError) {
              throw firstError;
            }
          }
        } finally {
          directFilesByOutDir.delete(outDir);
          if (isWatch) {
            watcher.bundleDone({ finish: true });
          }
        }
      }
    },

    closeWatcher() {
      watcher.close();
    }
  };
}

ihVARP.ihVARP = ihVARP;

module.exports = ihVARP;
