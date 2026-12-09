import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scan, clean, investigate, review, locate } from '../core.mjs';

const idle = () => ({ paths: [], cwds: [] });
function home() {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coach-')));
  const put = (rel, text = 'x'.repeat(5000)) => {
    fs.mkdirSync(path.dirname(path.join(h, rel)), { recursive: true });
    fs.writeFileSync(path.join(h, rel), text);
  };
  const has = (rel) => fs.existsSync(path.join(h, rel));
  return { h, put, has };
}
const byTitle = (s, part) => s.items.find((i) => i.title.includes(part) || (i.where || '').includes(part));

test('scan lists items with sizes and changes nothing', () => {
  const { h, put, has } = home();
  put('.npm/_cacache/a');
  const s = scan({ home: h, busy: idle });
  const npm = byTitle(s, '.npm/_cacache');
  assert.equal(npm.tier, 'safe');
  assert.ok(npm.bytes >= 5000);
  assert.ok(s.disk.free > 0);
  assert.ok(has('.npm/_cacache/a'));
});

test('practice mode removes nothing', () => {
  const { h, put, has } = home();
  put('.npm/_cacache/a');
  const id = byTitle(scan({ home: h, busy: idle }), '.npm/_cacache').id;
  const r = clean([id], { home: h, busy: idle, practice: true });
  assert.equal(r.results[0].status, 'would-remove');
  assert.ok(has('.npm/_cacache/a'));
});

test('real clean empties a cache but keeps the folder', () => {
  const { h, put, has } = home();
  put('.npm/_cacache/a');
  const id = byTitle(scan({ home: h, busy: idle }), '.npm/_cacache').id;
  const r = clean([id], { home: h, busy: idle });
  assert.equal(r.results[0].status, 'removed');
  assert.ok(!has('.npm/_cacache/a'));
  assert.ok(has('.npm/_cacache'));
});

test('a cache that is a symlink is never followed', () => {
  const { h, put, has } = home();
  put('Pictures/photo.jpg');
  fs.mkdirSync(path.join(h, '.npm'));
  fs.symlinkSync(path.join(h, 'Pictures'), path.join(h, '.npm/_cacache'));
  const s = scan({ home: h, busy: idle });
  assert.equal(byTitle(s, '.npm/_cacache'), undefined);
  assert.ok(has('Pictures/photo.jpg'));
});

test('a symlinked parent that leaves home is refused', () => {
  const { h } = home();
  const outside = home();
  outside.put('_cacache/a');
  fs.symlinkSync(outside.h, path.join(h, '.npm'));
  assert.equal(byTitle(scan({ home: h, busy: idle }), '.npm/_cacache'), undefined);
});

test('the part of a cache that is in use is kept', () => {
  const { h, put, has } = home();
  put('.cache/uv/live/bin');
  put('.cache/uv/old/bin');
  const busy = () => ({ paths: [path.join(h, '.cache/uv/live/bin')], cwds: [] });
  const id = byTitle(scan({ home: h, busy }), '.cache/uv').id;
  const r = clean([id], { home: h, busy });
  assert.equal(r.results[0].status, 'partly-removed');
  assert.ok(has('.cache/uv/live/bin'));
  assert.ok(!has('.cache/uv/old/bin'));
});

test('if use cannot be checked, nothing is removed', () => {
  const { h, put, has } = home();
  put('.npm/_cacache/a');
  const id = byTitle(scan({ home: h, busy: idle }), '.npm/_cacache').id;
  const r = clean([id], { home: h, busy: () => null });
  assert.equal(r.results[0].status, 'skipped');
  assert.ok(has('.npm/_cacache/a'));
});

test('project parts: offered when rebuildable, skipped while the project is open', () => {
  const { h, put, has } = home();
  put('Projects/app/package.json', '{}');
  put('Projects/app/node_modules/m/i.js');
  const item = byTitle(scan({ home: h, busy: idle }), 'Projects/app/node_modules');
  assert.equal(item.tier, 'careful');
  const busy = () => ({ paths: [], cwds: [path.join(h, 'Projects/app')] });
  assert.equal(clean([item.id], { home: h, busy }).results[0].status, 'skipped');
  assert.ok(has('Projects/app/node_modules/m/i.js'));
  assert.equal(clean([item.id], { home: h, busy: idle }).results[0].status, 'removed');
  assert.ok(!has('Projects/app/node_modules'));
});

test('a build folder with git-tracked files is not offered', () => {
  const { h, put } = home();
  put('Projects/app/package.json', '{}');
  put('Projects/app/node_modules/mine.js');
  const dir = path.join(h, 'Projects/app');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '-f', 'node_modules/mine.js'], { cwd: dir });
  assert.equal(byTitle(scan({ home: h, busy: idle }), 'Projects/app/node_modules'), undefined);
});

