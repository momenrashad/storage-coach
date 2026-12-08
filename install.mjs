#!/usr/bin/env node
// Copies Storage Coach into the assistant's skills folder, so typing /storage-coach works.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILES = ['SKILL.md', 'core.mjs', 'server.mjs', 'page.html', 'install.mjs',
  ...['hero.webp', 'serif.woff2', 'sans.woff2', 'sans-bold.woff2', 'FONTS-LICENSE.txt'].map((f) => `assets/${f}`)];
const from = path.dirname(fileURLToPath(import.meta.url));
const dest = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'skills', 'storage-coach');

function stop(message) {
  console.error(message);
  process.exit(1);
}

// Only a real folder that holds our own skill may be replaced or removed.
const there = fs.lstatSync(dest, { throwIfNoEntry: false });
const ours = () => {
  if (!there.isDirectory()) return false;
  try { return /^name: storage-coach$/m.test(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8')); } catch { return false; }
};
if (there && !ours()) stop(`${dest} already exists and was not made by this installer. Nothing changed.`);

if (process.argv.includes('--uninstall')) {
  for (const file of FILES) fs.rmSync(path.join(dest, file), { force: true });
  for (const dir of [path.join(dest, 'assets'), dest]) if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  console.log('Storage Coach removed.');
} else {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 18 || (major === 18 && minor < 15)) stop('Storage Coach needs Node 18.15 or newer.');
  if (from === dest) stop('Already installed here.');
  fs.mkdirSync(path.join(dest, 'assets'), { recursive: true });
  for (const file of FILES) fs.copyFileSync(path.join(from, file), path.join(dest, file));
  console.log('Installed. Open a new Claude Code session and type: /storage-coach');
  if (process.platform !== 'darwin') console.log('Note: the page itself supports macOS only for now.');
}
