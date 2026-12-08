#!/usr/bin/env node
// tb (Team Brain): keeps a shared Git "brain" in sync between teammates and their AI clients
// (Claude Code, Codex, Antigravity, Cursor, Copilot, ...). One file, no dependencies, Node 18+.
//   Inside a brain:  node .brain/tb.mjs <command>     (run `help` for the list)
//   From the kit:    node cli/tb.mjs new <name> --me <Name>
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const VERSION = '0.3.1';
const KIT_REPO = 'https://github.com/ekodem/claude-workspace';
const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const BRAIN = path.basename(HERE) === '.brain' ? path.dirname(HERE) : null; // brain mode
const KIT = BRAIN ? null : path.dirname(HERE);                              // kit mode (cli/ -> repo root)
const CTX_LIMIT = 9000; // Claude Code caps hook context at 10,000 chars; Codex ~2,500 tokens by default
const CLIENTS = { claude: ['Claude Code', 'Claude'], codex: ['Codex', 'Codex'], antigravity: ['Antigravity', 'Agent'], cursor: ['Cursor', 'Agent'], copilot: ['Copilot', 'Copilot'], other: ['AI', 'AI'] };
const SECRET_RES = [
  /\bsk-ant-[A-Za-z0-9_-]{20,}/, /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bxox[abpr]-[A-Za-z0-9-]{10,}/, /\bAIza[0-9A-Za-z_-]{35}\b/,
  /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/, /hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]{10,}/,
];

// ------------------------------------------------------------------------------------------- helpers
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
const at = (...p) => path.join(BRAIN, ...p);
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const clip = (s, n = CTX_LIMIT) => (s.length > n ? s.slice(0, n - 60) + '\n...(cut; run `tb catchup` for the full view)' : s);
const die = (msg) => { console.error('tb: ' + msg); process.exit(1); };

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: opts.cwd || BRAIN || process.cwd(), encoding: 'utf8', timeout: opts.timeout || 60000,
    windowsHide: true, maxBuffer: 256 * 1024 * 1024, input: opts.input });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: ((r.stderr || '') + (r.error ? ' ' + r.error.message : '')).trim() };
}
const git = (args, opts) => run('git', ['-c', 'core.longpaths=true', '-c', 'core.quotepath=false', ...args], opts);
function gh(args, opts) {
  let r = run('gh', args, opts);
  if (!r.ok && /ENOENT/.test(r.err) && process.platform === 'win32') r = run('C:\\Program Files\\GitHub CLI\\gh.exe', args, opts);
  return r;
}

function args(argv) { // tiny parser: positionals + --flag value / --flag
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v !== undefined && !v.startsWith('--')) { o[k] = v; i++; } else o[k] = true; }
    else o._.push(a);
  }
  return o;
}

// ------------------------------------------------------------------------------------------- identity
const me = () => git(['config', 'user.name']).out || null;
const meSlug = () => slug(me());
const branch = () => git(['rev-parse', '--abbrev-ref', 'HEAD']).out || 'main';
const hasRemote = () => !!git(['remote']).out;
function config() { try { return JSON.parse(read(at('.brain', 'config.json'))); } catch { return {}; } }
function displayName(s) { // members/<slug>.md first heading, else the slug
  const m = read(at('members', s + '.md')).match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : s;
}
function localState(patch) { // per-PC state, never committed (.brain/.local is gitignored)
  const p = at('.brain', '.local', `state-${meSlug()}.json`);
  let s = {}; try { s = JSON.parse(read(p)); } catch {}
  if (patch) { s = { ...s, ...patch }; write(p, JSON.stringify(s, null, 2)); }
  return s;
}

// ------------------------------------------------------------------------------------------- sync
function pull() { // returns '' or a warning; news is computed separately (newsSinceLastSeen)
  if (!hasRemote()) return '';
  const br = branch();
  if (!git(['fetch', '-q', 'origin', br], { timeout: 25000 }).ok) return 'WARNING: could not reach the shared repo to check for team updates (offline?).';
  const head = git(['rev-parse', 'HEAD']).out, remote = git(['rev-parse', `origin/${br}`]).out;
  if (!remote || head === remote || git(['merge-base', '--is-ancestor', `origin/${br}`, 'HEAD']).ok) return '';
  if (!git(['pull', '-q', '--rebase', '--autostash', 'origin', br], { timeout: 90000 }).ok) {
    git(['rebase', '--abort']);
    return 'WARNING: could not merge the team\'s latest changes automatically (both sides edited the same lines). Run `git pull --rebase`, keep BOTH sides, then `tb sync`.';
  }
  return '';
}

function scanStaged() { // [ [file, pattern], ... ] for added lines that look like secrets
  const d = git(['diff', '--cached', '-U0', '--no-color', '--no-ext-diff']).out;
  const hits = new Map(); let file = null;
  for (const line of d.split('\n')) {
    if (line.startsWith('+++ ')) file = line.startsWith('+++ b/') ? line.slice(6) : null;
    else if (file && line.startsWith('+') && !hits.has(file)) for (const re of SECRET_RES) if (re.test(line)) { hits.set(file, re.source.slice(0, 30)); break; }
  }
  return [...hits.entries()];
}

function areas(files) {
  const c = new Map();
  for (const f of files) { const p = f.split('/'); const k = p[0] === 'projects' && p[1] ? `projects/${p[1]}` : p[0]; c.set(k, (c.get(k) || 0) + 1); }
  return [...c.entries()].map(([k, n]) => (n > 1 ? `${k} (${n})` : k)).join(', ');
}

