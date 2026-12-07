const fs = require('fs');
const path = require('path');

// On macOS, libuv shares a single FSEvents stream per process and restarts it
// whenever any fs.watch opens or closes, which can drop events in sibling
// watchers. Notifying active instances triggers a single delayed stat check
// with zero idle CPU cost.
const darwinWatchVerifiers = process.platform === 'darwin' ? new Set() : null;

function notifyDarwinWatchers(except) {
  if (!darwinWatchVerifiers) {
    return;
  }
  for (const verify of darwinWatchVerifiers) {
    if (verify !== except) {
      verify(true);
    }
  }
}

function statKey(stat) {
  return { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
}

function sameStat(a, b) {
  return (
    Boolean(a && b) &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

async function hasWatchStateChanged(targets, missing) {
  for (const [srcPath, prev] of targets) {
    try {
      const stat = await fs.promises.stat(srcPath);
      if (!sameStat(stat, prev)) {
        return true;
      }
    } catch {
      if (prev !== null) {
        return true;
      }
    }
  }
  for (const missingPath of missing) {
    try {
      if ((await fs.promises.stat(missingPath)).isFile()) {
        return true;
      }
    } catch {
      // Still missing.
    }
  }
  return false;
}

function createWatcher({
  getRoot,
  resolveAssetPaths,
  getBuildPublicDir,
  collectPageCopies,
  writeDirectFile,
  logCopiedFile,
  warnError
}) {
  const watchSnapshots = new Map();
  const failedWatchOutputs = new Set();
  let watchTargets = new Map();
  let watchMissing = new Set();
  let destSources = new Map();
  let watchDebounce = null;
  let watchVerifyTimer = null;
  let watchInProgress = false;
  let watchPending = false;
  let watchClosed = false;
  let watchGeneration = 0;
  let pendingWatchBundles = 0;
  const activeWatchers = new Map();
  const watchFailedDirs = new Set();
  const warnedWatchErrors = new Set();

  function dropWatcher(dir, entry = activeWatchers.get(dir)) {
    if (!entry) {
      return;
    }
    if (activeWatchers.get(dir) === entry) {
      activeWatchers.delete(dir);
    }
    try {
      entry.watcher.close();
    } catch {
      // Ignore close error on broken watcher.
    }
    notifyDarwinWatchers(scheduleWatchVerify);
  }

  function closeWatchers() {
    darwinWatchVerifiers?.delete(scheduleWatchVerify);
    watchFailedDirs.clear();
    if (watchDebounce) {
      clearTimeout(watchDebounce);
      watchDebounce = null;
    }
    if (watchVerifyTimer) {
      clearTimeout(watchVerifyTimer);
      watchVerifyTimer = null;
    }
    for (const [dir, entry] of activeWatchers) {
      dropWatcher(dir, entry);
    }
  }

  function finishWatchCycle() {
    watchInProgress = false;
    if (watchClosed) {
      return;
    }
    setupWatchers();
    if (watchPending) {
      watchPending = false;
      scheduleWatchReprocess();
    } else {
      scheduleWatchVerify();
    }
  }

  function scheduleWatchVerify(delayedOnly = false) {
    if (watchClosed) {
      return;
    }
    if (watchVerifyTimer) {
      clearTimeout(watchVerifyTimer);
    }
    const armVerify = (ms) => {
      watchVerifyTimer = setTimeout(() => {
        watchVerifyTimer = null;
        void verify();
      }, ms);
    };
    const verify = async () => {
      if (watchClosed || watchInProgress || watchSnapshots.size === 0) {
        return;
      }
      if (await hasWatchStateChanged(watchTargets, watchMissing)) {
        scheduleWatchReprocess();
      } else if (watchFailedDirs.size > 0 && !watchClosed) {
        armVerify(500);
      }
    };
    if (!delayedOnly) {
      void verify();
    }
    armVerify(150);
  }

  async function reprocessWatchSnapshot() {
    if (watchClosed || watchSnapshots.size === 0) {
      return;
    }
    if (watchInProgress) {
      watchPending = true;
      return;
    }
    watchInProgress = true;
    const gen = watchGeneration;
    const publicDir = getBuildPublicDir();
    const nextTargets = new Map();
    const nextMissing = new Set();
    const nextDestSources = new Map();

    try {
      for (const { outDir, pages, generatedFiles } of watchSnapshots.values()) {
        if (watchClosed || gen !== watchGeneration) {
          return;
        }
        const copies = await collectPageCopies(pages, {
          publicDir,
          generatedFiles,
          ignoreReadErrors: true,
          watchTargetsSet: nextTargets,
          trace: {
            missingPaths: nextMissing,
            onWatchPath: ensurePathWatched
          },
          prevTargets: watchTargets,
          prevDestSources: destSources,
          nextDestSources,
          outDir
        });
        for (const { name, srcPath, stat, content } of copies) {
          if (watchClosed || gen !== watchGeneration) {
            return;
          }
          const destPath = path.join(outDir, name);
          try {
            const written = await writeDirectFile(outDir, name, {
              srcPath,
              content
            });
            failedWatchOutputs.delete(destPath);
            nextDestSources.set(destPath, srcPath);
            if (written) {
              logCopiedFile(
                srcPath,
                path.resolve(outDir, name),
                content?.length ?? stat.size
              );
            }
          } catch (error) {
            failedWatchOutputs.add(destPath);
            nextDestSources.delete(destPath);
            warnError('failed to copy', error, srcPath);
          }
        }
      }
      if (gen === watchGeneration) {
        watchTargets = nextTargets;
        watchMissing = nextMissing;
        destSources = nextDestSources;
      }
    } catch (error) {
      warnError('watch update failed', error);
    } finally {
      if (gen === watchGeneration) {
        finishWatchCycle();
      }
    }
  }

  function scheduleWatchReprocess() {
    if (watchClosed) {
      return;
    }
    if (watchInProgress) {
      watchPending = true;
      return;
    }
    if (watchDebounce) {
      clearTimeout(watchDebounce);
    }
    watchDebounce = setTimeout(() => {
      watchDebounce = null;
      reprocessWatchSnapshot().catch((error) => {
        warnError('watch update failed', error);
      });
    }, 30);
  }

  function getWatchDirs(filePath) {
    let dir = path.dirname(filePath);
    while (dir !== path.dirname(dir) && !fs.existsSync(dir)) {
      dir = path.dirname(dir);
    }
    if (!fs.existsSync(dir)) {
      return [];
    }
    const root = path.resolve(getRoot());
    let stopDir = root;
    if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
      const baseMatch = resolveAssetPaths().find(
        (p) => filePath === p || filePath.startsWith(`${p}${path.sep}`)
      );
      stopDir = baseMatch ? path.dirname(baseMatch) : dir;
    }
    const dirs = [];
    let cur = dir;
    while (true) {
      dirs.push(cur);
      if (cur === stopDir || cur === path.dirname(cur)) {
        break;
      }
      cur = path.dirname(cur);
    }
    return dirs;
  }

  function startDirWatch(dir, pathsInDir) {
    try {
      const entry = { paths: pathsInDir, stale: false, watcher: null };
      entry.watcher = fs.watch(dir, (event, filename) => {
        if (event === 'rename') {
          if (!filename) {
            entry.stale = true;
          } else {
            const changed = path.join(dir, filename);
            for (const [watchedDir, watchedEntry] of activeWatchers) {
              if (
                watchedDir === changed ||
                watchedDir.startsWith(`${changed}${path.sep}`)
              ) {
                watchedEntry.stale = true;
              }
            }
          }
        }
        if (!filename) {
          scheduleWatchReprocess();
          return;
        }
        const changed = path.join(dir, filename);
        for (const p of entry.paths) {
          if (p === changed || p.startsWith(`${changed}${path.sep}`)) {
            scheduleWatchReprocess();
            return;
          }
        }
      });
      entry.watcher.on('error', (error) => {
        dropWatcher(dir, entry);
        if (!(process.platform === 'win32' && error?.code === 'EPERM')) {
          warnError('watch error on', error, dir);
        }
        if (!watchClosed) {
          scheduleWatchReprocess();
        }
      });
      activeWatchers.set(dir, entry);
      watchFailedDirs.delete(dir);
      darwinWatchVerifiers?.add(scheduleWatchVerify);
      notifyDarwinWatchers(scheduleWatchVerify);
    } catch (error) {
      watchFailedDirs.add(dir);
      if (!warnedWatchErrors.has(dir)) {
        warnedWatchErrors.add(dir);
        warnError('failed to watch', error, dir);
      }
    }
  }

  function ensurePathWatched(filePath) {
    if (watchClosed) {
      return;
    }
    for (const dir of getWatchDirs(filePath)) {
      const existing = activeWatchers.get(dir);
      if (existing) {
        if (!existing.stale) {
          existing.paths.add(filePath);
          continue;
        }
        dropWatcher(dir, existing);
      }
      startDirWatch(dir, new Set([filePath]));
    }
  }

  function setupWatchers() {
    if (watchClosed) {
      return;
    }
    const watchedByDir = new Map();
    const addTarget = (filePath) => {
      for (const dir of getWatchDirs(filePath)) {
        if (!watchedByDir.has(dir)) {
          watchedByDir.set(dir, new Set());
        }
        watchedByDir.get(dir).add(filePath);
      }
    };

    for (const srcPath of watchTargets.keys()) {
      addTarget(srcPath);
    }
    for (const missingPath of watchMissing) {
      addTarget(missingPath);
    }

    for (const [dir, entry] of activeWatchers) {
      if (!watchedByDir.has(dir) || entry.stale) {
        dropWatcher(dir, entry);
      }
    }

    for (const [dir, pathsInDir] of watchedByDir) {
      const existing = activeWatchers.get(dir);
      if (existing) {
        existing.paths = pathsInDir;
      } else {
        startDirWatch(dir, pathsInDir);
      }
    }
  }

  function startBuild() {
    failedWatchOutputs.clear();
    watchGeneration += 1;
    pendingWatchBundles = 0;
    watchClosed = false;
    watchInProgress = true;
    watchPending = false;
  }

  function beginBundle() {
    pendingWatchBundles += 1;
  }

  function bundleDone({ finish = false } = {}) {
    pendingWatchBundles = Math.max(0, pendingWatchBundles - 1);
    if (pendingWatchBundles === 0) {
      if (finish) {
        finishWatchCycle();
      } else {
        watchInProgress = false;
      }
    }
  }

  function recordBundle(outDir, pages, generatedFiles, copies, skippedNames) {
    watchSnapshots.set(outDir, {
      outDir,
      pages,
      generatedFiles
    });
    for (const { name, srcPath, direct } of copies) {
      const destPath = path.join(outDir, name);
      if (!skippedNames.has(name)) {
        destSources.set(destPath, srcPath);
        if (!direct) {
          failedWatchOutputs.delete(destPath);
        }
      }
    }
  }

  function close() {
    watchClosed = true;
    watchPending = false;
    closeWatchers();
  }

  return {
    startBuild,
    beginBundle,
    bundleDone,
    ensurePathWatched,
    recordBundle,
    close,
    hasFailedOutput: (destPath) => failedWatchOutputs.has(destPath),
    clearFailedOutput: (destPath) => failedWatchOutputs.delete(destPath),
    markFailedOutput: (destPath) => failedWatchOutputs.add(destPath),
    getTargets: () => watchTargets,
    getMissing: () => watchMissing
  };
}

module.exports = { createWatcher, sameStat, statKey };
