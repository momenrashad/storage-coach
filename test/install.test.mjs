import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../install.mjs', import.meta.url));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'coach-i-'));
const run = (dir, ...args) => spawnSync(process.execPath, [script, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, encoding: 'utf8' });

test('install gives a working copy, can be repeated, and can be removed', () => {
  const dir = temp();
  const dest = path.join(dir, 'skills/storage-coach');
  assert.equal(run(dir).status, 0);
  const again = run(dir);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /\/storage-coach/);
  assert.deepEqual(fs.readdirSync(dest).sort(), ['SKILL.md', 'assets', 'core.mjs', 'install.mjs', 'page.html', 'server.mjs']);
  assert.ok(fs.existsSync(path.join(dest, 'assets/hero.webp')));
  assert.match(spawnSync(process.execPath, [path.join(dest, 'server.mjs')], { encoding: 'utf8' }).stdout, /usage/);
  assert.equal(run(dir, '--uninstall').status, 0);
  assert.ok(!fs.existsSync(dest));
});

test('install and uninstall never touch someone else\'s folder of the same name', () => {
  const dir = temp();
  const dest = path.join(dir, 'skills/storage-coach');
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'mine.txt'), 'keep');
  assert.notEqual(run(dir).status, 0);
  assert.notEqual(run(dir, '--uninstall').status, 0);
  assert.deepEqual(fs.readdirSync(dest), ['mine.txt']);
});
