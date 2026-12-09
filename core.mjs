// Scan and clean rules. Everything that can be removed is decided here, never by the browser or the assistant.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const CACHES = [
  ['.npm/_cacache', 'npm downloads'],
  ['.npm-cache/_cacache', 'npm downloads (second copy)'],
  ['.cache/uv', 'Python (uv) downloads'],
  ['Library/Caches/Homebrew', 'Homebrew downloads'],
  ['Library/Caches/go-build', 'Go build cache'],
  ['Library/Caches/pip', 'Python (pip) downloads'],
  ['Library/Caches/deno', 'Deno downloads'],
  ['Library/Caches/Yarn', 'Yarn downloads'],
  ['Library/Caches/pnpm', 'pnpm downloads'],
  ['Library/Caches/node-gyp', 'Node build downloads'],
];
const PERSONAL = ['Pictures', 'Movies', 'Music', 'Documents', 'Downloads'];
const MACHINES = ['.colima', 'Library/Application Support/Claude/vm_bundles'];
// Apple libraries hold a whole collection in one place, so they carry their own warning.
const LIBRARY = /\.(photoslibrary|aplibrary|migratedphotolibrary|musiclibrary|tvlibrary)$|^(Music\/Music|Movies\/TV|Pictures\/Photo Booth Library)$/i;
const INSTALLER = /\.(dmg|pkg|iso)$/i;
const NAMES = { '.colima': 'Docker virtual computer (Colima)', 'Library/Application Support/Claude/vm_bundles': 'Claude app virtual computer' };
const PROJECT_ROOTS = ['Desktop', 'Projects', 'Documents'];

const TEXT = {
  safe: {
    explain: 'A cache is like a pantry: copies kept so tools start faster. You can restock it.',
    impact: 'Downloads again when needed. No undo.',
  },
  installer: {
    explain: 'A setup file. Like the box an appliance came in.',
    impact: 'Moves to the Trash. Space returns only after you empty the Trash.',
  },
  careful: {
    explain: 'Parts a project downloaded or built. Your own code is not touched.',
    impact: 'Reinstall or rebuild before running the project. No undo.',
  },
  folder: {
    explain: 'Your own files. Only you know what matters here.',
    impact: 'The folder itself is never removed. Pick large items inside it, or move things to another drive.',
  },
  file: {
    explain: 'Something of yours. It may exist nowhere else.',
    impact: 'Moves to the Trash, so you can put it back. If iCloud syncs this folder, it also leaves your other devices. Space returns only after you empty the Trash.',
  },
  library: {
    explain: 'A whole photo or music library kept by an Apple app.',
    impact: 'Moves to the Trash with everything inside it. Space returns only after you empty the Trash.',
  },
  vm: {
    explain: 'A second computer inside your Mac. It can hold databases and files that exist nowhere else.',
    impact: 'Moves to the Trash. Its app stops working until you put it back or set it up again. Space returns only after you empty the Trash.',
  },
};

const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const list = (p) => { try { return fs.readdirSync(p); } catch { return []; } };
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);

// A real file or folder that is physically inside home: not a symlink, and no symlinked parent leads away.
function safePath(home, p) {
  const st = lstat(p);
  if (!st || st.isSymbolicLink()) return false;
  const real = fs.realpathSync(p);
  const root = fs.realpathSync(home);
  return real !== root && real === path.join(root, path.relative(home, p));
}

function size(p, seen = new Set()) {
  const st = lstat(p);
  if (!st) return 0;
  const key = `${st.dev}:${st.ino}`;
  if (seen.has(key)) return 0;
  seen.add(key);
  let total = st.blocks ? st.blocks * 512 : st.size;
  if (st.isDirectory()) for (const name of list(p)) total += size(path.join(p, name), seen);
  return total;
}

function disk(home) {
  const s = fs.statfsSync(home);
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
}