test('installers move to Trash without overwriting', () => {
  const { h, put, has } = home();
  put('Downloads/App.dmg', 'new');
  put('.Trash/App.dmg', 'old');
  const item = byTitle(scan({ home: h, busy: idle }), 'App.dmg');
  assert.equal(clean([item.id], { home: h, busy: idle }).results[0].status, 'trashed');
  assert.ok(!has('Downloads/App.dmg'));
  assert.equal(fs.readFileSync(path.join(h, '.Trash/App.dmg'), 'utf8'), 'old');
  assert.equal(fs.readdirSync(path.join(h, '.Trash')).length, 2);
});

test('personal folders and unknown ids cannot be removed', () => {
  const { h, put, has } = home();
  put('Pictures/photo.jpg');
  const item = byTitle(scan({ home: h, busy: idle }), 'Pictures');
  assert.equal(item.tier, 'yours');
  const r = clean([item.id, '../../etc'], { home: h, busy: idle });
  assert.deepEqual(r.results.map((x) => x.status), ['skipped', 'skipped']);
  assert.ok(has('Pictures/photo.jpg'));
});

test('a .venv is offered only when the project lists what to reinstall', () => {
  const { h, put } = home();
  put('Projects/loose/.venv/pyvenv.cfg');
  put('Projects/listed/.venv/pyvenv.cfg');
  put('Projects/listed/requirements.txt', 'requests');
  const s = scan({ home: h, busy: idle });
  assert.equal(byTitle(s, 'Projects/loose/.venv'), undefined);
  assert.ok(byTitle(s, 'Projects/listed/.venv'));
});

test('scanning never runs commands that a project put in its git settings', () => {
  const { h, put, has } = home();
  put('Projects/app/package.json', '{}');
  put('Projects/app/node_modules/m.js');
  put('evil.sh', `#!/bin/sh\ntouch "${h}/ran"\n`);
  fs.chmodSync(path.join(h, 'evil.sh'), 0o755);
  const dir = path.join(h, 'Projects/app');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'core.fsmonitor', path.join(h, 'evil.sh')], { cwd: dir });
  scan({ home: h, busy: idle });
  assert.ok(!has('ran'));
});

test('breakdown adds up to the disk and does not count nested items twice', () => {
  const { h, put } = home();
  put('Downloads/App.dmg', 'x'.repeat(50000));
  put('Downloads/notes.txt', 'x'.repeat(50000));
  const s = scan({ home: h });
  const b = s.breakdown;
  const all = s.items.find((i) => i.where === 'Downloads').bytes;
  const dmg = s.items.find((i) => i.title === 'App.dmg').bytes;
  assert.equal(b.yours, all - dmg);
  assert.equal(b.safe, dmg);
  assert.equal(b.safe + b.careful + b.yours + b.other + b.free, s.disk.total);
});

