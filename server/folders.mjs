import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const THINK_DEFAULT_FOLDERS = new Set(['developer', 'notebook']);

const CODE_MARKERS = [
  '.git',
  'package.json',
  'Cargo.toml',
  'pyproject.toml',
  'go.mod',
  'Makefile',
  'CMakeLists.txt',
  'Gemfile',
  'tsconfig.json',
  'src',
  'server',
];

const VALID_MODES = new Set(['think', 'build', 'raw']);

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore
  }
}

function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function existsSafe(targetPath) {
  try {
    fs.accessSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function detectFolderInfo(name, folderPath, isRoot = false) {
  const lower = name.toLowerCase();
  const isGit = !isRoot && existsSafe(path.join(folderPath, '.git'));
  let hasCodeMarkers = isGit;
  if (!isRoot && !hasCodeMarkers) {
    for (const marker of CODE_MARKERS) {
      if (existsSafe(path.join(folderPath, marker))) {
        hasCodeMarkers = true;
        break;
      }
    }
  }

  let defaultMode = 'think';
  if (isRoot || THINK_DEFAULT_FOLDERS.has(lower)) {
    defaultMode = 'think';
  } else if (hasCodeMarkers) {
    defaultMode = 'build';
  } else {
    defaultMode = 'think';
  }

  return {
    name,
    label: isRoot ? 'All ~/Developer' : name,
    path: folderPath,
    isRoot,
    isGit,
    defaultMode,
  };
}

function normalizeGlobalPrefs(raw = {}, fallbackFolder = 'Developer') {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    lastFolder: typeof src.lastFolder === 'string' && src.lastFolder.trim() ? src.lastFolder.trim() : fallbackFolder,
    mode: VALID_MODES.has(src.mode) ? src.mode : 'think',
    engine: typeof src.engine === 'string' && src.engine ? src.engine : null,
    model: typeof src.model === 'string' && src.model ? src.model : null,
    effort: typeof src.effort === 'string' && src.effort ? src.effort : null,
    rawOptions:
      src.rawOptions && typeof src.rawOptions === 'object'
        ? {
            includeContext: Boolean(src.rawOptions.includeContext),
            parallel: Boolean(src.rawOptions.parallel),
          }
        : { includeContext: false, parallel: false },
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
  };
}

export function createFolderStore({
  rootDir = process.env.THINK_ROOT_DIR || path.join(os.homedir(), 'Developer'),
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const rootName = path.basename(resolvedRoot) || 'Developer';
  const prefsPath = path.join(stateDir, 'folder-prefs.json');

  let globalPrefs = loadGlobalPrefs();

  function loadGlobalPrefs() {
    try {
      const raw = fs.readFileSync(prefsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (parsed.global && typeof parsed.global === 'object') {
          return normalizeGlobalPrefs(parsed.global, rootName);
        }
        // Migrate cleanly from legacy v1 per-folder map -> single global prefs (most recently updated entry)
        if (parsed.folders && typeof parsed.folders === 'object') {
          const entries = Object.entries(parsed.folders).filter(([, v]) => v && typeof v === 'object');
          entries.sort((a, b) => String(b[1].updatedAt || '').localeCompare(String(a[1].updatedAt || '')));
          if (entries.length > 0) {
            const [latestFolder, latestPrefs] = entries[0];
            return normalizeGlobalPrefs({ ...latestPrefs, lastFolder: latestFolder }, rootName);
          }
        }
      }
    } catch {
      // Fresh state
    }
    return normalizeGlobalPrefs({}, rootName);
  }

  function saveGlobalPrefs() {
    writeJsonAtomic(prefsPath, { version: 2, global: globalPrefs });
  }

  function getGlobalPrefs() {
    return {
      ...globalPrefs,
      rawOptions: { ...globalPrefs.rawOptions },
    };
  }

  function attachPrefs(folderInfo) {
    return {
      ...folderInfo,
      prefs: getGlobalPrefs(),
    };
  }

  async function listFolders() {
    const out = [attachPrefs(detectFolderInfo(rootName, resolvedRoot, true))];

    let entries = [];
    try {
      entries = await fs.promises.readdir(resolvedRoot, { withFileTypes: true });
    } catch {
      return out;
    }

    const children = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(resolvedRoot, entry.name);
      children.push(attachPrefs(detectFolderInfo(entry.name, fullPath, false)));
    }

    children.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return [...out, ...children];
  }

  function resolveFolder(nameOrPath) {
    if (!nameOrPath || nameOrPath === rootName || nameOrPath === 'Developer' || nameOrPath === '~' || nameOrPath === '~/Developer') {
      return attachPrefs(detectFolderInfo(rootName, resolvedRoot, true));
    }

    const input = String(nameOrPath).trim();
    let candidatePath;
    if (path.isAbsolute(input)) {
      candidatePath = path.resolve(input);
    } else {
      // Treat as immediate child folder name under rootDir
      if (input.includes('/') || input.includes('\\') || input === '..' || input === '.') {
        return null;
      }
      candidatePath = path.resolve(resolvedRoot, input);
    }

    const rel = path.relative(resolvedRoot, candidatePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }

    try {
      const stat = fs.statSync(candidatePath);
      if (!stat.isDirectory()) return null;
    } catch {
      return null;
    }

    if (rel === '') {
      return attachPrefs(detectFolderInfo(rootName, resolvedRoot, true));
    }

    const topName = rel.split(path.sep)[0];
    const info = detectFolderInfo(topName, candidatePath, false);
    return attachPrefs(info);
  }

  /** A room goes on in the folder it began in, wherever that is. */
  function roomFolder(cwd) {
    const known = resolveFolder(cwd);
    if (known || !path.isAbsolute(String(cwd || ''))) return known;
    try {
      return fs.statSync(cwd).isDirectory() ? { name: path.basename(cwd), path: path.resolve(cwd), prefs: getGlobalPrefs() } : resolveFolder(rootName);
    } catch {
      return resolveFolder(rootName); // that folder is gone
    }
  }

  function setGlobalPrefs(patch = {}) {
    const next = getGlobalPrefs();

    if (patch.lastFolder !== undefined) {
      if (!patch.lastFolder) {
        next.lastFolder = rootName;
      } else {
        const resolved = resolveFolder(patch.lastFolder);
        if (!resolved) {
          throw new Error(`Invalid folder: ${patch.lastFolder}`);
        }
        next.lastFolder = resolved.name;
      }
    }
    if (patch.mode !== undefined) {
      if (!VALID_MODES.has(patch.mode)) {
        throw new Error(`Invalid mode: ${patch.mode}`);
      }
      next.mode = patch.mode;
    }
    if (patch.engine !== undefined) {
      next.engine = patch.engine ? String(patch.engine).slice(0, 64) : null;
    }
    if (patch.model !== undefined) {
      next.model = patch.model ? String(patch.model).slice(0, 128) : null;
    }
    if (patch.effort !== undefined) {
      next.effort = patch.effort ? String(patch.effort).slice(0, 32) : null;
    }
    if (patch.rawOptions !== undefined && patch.rawOptions && typeof patch.rawOptions === 'object') {
      next.rawOptions = {
        includeContext: Boolean(patch.rawOptions.includeContext),
        parallel: Boolean(patch.rawOptions.parallel),
      };
    }

    next.updatedAt = new Date().toISOString();
    globalPrefs = next;
    saveGlobalPrefs();
    return getGlobalPrefs();
  }

  function getPrefs(folderName) {
    const folder = resolveFolder(folderName);
    if (!folder) return null;
    return getGlobalPrefs();
  }

  function setPrefs(folderName, patch = {}) {
    const folder = resolveFolder(folderName);
    if (!folder) return null;
    setGlobalPrefs(patch);
    return attachPrefs(folder);
  }

  return {
    rootDir: resolvedRoot,
    rootName,
    prefsPath,
    listFolders,
    resolveFolder,
    roomFolder,
    getGlobalPrefs,
    setGlobalPrefs,
    getPrefs,
    setPrefs,
  };
}