// What running programs are holding. null means "could not check", and cleaning then refuses.
export function busyNow() {
  if (process.platform !== 'darwin') return null;
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const files = run('lsof', ['-w', '-F', 'fn', '-u', String(process.getuid())]);
  const ps = run('ps', ['-axo', 'command=']);
  if (!files.stdout || ps.status !== 0) return null;
  const paths = [];
  const cwds = [];
  let fd = '';
  for (const line of files.stdout.split('\n')) {
    if (line[0] === 'f') fd = line.slice(1);
    else if (line[0] === 'n' && line[1] === '/') (fd === 'cwd' ? cwds : paths).push(line.slice(1));
  }
  return { paths: paths.concat(cwds), cwds, commands: ps.stdout.split('\n') };
}

const isBusy = (busy, p) =>
  busy.paths.some((x) => within(x, p)) || (busy.commands || []).some((c) => c.includes(p + path.sep) || c.endsWith(p));

function gitTracked(dir) {
  // A downloaded repo's own settings can name programs for git to run. Switch those off.
  const off = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];
  const r = spawnSync('git', [...off, '-C', path.dirname(dir), 'ls-files', '--', path.basename(dir)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (r.status === 0) return r.stdout.trim() !== '';
  // Only "this is not a git project" proves nothing is tracked. Any other failure: stay on the safe side.
  return !/not a git repository/i.test(r.stderr || '');
}

function rebuildable(dir) {
  const parent = path.dirname(dir);
  const name = path.basename(dir);
  // A .venv is only rebuildable if the project lists what went into it.
  if (name === '.venv')
    return fs.existsSync(path.join(dir, 'pyvenv.cfg')) && ['pyproject.toml', 'requirements.txt', 'Pipfile'].some((f) => fs.existsSync(path.join(parent, f)));
  return fs.existsSync(path.join(parent, 'package.json'));
}

function findParts(dir, depth, out) {
  if (depth > 4) return;
  for (const name of list(dir)) {
    const p = path.join(dir, name);
    const st = lstat(p);
    if (!st || !st.isDirectory()) continue;
    if (['node_modules', '.venv', '.next'].includes(name)) out.push(p);
    else if (!name.startsWith('.')) findParts(p, depth + 1, out);
  }
}

function candidates(home) {
  const found = [];
  const add = (kind, rel, title) => {
    const p = path.join(home, rel);
    if (safePath(home, p)) found.push({ kind, path: p, title, where: rel });
  };
  for (const [rel, title] of CACHES) add('safe', rel, title);
  for (const folder of ['Downloads', 'Desktop'])
    for (const name of list(path.join(home, folder)))
      if (INSTALLER.test(name)) add('installer', path.join(folder, name), name);
  const parts = [];
  for (const root of PROJECT_ROOTS) findParts(path.join(home, root), 1, parts);
  for (const p of parts) {
    const rel = path.relative(home, p);
    if (rebuildable(p) && !gitTracked(p)) add('careful', rel, `${path.basename(p)} in ${path.basename(path.dirname(p))}`);
  }
  for (const rel of PERSONAL) {
    add('folder', rel, rel);
    for (const name of list(path.join(home, rel))) {
      const inside = `${rel}/${name}`;
      if (name.startsWith('.') || (INSTALLER.test(name) && (rel === 'Downloads')) || PROJECT_ROOTS.includes(inside)) continue;
      add(LIBRARY.test(inside) ? 'library' : 'file', inside, name);
    }
  }
  for (const rel of MACHINES) add('vm', rel, NAMES[rel]);
  return found;
}

const idOf = (p) => crypto.createHash('sha256').update(p).digest('hex').slice(0, 12);

const TIER = { installer: 'safe', safe: 'safe', careful: 'careful', folder: 'yours', file: 'yours', vm: 'yours', library: 'yours' };
// Kinds that may hold the only copy of something: they go to the Trash and need a person's yes.
const RISKY = new Set(['file', 'vm', 'library', 'found']);

// Single items inside personal folders are only worth listing when they are large.
export function scan({ home = os.homedir(), bigBytes = 1e8 } = {}) {
  const items = candidates(home)
    .map((c) => ({
      id: idOf(c.path),
      title: c.title,
      where: c.where,
      tier: TIER[c.kind],
      removable: c.kind !== 'folder',
      bytes: size(c.path),
      big: c.kind !== 'file',
      ...TEXT[c.kind],
    }))
    .filter((i) => i.bytes > 0 && (i.big || i.bytes >= bigBytes))
    .map(({ big, ...item }) => item)
    .sort((a, b) => b.bytes - a.bytes);
  const space = disk(home);
  return { disk: space, items, breakdown: breakdown(items, space), scannedAt: new Date().toISOString() };
}

// Whole-disk split for the dashboard. A folder of yours loses whatever is listed separately inside it.
function breakdown(items, { total, free }) {
  const sum = { safe: 0, careful: 0, yours: 0 };
  const own = new Map(items.map((i) => [i, i.bytes]));
  for (const item of items) {
    // Take each item out of the closest listed folder that contains it, so nothing counts twice.
    const parent = items.filter((p) => item.where.startsWith(p.where + path.sep)).sort((a, b) => b.where.length - a.where.length)[0];
    if (parent) own.set(parent, own.get(parent) - item.bytes);
  }
  for (const item of items) sum[item.tier] += Math.max(0, own.get(item));
  return { ...sum, other: Math.max(0, total - free - sum.safe - sum.careful - sum.yours), free };
}

function toTrash(home, p) {
  const trash = path.join(home, '.Trash');
  fs.mkdirSync(trash, { recursive: true });
  // A leading dot would hide it inside the Trash.
  const { name, ext } = path.parse(path.join(path.dirname(p), path.basename(p).replace(/^\./, '')));
  let dest = path.join(trash, name + ext);
  for (let n = 2; lstat(dest); n++) dest = path.join(trash, `${name} ${n}${ext}`);
  fs.renameSync(p, dest);
}

const rm = (p) => fs.rmSync(p, { recursive: true, force: true });

function cleanOne(home, item, busy, practice, allowYours) {
  if (item.kind === 'folder') return { status: 'skipped', note: 'A whole standard folder is never removed.' };
  if (item.kind === 'found' && item.reason) return { status: 'skipped', note: item.reason };
  const mine = RISKY.has(item.kind);
  if (mine && !practice && !allowYours) return { status: 'skipped', note: 'Not approved by you.' };
  if (!busy) return { status: 'skipped', note: 'Could not check what is in use, so nothing was removed.' };
  const p = item.path;

  if (item.kind === 'safe') {
    // Entry by entry, so one running tool only protects its own part.
    const entries = list(p).map((n) => path.join(p, n));
    const kept = entries.filter((e) => isBusy(busy, e));
    if (kept.length === entries.length) return { status: 'skipped', note: entries.length ? 'In use right now.' : 'Already empty.' };
    if (!practice) entries.filter((e) => !kept.includes(e)).forEach(rm);
    const note = kept.length ? `Kept ${kept.length} part(s) that are in use.` : '';
    return { status: practice ? 'would-remove' : kept.length ? 'partly-removed' : 'removed', note };
  }

  const project = path.dirname(p);
  const open = (item.kind === 'careful' && busy.cwds.some((c) => within(c, project))) || (item.kind === 'found' && busy.cwds.some((c) => within(c, p)));
  if (open || isBusy(busy, p)) return { status: 'skipped', note: 'In use right now. Close it and try again.' };
  if (item.kind === 'installer' || mine) {
    if (!practice) toTrash(home, p);
    const hidden = path.basename(p).startsWith('.');
    return { status: practice ? 'would-trash' : 'trashed', note: hidden ? `To restore it, rename it back to ${path.basename(p)}.` : '' };
  }
  if (!practice) rm(p);
  return { status: practice ? 'would-remove' : 'removed', note: '' };
}

// Everything an id may refer to, derived again now: an id from an old page can only match what still qualifies.
function knownItems({ home, found, apps }) {
  const known = new Map(candidates(home).map((c) => [idOf(c.path), c]));
  for (const entry of found) {
    const r = review(entry, { home, apps });
    if (r.path && !known.has(r.id)) known.set(r.id, { kind: 'found', path: r.path, title: path.basename(r.path), where: entry.where, reason: r.reason, warning: r.warning });
  }
  return known;
}

// Paths behind the ids, only for things that may be removed at all.
export function locate(ids, { home = os.homedir(), found = [], apps = '/Applications' } = {}) {
  const known = knownItems({ home, found, apps });
  return ids.map((id) => known.get(id)).filter((item) => item && item.kind !== 'folder' && !item.reason).map((item) => item.path);
}

// Does any part belong to someone else? Then the administrator can hand it back to you.
function ownedByOthers(p, uid) {
  const st = lstat(p);
  if (!st) return false;
  return st.uid !== uid || (st.isDirectory() && list(p).some((name) => ownedByOthers(path.join(p, name), uid)));
}

function warningFor(item) {
  if (item.warning) return item.warning;
  if (item.kind === 'library') return 'This is a whole photo or music library.';
  if (item.kind === 'file' && !repositories(item.path).every(savedAndUploaded)) return UNSAVED;
  return null;
}

export function clean(ids, { home = os.homedir(), busy = busyNow, practice = false, allowYours = false, found = [], apps = '/Applications', uid = process.getuid?.() } = {}) {
  const known = knownItems({ home, found, apps });
  const freeBefore = disk(home).free;
  const held = busy();
  const results = ids.map((id) => {
    const item = known.get(id);
    if (!item) return { id, title: 'Unknown item', status: 'skipped', note: 'No longer there. Scan again.', bytes: 0 };
    const about = { id, title: item.title, where: item.where, bytes: size(item.path), risky: RISKY.has(item.kind), warning: practice ? warningFor(item) : null };
    try {
      return { ...about, ...cleanOne(home, item, held, practice, allowYours) };
    } catch (e) {
      const refused = ['EACCES', 'EPERM'].includes(e.code);
      const needsAdmin = refused && ownedByOthers(item.path, uid);
      const note = needsAdmin ? 'Some files belong to the administrator.'
        : refused ? 'Your Mac refused permission, so some or all of it was left in place.'
        : `Something went wrong, so some or all of it was left in place (${e.code || e.message}).`;
      return { ...about, status: 'failed', note, needsAdmin };
    }
  });
  return { practice, freeBefore, freeAfter: disk(home).free, results, at: new Date().toISOString() };
}

// The parts of the disk the scan does not explain, measured here so helpers never have to do arithmetic. Read-only.
export function investigate({ home = os.homedir(), apps = '/Applications', minBytes = 5e8 } = {}) {
  const listed = new Set(candidates(home).map((c) => c.path));
  const measure = (dir, keep = () => true) =>
    list(dir)
      .map((name) => ({ name, path: path.join(dir, name) }))
      .filter((e) => keep(e.name) && !listed.has(e.path) && lstat(e.path) && !lstat(e.path).isSymbolicLink())
      .map((e) => ({ where: within(e.path, home) && dir !== apps ? path.relative(home, e.path) : e.path, bytes: size(e.path) }))
      .filter((e) => e.bytes >= minBytes);
  const library = path.join(home, 'Library');
  const areas = [
    ['Apps', measure(apps)],
    ['App data (Library)', [...measure(library, (n) => n !== 'Application Support'), ...measure(path.join(library, 'Application Support'))]],
    ['Hidden tool folders', measure(home, (n) => n.startsWith('.') && n !== '.Trash')],
    ['Other folders', measure(home, (n) => !n.startsWith('.') && n !== 'Library' && !PERSONAL.includes(n))],
  ];
  return areas
    .map(([name, entries]) => ({ name, entries: entries.sort((a, b) => b.bytes - a.bytes).slice(0, 6) }))
    .filter((a) => a.entries.length);
}

// Never removable, whatever anyone says: the shape of your home folder, passwords and security keys, and cloud-synced storage.
const NEVER = new Set(['Desktop', ...PERSONAL, 'Public', 'Applications', 'Library', '.Trash', '.ssh', '.gnupg', '.aws', '.config', '.storage-coach',
  'Library/Application Support', 'Library/Keychains', 'Library/Mobile Documents', 'Library/CloudStorage'].map((p) => p.toLowerCase()));
// Removable after unlocking, but the person is told what they would lose.
const CAUTION = {
  'library/containers': 'Holds data for many apps. They may lose settings or stop opening.',
  'library/group containers': 'Holds data shared by apps such as Office. They may lose settings or mail.',
  'library/mail': 'Holds your mail.',
  'library/messages': 'Holds your messages.',
  'library/preferences': 'Holds the settings of your apps.',
  'library/application support/addressbook': 'Holds your contacts.',
  'library/application support/claude': 'Holds the Claude app data and sign-in.',
  '.claude': 'Holds your assistant settings, skills and history, including this tool.',
  '.codex': 'Holds your assistant settings and history.',
  '.local': 'Holds tools that other programs rely on.',
};
const UNSAVED = 'Holds work that is not saved or uploaded. It could be the only copy.';
// Left out of uploads, but rebuilt by tools. Anything else left out exists only on this computer.
const REBUILT = /(^|\/)(node_modules|\.venv|\.next|__pycache__|\.pytest_cache|\.ruff_cache|\.DS_Store)\/?$|\.pyc$/;

function repositories(dir, depth = 0, out = []) {
  if (lstat(path.join(dir, '.git'))) out.push(dir);
  if (depth < 6)
    for (const name of list(dir)) {
      const p = path.join(dir, name);
      if (name !== '.git' && name !== 'node_modules' && lstat(p)?.isDirectory()) repositories(p, depth + 1, out);
    }
  return out;
}

// Git settings can name programs to run, so only ordinary ones are accepted. Anything else blocks removal.
const ORDINARY = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|autocrlf|symlinks)|remote\..+\.(url|pushurl|fetch)|branch\..+\.(remote|merge|rebase|vscode-merge-base|gh-merge-base)|user\.(name|email))=/i;