test('if git cannot answer, project parts are not offered', () => {
  const { h, put } = home();
  put('Projects/app/package.json', '{}');
  put('Projects/app/node_modules/m.js');
  put('bin/git', '#!/bin/sh\necho "developer tools are missing" >&2\nexit 1\n');
  fs.chmodSync(path.join(h, 'bin/git'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = path.join(h, 'bin');
  try {
    assert.equal(byTitle(scan({ home: h }), 'Projects/app/node_modules'), undefined);
  } finally {
    process.env.PATH = before;
  }
});

test('a permission failure is explained in plain words', () => {
  const { h, put } = home();
  put('.npm/_cacache/locked/a');
  fs.chmodSync(path.join(h, '.npm/_cacache/locked'), 0o500);
  const id = byTitle(scan({ home: h }), '.npm/_cacache').id;
  const r = clean([id], { home: h, busy: idle }).results[0];
  fs.chmodSync(path.join(h, '.npm/_cacache/locked'), 0o700);
  assert.equal(r.status, 'failed');
  assert.match(r.note, /refused permission/);
  assert.doesNotMatch(r.note, /EACCES/);
});

const big = { bigBytes: 1000 };

test('large things inside personal folders can go to the Trash, only with the extra yes', () => {
  const { h, put, has } = home();
  put('Movies/holiday.mov');
  const s = scan({ home: h, ...big });
  const folder = s.items.find((i) => i.where === 'Movies');
  const file = s.items.find((i) => i.where === 'Movies/holiday.mov');
  assert.equal(folder.removable, false);
  assert.equal(file.tier, 'yours');
  assert.equal(file.removable, true);
  assert.equal(clean([file.id], { home: h, busy: idle }).results[0].status, 'skipped');
  assert.ok(has('Movies/holiday.mov'));
  assert.equal(clean([file.id], { home: h, busy: idle, practice: true }).results[0].status, 'would-trash');
  const r = clean([folder.id, file.id], { home: h, busy: idle, allowYours: true });
  assert.deepEqual(r.results.map((x) => x.status), ['skipped', 'trashed']);
  assert.ok(has('Movies'));
  assert.ok(has('.Trash/holiday.mov'));
});

test('a virtual computer goes to the Trash where it can be seen', () => {
  const { h, put, has } = home();
  put('.colima/disk');
  const item = scan({ home: h }).items.find((i) => i.where === '.colima');
  const r = clean([item.id], { home: h, busy: idle, allowYours: true }).results[0];
  assert.equal(r.status, 'trashed');
  assert.ok(has('.Trash/colima/disk'));
  assert.match(r.note, /\.colima/);
});

test('breakdown stays right when listed things sit inside each other', () => {
  const { h, put } = home();
  put('Documents/app/package.json', '{}');
  put('Documents/app/node_modules/m.js', 'x'.repeat(40000));
  put('Documents/app/code.js', 'x'.repeat(40000));
  const s = scan({ home: h, ...big });
  const folder = s.items.find((i) => i.where === 'Documents');
  assert.equal(s.breakdown.yours + s.breakdown.careful, folder.bytes);
});

test('investigate measures the unexplained parts without touching them or following links', () => {
  const { h, put, has } = home();
  const apps = path.join(h, 'apps');
  put('apps/Big.app/bin');
  put('.traycer/clone');
  put('mystery/data');
  put('Library/Application Support/Tool/db');
  put('Library/Logs/log');
  put('Pictures/photo.jpg');
  fs.symlinkSync(path.join(h, 'mystery'), path.join(h, 'shortcut'));
  const areas = investigate({ home: h, apps, minBytes: 1000 });
  const all = areas.flatMap((a) => a.entries.map((e) => e.where));
  for (const where of [path.join(apps, 'Big.app'), '.traycer', 'mystery', 'Library/Application Support/Tool', 'Library/Logs']) assert.ok(all.includes(where), where);
  assert.ok(!all.includes('Pictures'), 'already listed');
  assert.ok(!all.includes('shortcut'), 'links are not followed');
  assert.ok(areas.every((a) => a.entries.every((e) => e.bytes > 0)));
  assert.ok(has('mystery/data'));
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });
const check = (h, where, verdict = 'check') => review({ where, verdict }, { home: h, apps: path.join(h, 'apps') });
const wipe = (h, where, opts = {}) => {
  const found = [{ where, verdict: opts.verdict || 'check' }];
  return clean([check(h, where).id], { home: h, apps: path.join(h, 'apps'), busy: idle, found, allowYours: true, ...opts }).results[0];
};

test('an investigated folder goes to the Trash only with the extra yes', () => {
  const { h, put, has } = home();
  put('old-tool/data');
  assert.equal(check(h, 'old-tool').reason, null);
  assert.equal(wipe(h, 'old-tool', { allowYours: false }).status, 'skipped');
  assert.ok(has('old-tool/data'));
  assert.equal(wipe(h, 'old-tool').status, 'trashed');
  assert.ok(has('.Trash/old-tool/data'));
});

test('work that is not saved and uploaded is warned about', () => {
  const { h, put } = home();
  put('proj/inner/a.txt', 'a');
  const repo = path.join(h, 'proj/inner');
  git(repo, 'init', '-q', '-b', 'main');
  assert.match(check(h, 'proj').warning, /not saved or uploaded/, 'nothing committed');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'one');
  assert.match(check(h, 'proj').warning, /not saved or uploaded/, 'never uploaded');
  const remote = path.join(h, 'remote.git');
  git(h, 'init', '-q', '--bare', remote);
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');
  assert.equal(check(h, 'proj').warning, null, 'saved and uploaded');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed');
  assert.match(check(h, 'proj').warning, /not saved or uploaded/, 'edited');
});

test('a project whose settings run programs during checks is blocked without running them', () => {
  const { h, put, has } = home();
  put('proj/a.txt', 'a');
  const repo = path.join(h, 'proj');
  git(repo, 'init', '-q');
  git(repo, 'config', 'filter.evil.clean', `touch ${h}/ran; cat`);
  put('proj/.gitattributes', '* filter=evil');
  assert.ok(check(h, 'proj').warning);
  assert.ok(!has('ran'));
});

test('an app can be moved to the Trash, but only from the apps folder', () => {
  const { h, put, has } = home();
  put('apps/Old.app/bin');
  put('elsewhere/Other.app/bin');
  const app = path.join(h, 'apps/Old.app');
  assert.equal(check(h, app).reason, null);
  assert.ok(check(h, path.join(h, 'elsewhere/Other.app')).reason);
  assert.equal(wipe(h, app).status, 'trashed');
  assert.ok(has('.Trash/Old.app/bin'));
});

test('files left out of uploads are warned about too, but not rebuildable ones', () => {
  const { h, put } = home();
  put('proj/a.txt', 'a');
  put('proj/.gitignore', 'data/\nnode_modules/\n.DS_Store\n');
  const repo = path.join(h, 'proj');
  const remote = path.join(h, 'remote.git');
  git(h, 'init', '-q', '--bare', remote);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'one');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');
  put('proj/node_modules/m.js');
  put('proj/.DS_Store');
  assert.equal(check(h, 'proj').warning, null);
  put('proj/data/readings.csv');
  assert.match(check(h, 'proj').warning, /not saved or uploaded/);
});

