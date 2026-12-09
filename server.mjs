#!/usr/bin/env node
// Local page server. Bound to this computer only; every request needs the secret token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { scan, clean, busyNow, investigate, review, locate } from './core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The only files, besides the page itself, that the server will hand out.
const ASSETS = { 'hero.webp': 'image/webp', 'serif.woff2': 'font/woff2', 'sans.woff2': 'font/woff2', 'sans-bold.woff2': 'font/woff2' };
const threadsFile = (session) => path.join(session, 'threads.json');
const readThreads = (session) => { try { return JSON.parse(fs.readFileSync(threadsFile(session), 'utf8')); } catch { return {}; } };

function say(session, id, who, text) {
  const threads = readThreads(session);
  (threads[id] ||= []).push({ who, text });
  fs.writeFileSync(threadsFile(session), JSON.stringify(threads));
}

export function answer({ session, id, text }) {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error('bad item id');
  say(session, id, 'assistant', text);
}

export function reply({ session, text }) {
  if (!text) throw new Error('empty reply');
  say(session, 'chat', 'assistant', text);
}

// Folder names are chosen by whoever made the file: no hidden or line-breaking characters, and not too long.
const plain = (s) => String(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').slice(0, 300);

// Pop-ups drawn by macOS itself. Only a person at the Mac can answer them, and no password ever reaches this program.
// Values are handed over as arguments, never written into the script, so a file name cannot become a command.
export const SCRIPTS = {
  confirm: String.raw`on run argv
  try
    set r to display dialog (item 1 of argv) with title "Storage Coach" buttons {"Cancel", "Move to Trash"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 120
    if gave up of r then return "no"
    return "yes"
  on error
    return "no"
  end try
end run`,
  // The administrator only hands ownership back to you; removing is still done without extra rights.
  // Links are not followed, and files with a second name elsewhere (hard links) are left alone.
  own: String.raw`on run argv
  set me_id to item 1 of argv
  set cmd to ""
  repeat with i from 2 to count of argv
    set cmd to cmd & "/usr/bin/find " & quoted form of (item i of argv) & " -xdev \\( -type d -o -links 1 \\) ! -user " & quoted form of me_id & " -exec /usr/sbin/chown -h " & quoted form of me_id & " {} + ; "
  end repeat
  do shell script cmd with prompt "Storage Coach needs your administrator password to take back files you approved for removal." with administrator privileges
end run`,
};
const osascript = (script, args) =>
  new Promise((done) => execFile('/usr/bin/osascript', ['-e', script, ...args], { encoding: 'utf8' }, (error, stdout) => done({ ok: !error, out: String(stdout).trim() })));
const askMac = async (text) => (await osascript(SCRIPTS.confirm, [text])).out === 'yes';
const adminMac = async (paths) => (await osascript(SCRIPTS.own, [String(process.getuid()), ...paths])).ok;

const investigationFile = (session) => path.join(session, 'investigation.json');
const readInvestigation = (session) => { try { return JSON.parse(fs.readFileSync(investigationFile(session), 'utf8')); } catch { return null; } };
const writeInvestigation = (session, data) => fs.writeFileSync(investigationFile(session), JSON.stringify(data), { mode: 0o600 });

// What the helpers say is shown as advice only, and only for folders this program measured.
export function findings({ session, list }) {
  const current = readInvestigation(session);
  if (!current || !Array.isArray(list)) throw new Error('no investigation to report on');
  const known = new Set(current.areas.flatMap((a) => a.entries.map((e) => e.where)));
  for (const f of list) {
    if (!known.has(f?.where)) continue;
    current.findings[f.where] = {
      what: plain(f.what || ''),
      advice: plain(f.advice || ''),
      verdict: ['keep', 'check', 'removable'].includes(f.verdict) ? f.verdict : 'check',
    };
  }
  writeInvestigation(session, { ...current, status: 'done' });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(n / 1e6))} MB`);

function reportHtml(r) {
  const rows = r.results
    .map((x) => `<tr><td>${esc(x.title)}<br><small>${esc(x.where || '')}</small></td><td>${esc(x.status)}</td><td>${esc(x.note)}</td></tr>`)
    .join('');
  return `<!doctype html><meta charset="utf-8"><title>Storage report</title>