// True only when we can show that everything is committed and also exists on a remote.
function savedAndUploaded(repo) {
  const off = ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'log.showSignature=false', 'gpg.program=false'].flatMap((c) => ['-c', c]);
  const run = (...args) => spawnSync('git', ['--no-optional-locks', ...off, '-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const settings = run('config', '--local', '--includes', '--list'); // reading settings runs nothing
  if (settings.status !== 0 || !settings.stdout.split('\n').every((line) => !line || ORDINARY.test(line))) return false;
  // A project inside a project has settings of its own, which checking the outer one would run. Block it.
  const index = run('ls-files', '--stage');
  if (index.status !== 0 || /^160000 /m.test(index.stdout)) return false;
  const changes = run('status', '--porcelain', '--ignored', '--ignore-submodules=all');
  const local = run('log', '--branches', '--not', '--remotes', '--oneline', '-1');
  const remotes = run('for-each-ref', '--count=1', 'refs/remotes');
  const stash = run('stash', 'list');
  return [changes, local, remotes, stash].every((r) => r.status === 0) && !changes.stdout.split('\n').some((line) => line && !(line.startsWith('!! ') && REBUILT.test(line.slice(3).replace(/"/g, '')))) && !local.stdout.trim() && !!remotes.stdout.trim() && !stash.stdout.trim();
}

// May this investigated entry be moved to the Trash? reason: never. warning: only after you have read it.
export function review({ where, verdict }, { home = os.homedir(), apps = '/Applications' } = {}) {
  const text = String(where);
  const isApp = path.isAbsolute(text) && path.dirname(text) === apps && text.endsWith('.app');
  const p = isApp ? text : path.join(home, text);
  const shaped = isApp || (!path.isAbsolute(text) && /^(?!\.\.?$)[^/]+$|^Library\/(Application Support\/)?(?!\.\.?$)[^/]+$/.test(text));
  const real = isApp ? lstat(p)?.isDirectory() : shaped && safePath(home, p);
  if (!shaped || !real) return { id: idOf(p), path: null, reason: 'Not something this tool can remove.', warning: null };
  if (!isApp && NEVER.has(text.toLowerCase())) return { id: idOf(p), path: p, reason: 'Never removed: part of your Mac, or passwords and keys.', warning: null };
  const warnings = [
    !isApp && CAUTION[text.toLowerCase()],
    verdict === 'keep' && 'Helpers advise keeping this.',
    !repositories(p).every(savedAndUploaded) && UNSAVED,
  ].filter(Boolean);
  return { id: idOf(p), path: p, reason: null, warning: warnings.join(' ') || null };
}