test('a project with any unusual git setting or a nested project link is blocked without running it', () => {
  for (const [key, value] of [['log.showSignature', 'true'], ['gpg.program', 'x'], ['core.sshCommand', 'x'], ['extensions.worktreeConfig', 'true'], ['diff.external', 'x']]) {
    const { h, put } = home();
    put('proj/a.txt', 'a');
    const repo = path.join(h, 'proj');
    const remote = path.join(h, 'remote.git');
    git(h, 'init', '-q', '--bare', remote);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'one');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');
    assert.equal(check(h, 'proj').warning, null);
    git(repo, 'config', key, value);
    assert.ok(check(h, 'proj').warning, key);
  }
  const { h, put, has } = home();
  put('proj/a.txt', 'a');
  const repo = path.join(h, 'proj');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},inner`);
  assert.ok(check(h, 'proj').warning);
  assert.ok(!has('ran'));
});

test('whole standard folders, passwords and keys can never be removed', () => {
  const { h, put, has } = home();
  for (const where of ['Desktop', 'Documents', 'Library', '.ssh', '.gnupg', '.aws', '.config', 'Library/Keychains', 'Library/Mobile Documents', 'library', 'Library/Application Support']) {
    put(`${where}/x`);
    assert.ok(check(h, where).reason, where);
    assert.equal(wipe(h, where).status, 'skipped', where);
    assert.ok(has(`${where}/x`), where);
  }
  put('deep/er/x');
  for (const where of ['deep/er', '..', '/etc', '.']) assert.ok(check(h, where).reason, where);
});

test('sensitive or keep-advised folders can be removed, but carry a warning and the extra yes', () => {
  const { h, put, has } = home();
  for (const where of ['Library/Containers', '.claude', 'tool']) {
    put(`${where}/x`);
    const verdict = where === 'tool' ? 'keep' : 'check';
    const r = check(h, where, verdict);
    assert.equal(r.reason, null, where);
    assert.ok(r.warning, where);
    assert.equal(wipe(h, where, { verdict, allowYours: false }).status, 'skipped');
    assert.ok(has(`${where}/x`));
    assert.equal(wipe(h, where, { verdict }).status, 'trashed', where);
  }
});

test('a photo library can be removed only with the extra yes, and is marked risky with a warning', () => {
  const { h, put, has } = home();
  put('Pictures/Photos Library.photoslibrary/database');
  const item = scan({ home: h }).items.find((i) => i.where === 'Pictures/Photos Library.photoslibrary');
  assert.equal(item.removable, true);
  const look = clean([item.id], { home: h, busy: idle, practice: true }).results[0];
  assert.equal(look.risky, true);
  assert.match(look.warning, /whole .*library/);
  assert.equal(clean([item.id], { home: h, busy: idle }).results[0].status, 'skipped');
  assert.ok(has('Pictures/Photos Library.photoslibrary/database'));
  assert.equal(clean([item.id], { home: h, busy: idle, allowYours: true }).results[0].status, 'trashed');
});

test('a refusal caused by another owner asks for the administrator; others do not', () => {
  const { h, put } = home();
  put('.npm/_cacache/locked/a');
  const locked = path.join(h, '.npm/_cacache/locked');
  const id = byTitle(scan({ home: h }), '.npm/_cacache').id;
  fs.chmodSync(locked, 0o500);
  const mine = clean([id], { home: h, busy: idle }).results[0];
  const theirs = clean([id], { home: h, busy: idle, uid: 99999 }).results[0];
  const paths = locate([id, 'nope'], { home: h });
  fs.chmodSync(locked, 0o700);
  assert.ok(!mine.needsAdmin);
  assert.equal(theirs.needsAdmin, true);
  assert.deepEqual(paths, [path.join(h, '.npm/_cacache')]);
});