function describeStaged(files) { // human summary of a commit: newest feed title, claims, messages
  let file = null; const titles = []; let claimed = null; const msgTo = new Set();
  for (const line of git(['diff', '--cached', '-U0', '--no-color', '--', 'feed', 'claims.md', 'inbox']).out.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; continue; }
    if (!file || !line.startsWith('+')) continue;
    const t = line.slice(1);
    if (file.startsWith('feed/')) { const m = t.match(/^##\s+\d{4}-\d\d-\d\d(?: \d\d:\d\d)?\s*·\s*(.+)$/); if (m) titles.push(m[1].trim()); }
    else if (file === 'claims.md') { const m = t.match(CLAIM_RE); if (m) claimed = m[2]; }
    else if (file.startsWith('inbox/') && /^- \[ \] /.test(t)) msgTo.add(file.slice(6, -3));
  }
  const parts = [];
  if (titles.length) parts.push(titles[0] + (titles.length > 1 ? ` (+${titles.length - 1} more)` : ''));
  if (claimed) parts.push(`claimed "${claimed}"`);
  if (msgTo.size) parts.push(`messaged ${[...msgTo].join(', ')}`);
  if (!parts.length) parts.push(`updated ${areas(files)}`);
  return parts.join('; ').slice(0, 150);
}

function push() { // commit everything (minus secrets) and upload; returns { pushed, warnings }
  const warnings = [];
  if (git(['status', '--porcelain']).out) {
    git(['add', '-A']);
    for (const [f, why] of scanStaged()) { git(['reset', '-q', '--', f]); warnings.push(`NOT uploaded ${f}: it looks like it contains a secret (${why}...). Remove the secret, then sync again.`); }
    const staged = git(['diff', '--cached', '--name-only']).out.split('\n').filter(Boolean);
    if (staged.length) {
      const c = git(['commit', '-q', '-m', `${me() || 'someone'}: ${describeStaged(staged)}`, '-m', `[${areas(staged)}] ${stamp()}`]);
      if (!c.ok) warnings.push('commit failed: ' + c.err.split('\n')[0]);
    }
  }
  if (!hasRemote()) return { pushed: false, warnings };
  const br = branch();
  const ahead = git(['rev-list', '--count', `origin/${br}..HEAD`]);
  if (ahead.ok && ahead.out === '0') return { pushed: false, warnings };
  for (let i = 0; i < 3; i++) {
    if (git(['push', '-q', '-u', 'origin', br], { timeout: 90000 }).ok) return { pushed: true, warnings };
    if (!git(['pull', '-q', '--rebase', '--autostash', 'origin', br], { timeout: 90000 }).ok) { git(['rebase', '--abort']); break; }
  }
  warnings.push('could not upload to the shared repo (offline or a conflict). Run `tb sync`.');
  return { pushed: false, warnings };
}

// What teammates changed since this person's AI was last told (commits by others only).
function newsSinceLastSeen() {
  const head = git(['rev-parse', 'HEAD']).out; if (!head) return '';
  const st = localState();
  const last = st.lastSeen && git(['cat-file', '-e', st.lastSeen + '^{commit}']).ok ? st.lastSeen : null;
  localState({ lastSeen: head });
  if (!last || last === head) return '';
  const mine = me();
  const commits = git(['log', '--format=%H\x1f%an\x1f%ad\x1f%s', '--date=format:%Y-%m-%d %H:%M', `${last}..${head}`]).out
    .split('\n').filter(Boolean).map((l) => l.split('\x1f')).filter(([, an]) => an !== mine);
  if (!commits.length) return '';
  const added = [], chats = new Set(), files = new Set();
  for (const [sha] of commits.slice(0, 40)) {
    let file = null;
    for (const line of git(['show', '--format=', '-U0', '--no-color', sha]).out.split('\n')) {
      if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; if (file) files.add(file); if (file && file.startsWith('chats/')) chats.add(file); }
      else if (file && file.endsWith('.md') && !file.startsWith('chats/') && line.startsWith('+') && line.length > 1 && added.length < 70
        && !/^\+# |newest first|^\+<!--/.test(line))
        added.push(`${file}: ${line.slice(1).trim().slice(0, 220)}`);
    }
  }
  let s = `TEAM BRAIN UPDATE: ${commits.length} new change(s) from your team since your AI last looked.\n`;
  s += commits.slice(0, 15).map(([, an, ad, sub]) => `- ${an}, ${ad}: ${sub.startsWith(an + ': ') ? sub.slice(an.length + 2) : sub}`).join('\n');
  if (added.length) s += `\n\nNew lines in shared notes:\n${added.join('\n')}`;
  if (chats.size) s += `\n\nNew/updated chats (read them if relevant): ${[...chats].slice(0, 10).join(', ')}`;
  const other = [...files].filter((f) => !f.endsWith('.md'));
  if (other.length) s += `\n\nOther files changed: ${other.slice(0, 15).join(', ')}${other.length > 15 ? ' ...' : ''}`;
  s += '\n\nTell your user briefly what changed. Don\'t redo or overwrite teammates\' work; respect their claims.';
  return s;
}

// ------------------------------------------------------------------------------------------- notes
function feedEntries() {
  const dir = at('feed'); if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const who = displayName(f.slice(0, -3));
    for (const m of read(path.join(dir, f)).matchAll(/^##\s+(\d{4}-\d\d-\d\d(?: \d\d:\d\d)?)\s*[·:-]\s*(.+)$/gm)) out.push({ when: m[1], who, title: m[2].trim() });
  }
  // Newest first. Entries without a time keep their order in the feed (which is newest first already).
  return out.sort((a, b) => {
    const da = a.when.slice(0, 10), db = b.when.slice(0, 10);
    if (da !== db) return da < db ? 1 : -1;
    if (a.when.length > 10 && b.when.length > 10 && a.when !== b.when) return a.when < b.when ? 1 : -1;
    return 0;
  });
}

const CLAIM_RE = /^- \*\*(.+?)\*\* · (.+) · until (\d{4}-\d\d-\d\d \d\d:\d\d)\s*$/;
function claims({ prune = false } = {}) {
  const p = at('claims.md'); const text = read(p); const now = stamp();
  const list = []; const keep = [];
  for (const line of text.split('\n')) {
    const m = line.match(CLAIM_RE);
    if (m) { const c = { who: m[1], what: m[2], until: m[3], line }; if (c.until > now) { list.push(c); keep.push(line); } }
    else keep.push(line);
  }
  if (prune && keep.join('\n') !== text) write(p, keep.join('\n'));
  return list;
}
function claimsHeader() { return '# Claims\n\nWho is working on what right now. Claims expire on their own (`tb claim`, `tb release`).\n\n'; }

function inbox(person) { return read(at('inbox', person + '.md')).split('\n').filter((l) => l.startsWith('- [ ] ')); }

function brief(client) {
  const cfg = config(); const name = me() || '(unknown: run `tb setup --name <Name>`)';
  let s = `TEAM BRAIN "${cfg.name || path.basename(BRAIN)}" synced ${stamp()}. You are working for ${name} via ${CLIENTS[client]?.[0] || client}. Rules: AGENTS.md. Tool: node .brain/tb.mjs <command>.\n`;
  const cl = claims();
  s += `\nActive claims: ${cl.length ? '\n' + cl.map((c) => `- ${c.who}: ${c.what} (until ${c.until})`).join('\n') : 'none'}`;
  const ib = me() ? inbox(meSlug()) : [];
  s += `\n\nYour inbox: ${ib.length ? '\n' + ib.slice(0, 10).join('\n') + '\n(Tell the user; mark handled with `tb inbox --done`.)' : 'empty'}`;
  const fe = feedEntries().slice(0, 10);
  s += `\n\nLatest team activity:${fe.length ? '\n' + fe.map((e) => `- ${e.when} · ${e.who} · ${e.title}`).join('\n') : ' none yet'}`;
  const pr = fs.existsSync(at('projects')) ? fs.readdirSync(at('projects')).filter((d) => fs.statSync(at('projects', d)).isDirectory()) : [];
  s += `\n\nProjects: ${pr.length ? pr.join(', ') + ' (read projects/<name>/README.md before working on one)' : 'none yet (`tb project new <name>`)'}`;
  return s;
}

function prependEntry(file, header, entry) { // keep a header block, newest entries first
  const text = read(file) || header;
  const i = text.search(/^(## |- \[)/m);
  write(file, i < 0 ? text.replace(/\s*$/, '\n\n') + entry : text.slice(0, i) + entry + text.slice(i));
}

// ------------------------------------------------------------------------------------------- chats
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && ['text', 'input_text', 'output_text'].includes(b.type) && typeof b.text === 'string').map((b) => b.text).join('\n');
}
function cleanUser(t) {
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!t || t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('Caveat:')) return '';
  return t;
}
function saveChat(transcript, client, sessionId) {
  if (!BRAIN || !transcript || !fs.existsSync(transcript) || !me()) return null;
  const msgs = []; let first = null, priv = false;
  for (const line of read(transcript).split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain || o.isMeta) continue;
    const m = o.message?.role ? o.message : o.payload?.role ? o.payload : o.role ? o : null;
    if (!m || (o.payload && o.payload.type && o.payload.type !== 'message')) continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    let t = textOf(m.content).trim();
    if (m.role === 'user') t = cleanUser(t);
    if (!t) continue;
    if (m.role === 'user' && /(^|\s)#private\b/i.test(t)) priv = true;
    const when = o.timestamp || o.payload?.timestamp; if (!first && when) first = new Date(when);
    const last = msgs[msgs.length - 1];
    if (last && last.role === m.role && m.role === 'assistant') last.text += '\n\n' + t; else msgs.push({ role: m.role, text: t });
  }
  const id = String(sessionId || path.basename(transcript).replace(/\.\w+$/, '')).slice(0, 8);
  const dir = at('chats', meSlug());
  const existing = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.endsWith(`-${id}.md`)) : null;
  if (priv) { if (existing) fs.rmSync(path.join(dir, existing)); return 'private'; }
  if (!msgs.some((x) => x.role === 'user')) return null;
  const [client1, aiName] = CLIENTS[client] || CLIENTS.other;
  const title = msgs.find((x) => x.role === 'user').text.split('\n')[0].replace(/[#*`[\]]/g, '').slice(0, 80);
  const d = first || new Date();
  const fname = existing || `${stamp(d).slice(0, 10)}-${id}.md`;
  const who = me();
  let md = `---\ntype: chat\nperson: ${who}\nclient: ${client1}\nsession: ${sessionId || id}\nstarted: ${stamp(d)}\nupdated: ${stamp()}\n---\n\n# ${title}\n\n`;
  md += `_${who} with ${client1}. Saved automatically by Team Brain; add #private to a message to keep a chat out._\n\n`;
  for (const x of msgs) md += `**${x.role === 'user' ? who : aiName}:**\n${x.text}\n\n---\n\n`;
  write(path.join(dir, fname), md);
  return fname;
}

// ------------------------------------------------------------------------------------------- hooks
function stdinJson() {
  if (process.stdin.isTTY) return {};
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}
function emit(obj) { if (obj && Object.keys(obj).length) process.stdout.write(JSON.stringify(obj)); }

function hook(client, event) {
  const input = stdinJson();
  const Event = { 'session-start': 'SessionStart', prompt: 'UserPromptSubmit' }[event];
  if (!me()) {
    if (Event) emit({ hookSpecificOutput: { hookEventName: Event, additionalContext: 'TEAM BRAIN: this PC has no name set, so work can\'t be signed. Ask the user their name, then run: node .brain/tb.mjs setup --name "<Name>"' } });
    return;
  }
  if (event === 'session-start') {
    const warn = pull(); claims({ prune: true });
    const news = newsSinceLastSeen();
    const ctx = [warn, news, brief(client)].filter(Boolean).join('\n\n');
    if (client === 'antigravity') emit({ injectSteps: [{ systemMessage: { systemMessage: clip(ctx) } }] }); // Antigravity's own format
    else emit({ ...(client === 'claude' ? { systemMessage: 'Team brain synced.' } : {}), hookSpecificOutput: { hookEventName: Event, additionalContext: clip(ctx) } });
  } else if (event === 'prompt') {
    const warn = pull(); const news = newsSinceLastSeen();
    const ctx = [warn, news].filter(Boolean).join('\n\n');
    if (ctx) emit({ ...(client === 'claude' ? { systemMessage: 'Team brain: new updates from your team.' } : {}), hookSpecificOutput: { hookEventName: Event, additionalContext: clip(ctx) } });
  } else if (event === 'stop') {
    if (input.transcript_path && config().chats !== false) saveChat(input.transcript_path, client, input.session_id);
    const r = push();
    const msg = [r.pushed ? 'Team brain: uploaded your changes.' : '', ...r.warnings.map((w) => 'Team brain: ' + w)].filter(Boolean).join(' ');
    if (msg && client !== 'antigravity') emit({ systemMessage: msg });
  } else if (event === 'session-end') {
    if (input.transcript_path && config().chats !== false) saveChat(input.transcript_path, client, input.session_id);
    spawn(process.execPath, [SELF, 'sync', '--quiet'], { cwd: BRAIN, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}

// ------------------------------------------------------------------------------------------- live watcher
// Runs in the background (Claude Code `asyncRewake` hook). Every --interval seconds it fetches; when a teammate has
// pushed something this PC hasn't seen, it prints a short note to stderr and exits 2, which wakes Claude even when idle.
// Only the newest watcher per person keeps running (lock file); each gives up after --lifetime seconds.
function cmdWatch(o) {
  if (!me() || !hasRemote()) return;
  const interval = Math.max(1, Number(o.interval) || 60) * 1000, end = Date.now() + (Number(o.lifetime) || 3300) * 1000;
  const lock = at('.brain', '.local', `watch-${meSlug()}.lock`), id = `${process.pid}-${Date.now()}`;
  write(lock, id);
  const mine = me(), br = branch(), nap = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < end) {
    Atomics.wait(nap, 0, 0, interval);
    if (read(lock) !== id) return; // a newer watcher took over
    if (!git(['fetch', '-q', 'origin', br], { timeout: 25000 }).ok) continue;
    const remote = git(['rev-parse', `origin/${br}`]).out;
    if (!remote || localState().watchNotified === remote) continue;
    const commits = git(['log', '--format=%an\x1f%s', `HEAD..origin/${br}`]).out.split('\n').filter(Boolean)
      .map((l) => l.split('\x1f')).filter(([an]) => an !== mine);
    if (!commits.length) continue;
    localState({ watchNotified: remote });
    const who = [...new Set(commits.map((c) => c[0]))].join(' and ');
    process.stderr.write(`TEAM BRAIN: ${who} just pushed ${commits.length} change(s) to the shared brain:\n`
      + commits.slice(0, 8).map(([an, s]) => `- ${an}: ${s.startsWith(an + ': ') ? s.slice(an.length + 2) : s}`).join('\n')
      + '\nRun `node .brain/tb.mjs catchup` to pull the details, then tell the user in a line or two.\n');
    process.exit(2);
  }
}

// `tb live on|off`: opt-in wake-ups for Claude Code, per person. Adds an asyncRewake Stop hook to
// .claude/settings.local.json (personal, never uploaded). Experimental: in Claude Code 2.1.x an asyncRewake hook on
// SessionStart or UserPromptSubmit BLOCKS the session, so the watcher is only ever attached to Stop.
function cmdLive(o) {
  const p = at('.claude', 'settings.local.json');
  let s = {}; try { s = JSON.parse(read(p) || '{}'); } catch { die('.claude/settings.local.json is not valid JSON; fix it first'); }
  s.hooks = s.hooks || {};
  for (const ev of Object.keys(s.hooks)) { s.hooks[ev] = s.hooks[ev].filter((g) => !(g.hooks || []).some((h) => /tb\.mjs"? watch/.test(h.command || ''))); if (!s.hooks[ev].length) delete s.hooks[ev]; }
  if (o._[1] === 'on') {
    (s.hooks.Stop = s.hooks.Stop || []).push({ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.brain/tb.mjs" watch', asyncRewake: true, timeout: 3600 }] });
    write(p, JSON.stringify(s, null, 2) + '\n');
    return console.log('Live wake-ups ON for you on this PC (experimental). After each Claude reply, a background watcher checks GitHub every minute\nand wakes Claude when a teammate pushes. If a Claude chat ever seems stuck after a reply, run: tb live off');
  }
  if (o._[1] === 'off') {
    if (!Object.keys(s.hooks).length) delete s.hooks;
    write(p, JSON.stringify(s, null, 2) + '\n');
    return console.log('Live wake-ups OFF. Team news still arrives before every message.');
  }
  die('usage: tb live on | tb live off');
}

// ------------------------------------------------------------------------------------------- alerts (Discord / Slack)
function originRepo() { const m = git(['remote', 'get-url', 'origin']).out.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/); return m ? m[1] : null; }
function alertBody(url, lines, title, link) {
  if (/hooks\.slack\.com/.test(url)) return { text: `*${title}*\n${lines.map((l) => l.replace(/\*\*/g, '*')).join('\n')}${link ? `\n<${link}|See changes>` : ''}` };
  const content = `**${title}**\n${lines.join('\n')}${link ? `\n<${link}>` : ''}`;
  return /discord(app)?\.com/.test(url) ? { username: 'Team Brain', content: content.slice(0, 1900) } : { text: content, content };
}
async function postAlert(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`webhook answered ${r.status}`);
}
async function cmdNotify(o) { // used by .github/workflows/team-brain-alerts.yml on every push
  const url = process.env.TEAM_BRAIN_WEBHOOK; if (!url) return console.log('TEAM_BRAIN_WEBHOOK not set; no alert sent.');
  let ev = {}; try { ev = JSON.parse(read(o.event || process.env.GITHUB_EVENT_PATH || '')); } catch {}
  const commits = (ev.commits || []).filter((c) => !/\[skip alerts\]/i.test(c.message || ''));
  if (!commits.length) return console.log('No commits to report.');
  const lines = commits.slice(-10).map((c) => { const an = c.author?.name || 'someone'; let s = (c.message || '').split('\n')[0]; if (s.startsWith(an + ': ')) s = s.slice(an.length + 2); return `- **${an}**: ${s}`; });
  if (commits.length > 10) lines.push(`- ...and ${commits.length - 10} more`);
  await postAlert(url, alertBody(url, lines, `Team Brain: ${config().name || ev.repository?.name || 'update'}`, ev.compare));
  console.log(`Alert sent (${commits.length} change(s)).`);
}
async function cmdAlerts(o) {
  const repo = originRepo(); if (!repo) die('this brain has no GitHub remote');
  if (o._[1] === 'set') {
    const url = o._[2]; if (!/^https:\/\//.test(url || '')) die('usage: tb alerts set <Discord or Slack webhook URL>');
    await postAlert(url, alertBody(url, [`- Alerts are on. Every change to this brain will be posted here.`], `Team Brain: ${config().name || repo}`));
    const r = gh(['secret', 'set', 'TEAM_BRAIN_WEBHOOK', '--body', url, '-R', repo]);
    if (!r.ok) die('test message sent, but saving the secret on GitHub failed: ' + r.err);
    return console.log(`Alerts on for ${repo}: test message sent. The webhook is stored as a GitHub secret, never in the brain.`);
  }
  if (o._[1] === 'off') { const r = gh(['secret', 'delete', 'TEAM_BRAIN_WEBHOOK', '-R', repo]); return console.log(r.ok ? 'Alerts off.' : 'Could not remove: ' + r.err); }
  die('usage: tb alerts set <webhook-url> | tb alerts off');
}

// ------------------------------------------------------------------------------------------- MCP server
// `tb mcp`: a stdio MCP server so any MCP client (Claude desktop chat, Cursor, Copilot, Antigravity, Codex...)
// can use the brain without a shell. Each tool runs the matching tb command.
const MCP_TOOLS = [
  ['brain_catchup', 'Pull the latest from the team brain and show team news, active claims, your inbox and recent activity. Call this first.', {}, [], () => ['catchup']],
  ['brain_log', 'Add an entry to your feed after you change something (one entry per change).', { title: 'What you did', project: 'Project folder name (optional)', details: 'Why, files, how tested, unfinished (optional)' }, ['title'],
    (a, c) => ['log', a.title, ...(a.project ? ['--project', a.project] : []), ...(a.details ? ['--details', a.details] : []), '--client', c]],
  ['brain_claim', 'Tell the team you are working on something, so nobody else edits it. Shows other active claims.', { what: 'What you are working on', hours: 'How long (default 2)' }, ['what'], (a) => ['claim', a.what, '--hours', String(a.hours || 2)]],
  ['brain_release', 'Drop your claims (all, or those matching "what").', { what: 'Optional text to match' }, [], (a) => ['release', ...(a.what ? [a.what] : [])]],
  ['brain_message', 'Leave a message in a teammate\'s inbox (their AI sees it at its next session).', { to: 'Person (see members/)', text: 'Message' }, ['to', 'text'], (a) => ['msg', a.to, a.text]],
  ['brain_inbox', 'Show your unread messages; set done=true to mark them all handled.', { done: 'true to mark all handled' }, [], (a) => ['inbox', ...(String(a.done) === 'true' ? ['--done'] : [])]],
  ['brain_search', 'Search notes, feeds, projects and saved chats.', { query: 'Text to find' }, ['query'], (a) => ['search', a.query]],
  ['brain_sync', 'Pull the latest and upload your changes.', {}, [], () => ['sync']],
];
function safePath(p) { const full = path.resolve(BRAIN, String(p || '')); return full.startsWith(BRAIN + path.sep) && !/[\\/]\.(git|brain)([\\/]|$)/.test(full.slice(BRAIN.length)) ? full : null; }
function cmdMcp(o) {
  const client = o.client || 'other';
  const tools = MCP_TOOLS.map(([name, description, props, required]) => ({ name, description,
    inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(props).map(([k, d]) => [k, { type: 'string', description: d }])), required } }));
  tools.push({ name: 'brain_read', description: 'Read a file in the brain (e.g. AGENTS.md, projects/x/README.md, chats/eko/...).', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Path inside the brain' } }, required: ['path'] } });
  tools.push({ name: 'brain_write', description: 'Create or replace a note in the brain (projects/, notes, your own feed). Uploads straight away. Never write secrets.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Path inside the brain, ending in .md' }, content: { type: 'string', description: 'Full Markdown content' } }, required: ['path', 'content'] } });
  const reply = (id, result, error) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');
  const call = (name, a) => {
    if (name === 'brain_read') { const p = safePath(a.path); if (!p || !fs.existsSync(p)) return ['Not found (path must be inside the brain).', true]; return [read(p).slice(0, 100000), false]; }
    if (name === 'brain_write') {
      const p = safePath(a.path); if (!p || !p.endsWith('.md')) return ['Path must be a .md file inside the brain.', true];
      if (SECRET_RES.some((re) => re.test(a.content || ''))) return ['Refused: the content looks like it contains a secret.', true];
      write(p, String(a.content || '')); push(); return [`Wrote ${path.relative(BRAIN, p).replace(/\\/g, '/')} and uploaded.`, false];
    }
    const t = MCP_TOOLS.find((x) => x[0] === name); if (!t) return [`Unknown tool ${name}`, true];
    const r = spawnSync(process.execPath, [SELF, ...t[4](a || {}, client)], { cwd: BRAIN, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    return [((r.stdout || '') + (r.stderr || '')).trim() || 'Done.', r.status !== 0];
  };
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined) continue; // notifications
      if (m.method === 'initialize') reply(m.id, { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'team-brain', version: VERSION }, instructions: 'Team Brain: shared memory for a team using different AIs. Call brain_catchup first, brain_claim before shared edits, brain_log after every change. Rules: brain_read AGENTS.md.' });
      else if (m.method === 'ping') reply(m.id, {});
      else if (m.method === 'tools/list') reply(m.id, { tools });
      else if (m.method === 'tools/call') { const [text, isError] = call(m.params?.name, m.params?.arguments || {}); reply(m.id, { content: [{ type: 'text', text }], isError }); }
      else reply(m.id, null, { code: -32601, message: `Method not found: ${m.method}` });
    }
  });
}

// ------------------------------------------------------------------------------------------- doctor
function cmdDoctor() {
  const rows = []; let bad = 0;
  const check = (good, ok, fix) => { rows.push(good ? `OK   ${ok}` : `FIX  ${fix}`); if (!good) bad++; };
  const major = Number(process.versions.node.split('.')[0]);
  check(major >= 18, `Node.js ${process.versions.node}`, `Node.js ${process.versions.node} is too old: install Node.js LTS (Windows: winget install OpenJS.NodeJS.LTS)`);
  const gv = git(['--version']); check(gv.ok, gv.out, 'Git not found: install Git (Windows: winget install Git.Git)');
  const name = me(); check(!!name, `signed in as ${name}`, 'no name on this PC: tb setup --name "<Your name>"');
  check(!!git(['config', 'user.email']).out, 'git email set', 'no git email: run tb setup --name "<Your name>" again');
  if (name) check(fs.existsSync(at('members', meSlug() + '.md')), `member page members/${meSlug()}.md`, `no member page: tb setup --name "${name}"`);
  if (process.platform === 'win32') check(git(['config', 'core.longpaths']).out === 'true', 'long file paths enabled', 'long paths off: git config core.longpaths true');
  if (!hasRemote()) check(false, '', 'no shared repo (origin) set: git remote add origin <url>, then tb sync');
  else {
    const ls = git(['ls-remote', '--heads', 'origin'], { timeout: 25000 });
    check(ls.ok, `shared repo reachable (${git(['remote', 'get-url', 'origin']).out})`, `can't reach the shared repo: sign in to GitHub (gh auth login, then gh auth setup-git) and check you accepted the invite. ${ls.err.split('\n')[0]}`);
    const ahead = git(['rev-list', '--count', `origin/${branch()}..HEAD`]);
    check(!ahead.ok || ahead.out === '0', 'nothing waiting to upload', `${ahead.out} change(s) not uploaded yet: tb sync`);
  }
  const ghs = gh(['auth', 'status']); rows.push(ghs.ok ? 'OK   GitHub CLI signed in (needed for alerts and new brains)' : 'INFO GitHub CLI not signed in: only needed for `tb alerts` and creating brains (gh auth login)');
  check(/\.brain[\\/]tb\.mjs/.test(read(at('.claude', 'settings.json'))), 'Claude Code hooks present', 'Claude Code hooks missing: tb update');
  check(/tb\.mjs/.test(read(at('.codex', 'hooks.json'))), 'Codex hooks present', 'Codex hooks missing: tb update');
  check(fs.existsSync(at('AGENTS.md')), 'AGENTS.md present', 'AGENTS.md missing: tb update');
  rows.push('INFO Claude Code: start a session in this folder and accept "trust this folder" once. Codex: open it here and approve the hooks with /hooks.');
  console.log(`tb ${VERSION} doctor for ${config().name || path.basename(BRAIN)}\n` + rows.join('\n') + (bad ? `\n\n${bad} thing(s) to fix.` : '\n\nAll good.'));
  if (bad) process.exitCode = 1;
}

// ------------------------------------------------------------------------------------------- setup / kit
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}
function setMarkedList(file, tag, items) { // replace the lines between <!-- team-brain:tag --> markers
  const t = read(file); const re = new RegExp(`(<!-- team-brain:${tag} -->)[\\s\\S]*?(<!-- /team-brain:${tag} -->)`);
  if (re.test(t)) write(file, t.replace(re, `$1\n${items.join('\n')}\n$2`));
}
function refreshHome() {
  if (!fs.existsSync(at('Home.md'))) return;
  const members = fs.existsSync(at('members')) ? fs.readdirSync(at('members')).filter((f) => f.endsWith('.md')).map((f) => `- [[members/${f.slice(0, -3)}|${displayName(f.slice(0, -3))}]]`) : [];
  const projects = fs.existsSync(at('projects')) ? fs.readdirSync(at('projects')).filter((d) => fs.statSync(at('projects', d)).isDirectory()).map((d) => `- [[projects/${d}/README|${d}]]`) : [];
  setMarkedList(at('Home.md'), 'members', members.length ? members : ['- (none yet)']);
  setMarkedList(at('Home.md'), 'projects', projects.length ? projects : ['- (none yet: `tb project new <name>`)']);
}
function setup(name, ai) {
  if (!name) die('usage: tb setup --name "<Your name>" [--ai "Claude Code"]');
  git(['config', 'user.name', name]);
  if (!git(['config', 'user.email']).out) {
    const u = gh(['api', 'user', '--jq', '(.id|tostring) + "+" + .login']);
    git(['config', 'user.email', u.ok && u.out ? `${u.out}@users.noreply.github.com` : `${slug(name)}@users.noreply.github.com`]);
  }
  git(['config', 'core.longpaths', 'true']);
  const s = slug(name);
  if (!fs.existsSync(at('members', s + '.md'))) write(at('members', s + '.md'), `# ${name}\n\n- Role: \n- AI tools: ${ai || ''}\n- Feed: [[feed/${s}]]\n- Inbox: [[inbox/${s}]]\n- Chats: \`chats/${s}/\`\n`);
  if (!fs.existsSync(at('feed', s + '.md'))) write(at('feed', s + '.md'), `# Feed: ${name}\n\nWhat ${name} (and their AI) did, newest first. Only ${name} writes here.\n\n`);
  if (!fs.existsSync(at('inbox', s + '.md'))) write(at('inbox', s + '.md'), `# Inbox: ${name}\n\nMessages for ${name} and ${name}'s AI, newest first. \`tb inbox --done\` marks them handled.\n\n`);
  fs.mkdirSync(at('chats', s), { recursive: true }); if (!fs.existsSync(at('chats', s, '.gitkeep'))) write(at('chats', s, '.gitkeep'), '');
  refreshHome();
  localState({ lastSeen: git(['rev-parse', 'HEAD']).out || undefined });
  console.log(`Set up as ${name} (${s}). This PC will sign work as ${name}.`);
}
function defaultParent() { return process.platform === 'win32' && fs.existsSync('C:\\dev') ? 'C:\\dev' : path.join(os.homedir(), 'TeamBrains'); }

function cmdNew(o) {
  if (!KIT) die('`new` runs from the kit: node <claude-workspace>/cli/tb.mjs new <name> --me <Name>');
  const name = o._[1]; if (!name) die('usage: tb new <brain-name> --me "<Your name>" [--dir <parent>] [--no-github]');
  const dst = path.join(o.dir || defaultParent(), name);
  if (fs.existsSync(dst) && fs.readdirSync(dst).length) die(`${dst} already exists and isn't empty`);
  copyDir(path.join(KIT, 'template'), dst);
  write(path.join(dst, '.brain', 'tb.mjs'), read(SELF));
  write(path.join(dst, '.brain', 'config.json'), JSON.stringify({ name, kit: KIT_REPO, version: VERSION, chats: true }, null, 2) + '\n');
  run('git', ['init', '-q', '-b', 'main'], { cwd: dst });
  run(process.execPath, [path.join(dst, '.brain', 'tb.mjs'), 'setup', '--name', o.me || 'Me', ...(o.ai ? ['--ai', o.ai] : [])], { cwd: dst });
  run('git', ['add', '-A'], { cwd: dst }); run('git', ['commit', '-q', '-m', `Create team brain ${name}`], { cwd: dst });
  run(process.execPath, [path.join(dst, '.brain', 'tb.mjs'), 'catchup'], { cwd: dst }); // marks the first commit as seen
  if (!o['no-github']) {
    const r = gh(['repo', 'create', name, '--private', '--source', '.', '--push', '--description', 'Team Brain: shared memory for our team and our AIs'], { cwd: dst, timeout: 120000 });
    console.log(r.ok ? `Created private GitHub repo and pushed: ${r.out.split('\n').pop()}` : `GitHub repo not created (${r.err.split('\n')[0]}). Create one and push later.`);
  }
  console.log(`\nBrain ready at ${dst}\nNext: open that folder in your AI (Claude Code: start a session there and trust it). Invite teammates on GitHub, then they run "tb join".`);
}
function cmdJoin(o) {
  const url = o._[1]; if (!url) die('usage: tb join <repo-url> --me "<Your name>" [--dir <parent>]');
  const dst = path.join(o.dir || defaultParent(), path.basename(url).replace(/\.git$/, ''));
  if (!fs.existsSync(dst)) { const r = run('git', ['-c', 'core.longpaths=true', 'clone', '-q', url, dst], { cwd: os.homedir(), timeout: 600000 }); if (!r.ok) die('clone failed: ' + r.err); }
  run(process.execPath, [path.join(dst, '.brain', 'tb.mjs'), 'setup', '--name', o.me || die('--me "<Your name>" is required'), ...(o.ai ? ['--ai', o.ai] : [])], { cwd: dst });
  run(process.execPath, [path.join(dst, '.brain', 'tb.mjs'), 'sync', '--quiet'], { cwd: dst });
  console.log(`Joined. Brain at ${dst}\nNext: open that folder in your AI (Claude Code: start a session there and trust it).`);
}
const MANAGED = ['.codex/hooks.json', '.agents/hooks.json', '.agents/mcp_config.json', '.cursor/mcp.json', '.vscode/mcp.json',
  '.github/workflows/team-brain-alerts.yml', '.claude/skills/team-brain/SKILL.md', '.agents/skills/team-brain/SKILL.md'];
function mergeClaudeSettings(tplFile) { // replace only Team Brain's own hooks; keep anything the team added
  let mine = {}, tpl = {};
  try { mine = JSON.parse(read(at('.claude', 'settings.json')) || '{}'); } catch { return; }
  try { tpl = JSON.parse(read(tplFile)); } catch { return; }
  const ours = (g) => (g.hooks || []).some((h) => /\.brain[\\/]tb\.mjs/.test(h.command || ''));
  mine.hooks = mine.hooks || {};
  for (const ev of new Set([...Object.keys(mine.hooks), ...Object.keys(tpl.hooks || {})])) {
    const kept = (mine.hooks[ev] || []).filter((g) => !ours(g));
    const merged = [...kept, ...((tpl.hooks || {})[ev] || [])];
    if (merged.length) mine.hooks[ev] = merged; else delete mine.hooks[ev];
  }
  write(at('.claude', 'settings.json'), JSON.stringify(mine, null, 2) + '\n');
}
function cmdUpdate(o) {
  // Stage 1 (this version): download the kit and install its tb.mjs. Stage 2 (the NEW tb.mjs, --finish): apply the rest,
  // so an update is always carried out by the version being installed.
  if (!o.finish) {
    const src = path.join(os.tmpdir(), `tb-kit-${Date.now()}`);
    const r = run('git', ['clone', '-q', '--depth', '1', config().kit || KIT_REPO, src], { cwd: os.tmpdir(), timeout: 180000 });
    if (!r.ok) die('could not download the kit: ' + r.err);
    write(at('.brain', 'tb.mjs'), read(path.join(src, 'cli', 'tb.mjs')));
    const f = spawnSync(process.execPath, [at('.brain', 'tb.mjs'), 'update', '--finish', src], { cwd: BRAIN, stdio: 'inherit', windowsHide: true });
    process.exit(f.status ?? 1);
  }
  const src = String(o.finish); const tpl = path.join(src, 'template');
  for (const f of MANAGED) if (fs.existsSync(path.join(tpl, f))) write(at(f), read(path.join(tpl, f)));
  mergeClaudeSettings(path.join(tpl, '.claude', 'settings.json'));
  const core = read(path.join(tpl, 'AGENTS.md')).match(/<!-- team-brain:core:start[\s\S]*?<!-- team-brain:core:end -->/);
  const mine = read(at('AGENTS.md'));
  if (core && /<!-- team-brain:core:start[\s\S]*?<!-- team-brain:core:end -->/.test(mine)) write(at('AGENTS.md'), mine.replace(/<!-- team-brain:core:start[\s\S]*?<!-- team-brain:core:end -->/, core[0]));
  fs.rmSync(src, { recursive: true, force: true });
  const cfg = config(); cfg.version = VERSION; write(at('.brain', 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
  console.log(`Updated to tb ${VERSION}: the hook and MCP files for each AI, the alerts workflow, the team-brain skill and the core rules in AGENTS.md.\nReview with "git diff", then "tb sync". Claude Code and Codex may ask you to approve the changed hooks.`);
}

// ------------------------------------------------------------------------------------------- commands
const HELP = `tb ${VERSION}: Team Brain
  catchup                     pull, then show team news, claims, your inbox, latest activity
  sync                        pull + upload everything (blocks obvious secrets)
  log "<title>" [--project p] [--details "..."] [--client claude]   add to your feed (newest first)
  claim "<what>" [--hours 2]  tell the team you're working on something
  release ["<what>"]          drop your claims (all, or those matching)
  msg <person> "<text>"       leave a message in someone's inbox
  inbox [--done]              show your unread messages (or mark all handled)
  search "<text>"             search notes, feeds, projects and saved chats
  project new <name>          create projects/<name>/ (README, tasks, decisions, notes)
  setup --name "<Name>"       sign this PC's work (once per PC)
  doctor                      check this PC's setup and say exactly what to fix
  save-chat <transcript.jsonl> [--client claude] [--session id]
  hook <client> <session-start|prompt|stop|session-end>   used by Claude Code / Codex / Antigravity hooks
  live on|off                 (experimental) wake an idle Claude Code when a teammate pushes; per person, this PC
  watch [--interval 60] [--lifetime 3300]   the background watcher used by "live"
  mcp [--client cursor]       run as an MCP server (stdio) for MCP clients
  alerts set <webhook-url>    post every change to a Discord or Slack channel (stored as a GitHub secret)
  alerts off                  stop alerts
  notify --event <file>       (used by the GitHub Action) send the alert for a push
  update                      refresh tb, hook/MCP files, alerts workflow and core rules from the kit
  new <name> --me <Name>      (kit only) create a new brain + private GitHub repo
  join <repo-url> --me <Name> download a brain and sign in as <Name>`;

function main() {
  const o = args(process.argv.slice(2)); const cmd = o._[0];
  if (!cmd || cmd === 'help' || o.help) return console.log(HELP);
  if (cmd === 'version') return console.log(VERSION);
  if (cmd === 'new') return cmdNew(o);
  if (cmd === 'join') return cmdJoin(o);
  if (!BRAIN) die(`"${cmd}" works inside a brain: node <brain>/.brain/tb.mjs ${cmd}`);
  switch (cmd) {
    case 'hook': return hook(o._[1] || 'other', o._[2] || '');
    case 'watch': return cmdWatch(o);
    case 'doctor': return cmdDoctor();
    case 'live': return cmdLive(o);
    case 'mcp': return cmdMcp(o);
    case 'notify': return cmdNotify(o).catch((e) => die('alert failed: ' + e.message));
    case 'alerts': return cmdAlerts(o).catch((e) => die(e.message));
    case 'setup': return setup(o.name || o._[1], o.ai);
    case 'update': return cmdUpdate(o);
    case 'catchup': case 'status': {
      const warn = pull(); claims({ prune: true }); const news = newsSinceLastSeen();
      return console.log([warn, news, brief(o.client || 'other')].filter(Boolean).join('\n\n'));
    }
    case 'sync': {
      const warn = pull(); const r = push(); const news = o.quiet ? '' : newsSinceLastSeen();
      if (!o.quiet) console.log([warn, news, r.pushed ? 'Uploaded.' : 'Nothing new to upload.', ...r.warnings].filter(Boolean).join('\n'));
      return;
    }
    case 'log': {
      const title = o._[1]; if (!title) die('usage: tb log "<title>" [--project p] [--details "..."]'); if (!me()) die('run tb setup --name "<Name>" first');
      const s = meSlug(); const client = CLIENTS[o.client]?.[0] || o.client || '';
      let e = `## ${stamp()} · ${title}\n`;
      if (o.project) e += `- Project: [[projects/${o.project}/README|${o.project}]]\n`;
      if (o.details) e += String(o.details).split(/\n|(?<=\.)\s+(?=- )/).map((l) => (l.startsWith('- ') ? l : `- ${l}`)).join('\n') + '\n';
      if (client) e += `- _via ${client}_\n`;
      prependEntry(at('feed', s + '.md'), `# Feed: ${me()}\n\n`, e + '\n');
      if (!o['no-push']) push();
      return console.log(`Logged to feed/${s}.md` + (o.project && !fs.existsSync(at('projects', o.project)) ? `\n(note: there's no projects/${o.project} yet; create it with: tb project new ${o.project})` : ''));
    }
    case 'claim': {
      const what = o._[1]; if (!what) die('usage: tb claim "<what>" [--hours 2]'); if (!me()) die('run tb setup first');
      pull(); const others = claims({ prune: true }).filter((c) => c.who !== me());
      const until = stamp(new Date(Date.now() + (Number(o.hours) || 2) * 3600e3));
      const p = at('claims.md'); const t = read(p) || claimsHeader();
      write(p, t.replace(/\s*$/, '\n') + `- **${me()}** · ${what} · until ${until}\n`);
      push();
      console.log(`Claimed "${what}" until ${until}.` + (others.length ? `\nOther active claims (check they don't overlap):\n${others.map((c) => `- ${c.who}: ${c.what} (until ${c.until})`).join('\n')}` : ''));
      return;
    }
    case 'release': {
      const what = o._[1]; const p = at('claims.md'); const name = me();
      const kept = read(p).split('\n').filter((l) => { const m = l.match(CLAIM_RE); return !(m && m[1] === name && (!what || m[2].toLowerCase().includes(String(what).toLowerCase()))); });
      write(p, kept.join('\n')); push(); return console.log('Released.');
    }
    case 'msg': {
      const to = slug(o._[1]); const text = o._.slice(2).join(' '); if (!o._[1] || !text) die('usage: tb msg <person> "<text>"');
      if (!fs.existsSync(at('members', to + '.md'))) die(`no member "${to}" (see members/)`);
      prependEntry(at('inbox', to + '.md'), `# Inbox: ${displayName(to)}\n\n`, `- [ ] ${stamp()} · from **${me()}**: ${text}\n`);
      push(); return console.log(`Message left in inbox/${to}.md`);
    }
    case 'inbox': {
      const p = at('inbox', meSlug() + '.md');
      if (o.done) { write(p, read(p).replace(/^- \[ \] /gm, '- [x] ')); push(); return console.log('Marked all as handled.'); }
      const ib = inbox(meSlug()); return console.log(ib.length ? ib.join('\n') : 'Inbox empty.');
    }
    case 'search': {
      const q = String(o._.slice(1).join(' ')).toLowerCase(); if (!q) die('usage: tb search "<text>"');
      const hits = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.') && e.name !== '.claude') continue; const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (e.name.endsWith('.md')) read(p).split('\n').forEach((l, i) => { if (hits.length < 60 && l.toLowerCase().includes(q)) hits.push(`${path.relative(BRAIN, p).replace(/\\/g, '/')}:${i + 1}: ${l.trim().slice(0, 200)}`); });
      } };
      walk(BRAIN); return console.log(hits.length ? hits.join('\n') : 'No matches.');
    }
    case 'project': {
      const name = o._[2]; if (o._[1] !== 'new' || !name) die('usage: tb project new <name>');
      const s = slug(name); const d = at('projects', s);
      if (!fs.existsSync(at('projects', s, 'README.md'))) {
        write(path.join(d, 'README.md'), `# ${name}\n\n## Goal\n\n## Project rules\n(Rules for anyone, human or AI, working on ${name}. They override the general rules.)\n\n## Links\n- [[projects/${s}/tasks|Tasks]]\n- [[projects/${s}/decisions|Decisions]]\n- Notes: \`projects/${s}/notes/\`\n`);
        write(path.join(d, 'tasks.md'), `# Tasks: ${name}\n\n- [ ] \n`);
        write(path.join(d, 'decisions.md'), `# Decisions: ${name}\n\nLasting choices. Don't undo without asking the team.\n\n`);
        write(path.join(d, 'notes', '.gitkeep'), '');
      }
      refreshHome(); push(); return console.log(`Project ready: projects/${s}/`);
    }
    case 'save-chat': { const f = saveChat(o._[1], o.client || 'claude', o.session); return console.log(f ? `Saved chats/${meSlug()}/${f}` : 'Nothing saved.'); }
    default: die(`unknown command "${cmd}". Run: tb help`);
  }
}
main();