<style>body{font:16px/1.5 system-ui;max-width:720px;margin:40px auto;padding:0 16px}table{width:100%;border-collapse:collapse}td{border-top:1px solid #ddd;padding:8px;vertical-align:top;overflow-wrap:anywhere}</style>
<h1>Storage report</h1><p>${esc(new Date(r.at).toLocaleString())}</p>
<p><b>Free before:</b> ${gb(r.freeBefore)}<br><b>Free after:</b> ${gb(r.freeAfter)}<br><b>Measured gain:</b> ${gb(r.freeAfter - r.freeBefore)}</p>
<p><small>Measured on the whole disk, so other activity can move it. Items in the Trash free space only after you empty it.</small></p>
<table>${rows}</table>`;
}

export async function start({ home = os.homedir(), session, port = 0, busy = busyNow, emit, apps, minBytes, ask = askMac, admin = adminMac, openFolder = (dir) => spawn('open', [dir], { stdio: 'ignore' }) }) {
  fs.mkdirSync(session, { recursive: true, mode: 0o700 });
  // The file lets the assistant stop and restart its watch without stopping the page.
  emit ||= (e) => {
    fs.appendFileSync(path.join(session, 'events.jsonl'), JSON.stringify(e) + '\n', { mode: 0o600 });
    console.log(JSON.stringify(e));
  };
  const token = crypto.randomBytes(16).toString('hex');
  let latest;
  // Which investigated entries may be ticked. Checking git can be slow, so each answer is kept until the next clean.
  const judged = new Map();
  const investigation = () => {
    const data = readInvestigation(session);
    for (const entry of data?.areas.flatMap((a) => a.entries) || []) {
      const f = data.findings[entry.where];
      if (!f) continue;
      const key = `${f.verdict}\n${entry.where}`;
      if (!judged.has(key)) judged.set(key, review({ where: entry.where, verdict: f.verdict }, { home, apps }));
      const r = judged.get(key);
      Object.assign(entry, { id: r.id, selectable: !r.reason, reason: r.reason, warning: r.warning });
    }
    return data;
  };
  const foundList = () => {
    const data = readInvestigation(session);
    return Object.entries(data?.findings || {}).map(([where, f]) => ({ where, verdict: f.verdict }));
  };
  let report = null;
  const historyFile = path.join(home, '.storage-coach', 'history.json');
  let history = [];
  try { history = JSON.parse(fs.readFileSync(historyFile, 'utf8')).filter((p) => p.at && p.free > 0); } catch { /* first run */ }
  // Saved so the assistant can answer chat questions from the same numbers the page shows.
  const rescan = () => {
    latest = scan({ home });
    fs.writeFileSync(path.join(session, 'scan.json'), JSON.stringify(latest), { mode: 0o600 });
    history = [...history, { at: latest.scannedAt, free: latest.disk.free }].slice(-100);
    fs.mkdirSync(path.dirname(historyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(historyFile, JSON.stringify(history));
  };
  rescan();
  const removedFile = path.join(home, '.storage-coach', 'removed.json');
  let removed = [];
  try { removed = JSON.parse(fs.readFileSync(removedFile, 'utf8')); } catch { /* nothing removed yet */ }
  let working = false; // one removal at a time, also while a Mac pop-up is open

  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'content-type': Buffer.isBuffer(body) ? type : `${type}; charset=utf-8`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      const url = new URL(req.url, 'http://x');
      const own = `127.0.0.1:${server.address().port}`;
      const given = req.method === 'GET' ? url.searchParams.get('t') : req.headers['x-token'];
      if (req.headers.host !== own || given !== token) return send(403, { error: 'not allowed' });
      if (req.headers.origin && req.headers.origin !== `http://${own}`) return send(403, { error: 'not allowed' });
      const state = () => ({ ...latest, threads: readThreads(session), investigation: investigation(), hasReport: !!report, history, removed: removed.slice(0, 30) });

      if (req.method === 'GET') {
        if (url.pathname === '/') return send(200, fs.readFileSync(path.join(here, 'page.html'), 'utf8').replaceAll('__TOKEN__', token), 'text/html');
        const asset = url.pathname.startsWith('/assets/') ? url.pathname.slice('/assets/'.length) : '';
        if (Object.hasOwn(ASSETS, asset)) return send(200, fs.readFileSync(path.join(here, 'assets', asset)), ASSETS[asset]);
        if (url.pathname === '/state') return send(200, state());
        if (url.pathname === '/report' && report) return send(200, report, 'text/html');
        return send(404, { error: 'not found' });
      }

      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 64_000) return send(413, { error: 'too large' });
      }
      const body = JSON.parse(raw || '{}');

      if (url.pathname === '/rescan') {
        rescan();
        return send(200, state());
      }
      if (url.pathname === '/investigate') {
        if (readInvestigation(session)?.status !== 'working') {
          writeInvestigation(session, { status: 'working', areas: investigate({ home, apps, minBytes }), findings: {} });
          emit({ type: 'investigate', session });
        }
        return send(200, state());
      }
      if (url.pathname === '/chat') {
        const message = String(body.message || '').trim().slice(0, 2000);
        if (!message) return send(400, { error: 'empty message' });
        say(session, 'chat', 'you', message);
        emit({ type: 'chat', message, session });
        return send(200, state());
      }
      if (url.pathname === '/ask') {
        const entry = investigation()?.areas.flatMap((a) => a.entries).find((e) => e.id && e.id === body.id);
        const item = latest.items.find((i) => i.id === body.id) || (entry && { id: entry.id, where: entry.where, tier: 'investigated', bytes: entry.bytes });
        const question = String(body.question || '').trim().slice(0, 500);
        if (!item || !question) return send(400, { error: 'item and question needed' });
        say(session, item.id, 'you', question);
        emit({ type: 'question', id: item.id, where: plain(item.where), tier: item.tier, bytes: item.bytes, question, session });
        return send(200, state());
      }
      if (url.pathname === '/clean') {
        const practice = body.practice === true;
        if (!Array.isArray(body.ids) || !body.ids.length) return send(400, { error: 'pick at least one item' });
        if (!practice && body.confirm !== true) return send(400, { error: 'confirmation needed' });
        const ids = body.ids.map(String);
        const options = { home, busy, found: foundList(), apps };
        if (practice) return send(200, clean(ids, { ...options, practice: true }));
        if (working) return send(409, { error: 'Already working. Answer the Mac pop-up first.' });
        working = true;
        try {
          // Anything that may be the only copy needs a click in a pop-up that macOS draws.
          const risky = clean(ids, { ...options, practice: true }).results.filter((x) => x.risky && x.status.startsWith('would'));
          const allowYours = risky.length > 0 && (await ask(
            `Move ${risky.length} item(s) to the Trash?\n\n${risky.slice(0, 12).map((x) => `\u2022 ${plain(x.title)} (${plain(x.where)})`).join('\n')}${risky.length > 12 ? '\n\u2026' : ''}`));
          const result = clean(ids, { ...options, allowYours });
          const gone = result.results.filter((x) => ['removed', 'partly-removed', 'trashed'].includes(x.status));
          if (gone.length) {
            removed = [...gone.map((x) => ({ at: result.at, title: x.title, where: x.where, bytes: x.bytes, status: x.status })), ...removed].slice(0, 200);
            fs.writeFileSync(removedFile, JSON.stringify(removed), { mode: 0o600 });
          }
          report = reportHtml(result);
          fs.writeFileSync(path.join(session, 'report.html'), report);
          judged.clear();
          rescan();
          emit({ type: 'cleaned', freeBefore: result.freeBefore, freeAfter: result.freeAfter, session });
          return send(200, result);
        } finally {
          working = false;
        }
      }
      if (url.pathname === '/admin') {
        if (body.confirm !== true || !Array.isArray(body.ids)) return send(400, { error: 'confirmation needed' });
        const paths = locate(body.ids.map(String), { home, found: foundList(), apps });
        if (!paths.length) return send(400, { error: 'nothing to unlock' });
        return send(200, { ok: await admin(paths) });
      }
      if (url.pathname === '/open-trash') {
        openFolder(path.join(home, '.Trash'));
        return send(200, { ok: true });
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(500, { error: e.message });
    }
  });

  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  const actual = server.address().port;
  return {
    port: actual,
    token,
    url: `http://127.0.0.1:${actual}/?t=${token}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

async function main([command, ...args]) {
  const flag = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
  // Free text never goes through the shell, where it could be run as a command.
  const fromFile = () => {
    if (!flag('text-file')) throw new Error('--text-file <path> is required');
    return fs.readFileSync(flag('text-file'), 'utf8').trim();
  };
  if (command === 'serve') {
    if (process.platform !== 'darwin') throw new Error('Storage Coach supports macOS only for now.');
    const session = flag('session') || fs.mkdtempSync(path.join(os.tmpdir(), 'storage-coach-'));
    console.error('Scanning, this can take a few minutes...');
    const app = await start({ session });
    console.log(JSON.stringify({ type: 'ready', url: app.url, session }));
    if (args.includes('--open')) spawn('open', [app.url], { stdio: 'ignore' });
  } else if (command === 'answer') {
    answer({ session: flag('session'), id: flag('id'), text: fromFile() });
    console.log('ok');
  } else if (command === 'findings') {
    findings({ session: flag('session'), list: JSON.parse(fromFile()) });
    console.log('ok');
  } else if (command === 'reply') {
    reply({ session: flag('session'), text: fromFile() });
    console.log('ok');
  } else {
    console.log('usage: server.mjs serve [--open] | answer --session <dir> --id <id> --text-file <path> | reply --session <dir> --text-file <path> | findings --session <dir> --text-file <json>');
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
