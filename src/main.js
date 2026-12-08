'use strict';
// Research Desk — main process.
// Works fully offline: every network request is blocked, and the app only reads
// and writes inside the project folders the user adds.

const {
  app, BrowserWindow, ipcMain, dialog, shell, session, Menu,
  powerMonitor, Notification, clipboard, nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const META = '.researchdesk';            // app data inside each project folder
const MAX_FILES = 50000;                  // safety cap for very large folders
const MOD_REPEAT_MS = 10 * 60 * 1000;     // log repeated changes to one file at most every 10 min
const IDLE_LIMIT_S = 5 * 60;              // stop counting work time after 5 min idle

let win = null;
let projectsPath = '';
let current = null;   // the open project
let allowClose = false;
let lastModLogged = new Map();

// ---------- small helpers ----------
const now = () => Date.now();
const uid = () => crypto.randomBytes(6).toString('hex');
const todayKey = () => new Date().toLocaleDateString('en-CA');

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}
const shortHome = (p) => String(p).replace(/^\/Users\/[^/]+/, '~');
function fmtDur(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

const metaDir = (root) => path.join(root, META);
const logPath = (root) => path.join(metaDir(root), 'activity.jsonl');
const snapPath = (root) => path.join(metaDir(root), 'snapshot.json');
const timePath = (root) => path.join(metaDir(root), 'time.json');
const pagesDir = (root) => path.join(metaDir(root), 'pages');
const pagesIndex = (root) => path.join(pagesDir(root), 'index.json');

function loadProjects() { return readJSON(projectsPath, []); }
function saveProjects(list) { writeJSON(projectsPath, list); }

// Resolve a project-relative path and refuse anything outside the project folder.
function inside(root, rel) {
  if (typeof rel !== 'string') throw new Error('Bad path');
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('That path is outside the project folder');
  return abs;
}
function ignored(name) {
  return name.startsWith('.') || name.startsWith('~$') || name === 'Icon\r';
}
function requireProject() {
  if (!current) throw new Error('No project is open');
  return current;
}

// ---------- folder scanning ----------
async function scan(root) {
  const files = new Map();
  const dirs = new Set();
  async function walk(dirAbs, rel) {
    const node = { type: 'dir', name: rel ? path.basename(dirAbs) : path.basename(root), rel, children: [] };
    let entries = [];
    try { entries = await fsp.readdir(dirAbs, { withFileTypes: true }); } catch { return node; }
    for (const e of entries) {
      if (ignored(e.name) || e.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const childAbs = path.join(dirAbs, e.name);
      if (e.isDirectory()) {
        dirs.add(childRel);
        node.children.push(await walk(childAbs, childRel));
      } else if (e.isFile()) {
        if (files.size >= MAX_FILES) continue;
        let st;
        try { st = await fsp.stat(childAbs); } catch { continue; }
        const info = { mtime: Math.round(st.mtimeMs), size: st.size };
        files.set(childRel, info);
        node.children.push({ type: 'file', name: e.name, rel: childRel, ...info });
      }
    }
    node.children.sort((a, b) => (a.type === b.type ? 0 : a.type === 'dir' ? -1 : 1)
      || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return node;
  }
  const tree = await walk(root, '');
  return { tree, files, dirs };
}

function diff(oldMap, newMap) {
  const created = [], modified = [], deleted = [], moved = [];
  for (const [rel, info] of newMap) {
    const o = oldMap.get(rel);
    if (!o) created.push(rel);
    else if (o.mtime !== info.mtime || o.size !== info.size) modified.push(rel);
  }
  for (const rel of oldMap.keys()) if (!newMap.has(rel)) deleted.push(rel);
  // Pair a removed file with a new one of the same size and same name or folder: a move or rename.
  for (let i = deleted.length - 1; i >= 0; i--) {
    const d = deleted[i], dInfo = oldMap.get(d);
    const j = created.findIndex((c) => newMap.get(c).size === dInfo.size &&
      (path.basename(c) === path.basename(d) || path.dirname(c) === path.dirname(d)));
    if (j >= 0) {
      moved.push({ from: d, to: created[j] });
      deleted.splice(i, 1);
      created.splice(j, 1);
    }
  }
  return { created, modified, deleted, moved };
}

function writeSnapshot(root, files) {
  try { writeJSON(snapPath(root), Object.fromEntries(files)); } catch { /* ignore */ }
}

// ---------- activity log ----------
function addLog(entry) {
  if (!current) return null;
  const e = { id: uid(), ts: entry.ts || now(), type: entry.type };
  for (const k of ['text', 'path', 'path2', 'away', 'seconds']) if (entry[k] !== undefined) e[k] = entry[k];
  try { fs.appendFileSync(logPath(current.root), JSON.stringify(e) + '\n'); } catch { /* ignore */ }
  if (win && !win.isDestroyed()) win.webContents.send('log:new', e);
  return e;
}
function readLog(root) {
  try {
    return fs.readFileSync(logPath(root), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------- watching the folder ----------
async function rescan() {
  const c = current;
  if (!c || c.scanning) { if (c) c.rescanAgain = true; return; }
  c.scanning = true;
  try {
    const { tree, files, dirs } = await scan(c.root);
    if (c !== current) return;
    const d = diff(c.known, files);
    c.known = files;
    c.dirs = dirs;
    const t = now();
    const quiet = (rel) => isExpected(c, rel);
    for (const m of d.moved) {
      moveMeta(c, m.from, m.to);
      if (!quiet(m.to) && !quiet(m.from)) addLog({ type: 'moved', path: m.to, path2: m.from });
    }
    for (const rel of d.created) { saveVersion(c, rel); if (!quiet(rel)) addLog({ type: 'created', path: rel }); }
    for (const rel of d.deleted) if (!quiet(rel)) addLog({ type: 'deleted', path: rel });
    for (const rel of d.modified) {
      saveVersion(c, rel);
      if (quiet(rel)) continue;
      const last = lastModLogged.get(rel);
      if (!last || t - last > MOD_REPEAT_MS) {
        addLog({ type: 'modified', path: rel });
        lastModLogged.set(rel, t);
      }
    }
    const changed = d.created.length + d.modified.length + d.deleted.length + d.moved.length;
    if (changed) writeSnapshot(c.root, files);
    if (win && !win.isDestroyed()) win.webContents.send('tree:update', { tree, changed });
  } finally {
    c.scanning = false;
    if (c.rescanAgain) { c.rescanAgain = false; scheduleRescan(); }
  }
}
function scheduleRescan(delay = 1500) {
  if (!current) return;
  clearTimeout(current.timer);
  current.timer = setTimeout(rescan, delay);
}
function startWatch(c) {
  try {
    c.watcher = fs.watch(c.root, { recursive: true }, (_ev, filename) => {
      if (filename && String(filename).split(/[\\/]/).some(ignored)) return;
      scheduleRescan();
    });
    c.watcher.on('error', () => {});
  } catch { /* fall back to polling below */ }
  c.poll = setInterval(() => scheduleRescan(0), c.watcher ? 60000 : 8000);
}

// ---------- work time ----------
function addWorkSecond() {
  const c = current;
  if (!c) return;
  const idle = powerMonitor.getSystemIdleTime() >= IDLE_LIMIT_S;
  if (!idle) {
    c.sessionSeconds++;
    const k = todayKey();
    c.time[k] = (c.time[k] || 0) + 1;
    if (++c.unsaved >= 30) { c.unsaved = 0; try { writeJSON(timePath(c.root), c.time); } catch { /* ignore */ } }
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send('time:update', { session: c.sessionSeconds, today: c.time[todayKey()] || 0, idle });
  }
}

// ---------- write-up pages ----------
function listPages(root) { return readJSON(pagesIndex(root), []); }
function pageFile(root, id) {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new Error('Bad page id');
  return path.join(pagesDir(root), id + '.html');
}
function starterPage(projectName) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  return `<h1>${esc(projectName)}</h1>
<p>Write what you are working on here. Drag any file from the left panel into this page to link it, and click a link to open the file.</p>
<h2>Run log</h2>
<table><tbody>
<tr><th>Date</th><th>Model</th><th>Data file</th><th>Steps</th><th>Result</th><th>Notes</th></tr>
<tr><td><br></td><td><br></td><td><br></td><td><br></td><td><br></td><td><br></td></tr>
</tbody></table>
<h2>To do</h2>
<ul class="checklist"><li data-checked="false">First task</li></ul>`;
}
function ensurePages(root, projectName) {
  if (listPages(root).length) return;
  const p = { id: uid(), title: 'Research notes', kind: 'notes', created: now(), updated: now() };
  fs.mkdirSync(pagesDir(root), { recursive: true });
  fs.writeFileSync(pageFile(root, p.id), starterPage(projectName));
  writeJSON(pagesIndex(root), [p]);
}

// ---------- project open / close ----------
function closeProject() {
  const c = current;
  if (!c) return;
  clearTimeout(c.timer);
  clearInterval(c.poll);
  clearInterval(c.ticker);
  try { c.watcher && c.watcher.close(); } catch { /* ignore */ }
  if (c.sessionSeconds >= 60) {
    addLog({ type: 'session', text: `Worked ${fmtDur(c.sessionSeconds)} in this session`, seconds: c.sessionSeconds });
  }
  try { writeJSON(timePath(c.root), c.time); } catch { /* ignore */ }
  writeSnapshot(c.root, c.known);
  current = null;
}

async function openProject(id) {
  closeProject();
  const list = loadProjects();
  const p = list.find((x) => x.id === id);
  if (!p) throw new Error('Project not found');
  if (!fs.existsSync(p.path)) throw new Error(`The folder is missing: ${p.path}`);
  fs.mkdirSync(metaDir(p.path), { recursive: true });

  const { tree, files, dirs } = await scan(p.path);
  const hadSnap = fs.existsSync(snapPath(p.path));
  const snap = new Map(Object.entries(readJSON(snapPath(p.path), {})));
  current = {
    id, root: p.path, known: files, dirs, sessionSeconds: 0, unsaved: 0,
    time: readJSON(timePath(p.path), {}),
    tags: readJSON(tagsPath(p.path), { files: {}, pages: {} }),
    ver: readJSON(verIndexPath(p.path), {}),
    expect: [],
  };
  lastModLogged = new Map();

  if (!hadSnap) {
    addLog({ type: 'project', text: `Started tracking this folder (${files.size} files)` });
  } else {
    // Changes made while the app was closed, e.g. by a Stata run.
    const d = diff(snap, files);
    const t = now();
    for (const m of d.moved) addLog({ type: 'moved', path: m.to, path2: m.from, away: true, ts: files.get(m.to).mtime });
    for (const rel of d.created) addLog({ type: 'created', path: rel, away: true, ts: files.get(rel).mtime });
    for (const rel of d.modified) addLog({ type: 'modified', path: rel, away: true, ts: files.get(rel).mtime });
    for (const rel of d.deleted) addLog({ type: 'deleted', path: rel, away: true, ts: t - 1 });
  }
  writeSnapshot(p.path, files);
  addLog({ type: 'session-start', text: 'Opened project' });

  p.lastOpened = now();
  saveProjects(list);
  ensurePages(p.path, p.name);
  startWatch(current);
  current.ticker = setInterval(addWorkSecond, 1000);
  // Baseline copies of text files for version history, done in the background.
  const opened = current;
  setTimeout(() => { if (current === opened) for (const rel of files.keys()) saveVersion(opened, rel); }, 1500);

  return { project: p, tree, log: readLog(p.path), pages: listPages(p.path), tags: current.tags };
}

// ---------- tags, version history, app-made changes ----------
const tagsPath = (root) => path.join(metaDir(root), 'tags.json');
const verDir = (root) => path.join(metaDir(root), 'versions');
const verIndexPath = (root) => path.join(verDir(root), 'index.json');
const VERSIONABLE = new Set(['do', 'ado', 'txt', 'md', 'tex', 'bib', 'r', 'rmd', 'qmd', 'py', 'ipynb', 'jl', 'm', 'sas', 'sps', 'sql',
  'csv', 'tsv', 'json', 'yaml', 'yml', 'ini', 'cfg', 'toml', 'html', 'css', 'js', 'ts', 'sh', 'xml']);
const VER_MAX_BYTES = 2 * 1024 * 1024;
const VER_KEEP = 100;

function versionable(rel) {
  const e = path.extname(rel).slice(1).toLowerCase();
  return VERSIONABLE.has(e);
}
function saveTags(c) { try { writeJSON(tagsPath(c.root), c.tags); } catch { /* ignore */ } }
function saveVerIndex(c) { try { writeJSON(verIndexPath(c.root), c.ver); } catch { /* ignore */ } }

// Keep a copy of a text file whenever its content changes.
function saveVersion(c, rel, force = false) {
  if (!c || !versionable(rel)) return false;
  let abs, st;
  try { abs = inside(c.root, rel); st = fs.statSync(abs); } catch { return false; }
  if (!st.isFile() || st.size > VER_MAX_BYTES) return false;
  let buf;
  try { buf = fs.readFileSync(abs); } catch { return false; }
  const sha = crypto.createHash('sha1').update(buf).digest('hex');
  const entry = c.ver[rel] || (c.ver[rel] = { id: uid(), versions: [] });
  const last = entry.versions[entry.versions.length - 1];
  if (last && last.sha === sha && !force) return false;
  const ts = Math.max(Math.round(st.mtimeMs), last ? last.ts + 1 : 0);
  const dir = path.join(verDir(c.root), entry.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${ts}.txt`), buf);
  entry.versions.push({ ts, size: st.size, sha });
  while (entry.versions.length > VER_KEEP) {
    const old = entry.versions.shift();
    try { fs.unlinkSync(path.join(dir, `${old.ts}.txt`)); } catch { /* ignore */ }
  }
  saveVerIndex(c);
  return true;
}

// When a file or folder moves, carry its tags and version history along.
function moveMeta(c, from, to) {
  let tagsChanged = false, verChanged = false;
  for (const key of Object.keys(c.tags.files)) {
    if (key === from || key.startsWith(from + '/')) {
      c.tags.files[to + key.slice(from.length)] = c.tags.files[key];
      delete c.tags.files[key];
      tagsChanged = true;
    }
  }
  for (const key of Object.keys(c.ver)) {
    if (key === from || key.startsWith(from + '/')) {
      c.ver[to + key.slice(from.length)] = c.ver[key];
      delete c.ver[key];
      verChanged = true;
    }
  }
  if (c.refs || fs.existsSync(path.join(metaDir(c.root), 'references.json'))) {
    const r = loadRefs(c);
    let refChanged = false;
    for (const it of r.items) {
      if (it.file && (it.file === from || it.file.startsWith(from + '/'))) { it.file = to + it.file.slice(from.length); refChanged = true; }
    }
    if (refChanged) saveRefs(c);
  }
  if (tagsChanged) { saveTags(c); if (win && !win.isDestroyed()) win.webContents.send('tags:update', c.tags); }
  if (verChanged) saveVerIndex(c);
  updateLinks(c, from, to);
}

// Rewrite file links in every write-up after a move or rename.
function updateLinks(c, from, to) {
  const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const a = escAttr(from), b = escAttr(to);
  let changed = 0;
  for (const p of listPages(c.root)) {
    const f = pageFile(c.root, p.id);
    let html;
    try { html = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const next = html
      .split(`data-path="${a}"`).join(`data-path="${b}"`)
      .split(`data-path="${a}/`).join(`data-path="${b}/`);
    if (next !== html) { fs.writeFileSync(f, next); changed++; }
  }
  if (changed && win && !win.isDestroyed()) win.webContents.send('links:update', { from, to });
}

// Changes the app makes itself are logged once, by the action, not again by the folder watcher.
function expectPaths(c, ...rels) {
  const until = now() + 15000;
  for (const r of rels) if (r != null) c.expect.push({ p: r, until });
}
function isExpected(c, rel) {
  const t = now();
  c.expect = c.expect.filter((e) => e.until > t);
  return c.expect.some((e) => rel === e.p || rel.startsWith(e.p + '/'));
}

function validName(name) {
  const n = String(name || '').trim();
  if (!n || n === '.' || n === '..') throw new Error('Please enter a name.');
  if (/[/:\\]/.test(n)) throw new Error('Names cannot contain / or :');
  if (n.startsWith('.')) throw new Error('Names cannot start with a dot.');
  if (n.length > 200) throw new Error('That name is too long.');
  return n;
}
function relOf(root, abs) { return path.relative(path.resolve(root), abs).split(path.sep).join('/'); }
function checkRel(rel) {
  if (typeof rel !== 'string') throw new Error('Bad path');
  if (rel.split('/').some((seg) => seg.startsWith('.') && seg !== '.')) throw new Error('That item is managed by Research Desk.');
  return rel;
}
// "results.dta" -> "results 2.dta" when the name is taken, like Finder.
function uniquePath(dirAbs, name, suffix = '') {
  const ext = path.extname(name);
  const base = ext && name !== ext ? name.slice(0, -ext.length) : name;
  const e = ext && name !== ext ? ext : '';
  let candidate = path.join(dirAbs, name);
  if (!suffix && !fs.existsSync(candidate)) return candidate;
  for (let i = suffix ? 1 : 2; i < 1000; i++) {
    const label = suffix ? (i === 1 ? ` ${suffix}` : ` ${suffix} ${i}`) : ` ${i}`;
    candidate = path.join(dirAbs, `${base}${label}${e}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not find a free name.');
}
function dirAbsOf(c, dirRel) {
  const abs = inside(c.root, checkRel(dirRel || '.'));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('That folder no longer exists.');
  return abs;
}
async function afterChange() { await rescan(); }

// ---------- export ----------
const PRINT_CSS = `
  body { font: 11pt/1.55 -apple-system, "Helvetica Neue", Arial, sans-serif; color: #1f2328; margin: 0; }
  h1 { font-size: 22pt; margin: 0 0 10pt; } h2 { font-size: 15pt; margin: 18pt 0 6pt; } h3 { font-size: 12.5pt; margin: 14pt 0 4pt; }
  p { margin: 0 0 7pt; } ul, ol { margin: 0 0 8pt; padding-left: 18pt; }
  table { border-collapse: collapse; width: 100%; margin: 6pt 0 12pt; font-size: 10pt; page-break-inside: auto; }
  th, td { border: 1px solid #bbb; padding: 4pt 6pt; vertical-align: top; text-align: left; } th { background: #f1efea; }
  tr { page-break-inside: avoid; }
  blockquote { margin: 6pt 0; padding-left: 10pt; border-left: 3px solid #2c6e67; color: #555; }
  pre, code { font-family: Menlo, monospace; font-size: 9.5pt; } pre { background: #f5f4f0; padding: 8pt; white-space: pre-wrap; }
  mark { background: #fff1a8; } hr { border: 0; border-top: 1px solid #ccc; margin: 14pt 0; }
  .meta { color: #777; font-size: 9pt; margin-bottom: 14pt; }
  .ref-entry { padding-left: 18pt; text-indent: -18pt; margin: 0 0 6pt; }
  .bars { display: flex; gap: 8pt; align-items: flex-end; height: 90pt; margin: 8pt 0 14pt; }
  .bar { flex: 1; text-align: center; font-size: 8pt; color: #666; }
  .bar i { display: block; background: #2c6e67; border-radius: 3pt 3pt 0 0; margin: 0 auto 3pt; width: 70%; }
  .stats { display: flex; gap: 10pt; flex-wrap: wrap; margin: 6pt 0 12pt; }
  .stats div { border: 1px solid #ddd; border-radius: 6pt; padding: 6pt 10pt; min-width: 70pt; }
  .stats b { display: block; font-size: 14pt; }
`;
async function exportPdf(title, bodyHtml, file, opts = {}) {
  const fontCss = (opts.font && /^[\w\s,'"-]+$/.test(opts.font) ? `body { font-family: ${opts.font}; }` : '') +
    (opts.size >= 6 && opts.size <= 72 ? `body { font-size: ${Number(opts.size)}pt; }` : '');
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title><style>${PRINT_CSS}${fontCss}</style></head><body>${bodyHtml}</body></html>`;
  const tmp = path.join(app.getPath('temp'), `researchdesk-export-${uid()}.html`);
  fs.writeFileSync(tmp, doc);
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await w.loadFile(tmp);
    const pdf = await w.webContents.printToPDF({
      pageSize: 'A4', printBackground: true,
      margins: { top: 0.7, bottom: 0.7, left: 0.75, right: 0.75 },
    });
    fs.writeFileSync(file, pdf);
  } finally {
    w.destroy();
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}
async function exportDocx(title, bodyHtml, file, opts = {}) {
  const HTMLtoDOCX = require('html-to-docx');
  const size = opts.size >= 6 && opts.size <= 72 ? Math.round(Number(opts.size) * 2) : 22;
  const buf = await HTMLtoDOCX(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`, null, {
    title, font: opts.fontName && /^[\w\s-]+$/.test(opts.fontName) ? opts.fontName : 'Calibri', fontSize: size, table: { row: { cantSplit: true } },
  });
  fs.writeFileSync(file, buf);
}

// ---------- IPC ----------
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => fn(...args));
}

handle('projects:list', () => loadProjects().map((p) => {
  const exists = fs.existsSync(p.path);
  const time = exists ? readJSON(timePath(p.path), {}) : {};
  const liveTime = current && current.id === p.id ? current.time : time;
  const total = Object.values(liveTime).reduce((a, b) => a + b, 0);
  return { ...p, exists, todaySeconds: liveTime[todayKey()] || 0, totalSeconds: total };
}));

handle('projects:add', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a research folder',
    buttonLabel: 'Add Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  const list = loadProjects();
  const existing = list.find((p) => path.resolve(p.path) === path.resolve(dir));
  if (existing) return existing;
  const p = { id: uid(), name: path.basename(dir), path: dir, added: now(), lastOpened: null };
  list.push(p);
  saveProjects(list);
  return p;
});
handle('projects:rename', (id, name) => {
  const list = loadProjects();
  const p = list.find((x) => x.id === id);
  if (p && String(name).trim()) { p.name = String(name).trim().slice(0, 120); saveProjects(list); }
  return p;
});
handle('projects:remove', (id) => {
  if (current && current.id === id) closeProject();
  saveProjects(loadProjects().filter((p) => p.id !== id));
  return true;
});
handle('projects:reveal', (id) => {
  const p = loadProjects().find((x) => x.id === id);
  if (p) shell.openPath(p.path);
});

handle('project:open', (id) => openProject(id));
handle('project:close', () => { closeProject(); return true; });

handle('fs:tree', async () => { requireProject(); await rescan(); return null; });
handle('fs:open', async (rel) => {
  const c = requireProject();
  const abs = inside(c.root, rel);
  if (!fs.existsSync(abs)) return 'This file no longer exists.';
  const err = await shell.openPath(abs);
  if (!err) addLog({ type: 'opened', path: rel });
  return err || '';
});
handle('fs:reveal', (rel) => {
  const c = requireProject();
  shell.showItemInFolder(inside(c.root, rel || '.'));
});
handle('fs:copyPath', (rel) => {
  const c = requireProject();
  clipboard.writeText(inside(c.root, rel));
  return true;
});
handle('fs:relFromAbs', (abs) => {
  const c = requireProject();
  if (!abs) return null;
  const base = path.resolve(c.root);
  const a = path.resolve(abs);
  if (a !== base && !a.startsWith(base + path.sep)) return null;
  return path.relative(base, a).split(path.sep).join('/');
});

handle('pages:read', (id) => {
  const c = requireProject();
  try { return fs.readFileSync(pageFile(c.root, id), 'utf8'); } catch { return ''; }
});
handle('pages:write', (id, html) => {
  const c = requireProject();
  fs.writeFileSync(pageFile(c.root, id), String(html));
  const list = listPages(c.root);
  const p = list.find((x) => x.id === id);
  if (p) { p.updated = now(); writeJSON(pagesIndex(c.root), list); }
  return p;
});
handle('pages:create', (title, html, kind) => {
  const c = requireProject();
  const p = { id: uid(), title: String(title || 'Untitled').slice(0, 120), kind: kind === 'draft' ? 'draft' : 'notes', created: now(), updated: now() };
  fs.mkdirSync(pagesDir(c.root), { recursive: true });
  fs.writeFileSync(pageFile(c.root, p.id), String(html || ''));
  const list = listPages(c.root);
  list.push(p);
  writeJSON(pagesIndex(c.root), list);
  addLog({ type: 'page', text: `Created ${p.kind === 'draft' ? 'write-up' : 'notes page'} “${p.title}”` });
  return p;
});
handle('pages:setStyle', (id, font, size) => {
  const c = requireProject();
  const list = listPages(c.root);
  const p = list.find((x) => x.id === id);
  if (!p) return null;
  if (font) p.font = String(font).slice(0, 60); else delete p.font;
  const n = Number(size);
  if (n >= 6 && n <= 72) p.size = n; else delete p.size;
  writeJSON(pagesIndex(c.root), list);
  return p;
});
handle('pages:setKind', (id, kind) => {
  const c = requireProject();
  const list = listPages(c.root);
  const p = list.find((x) => x.id === id);
  if (p) { p.kind = kind === 'draft' ? 'draft' : 'notes'; writeJSON(pagesIndex(c.root), list); }
  return p;
});
handle('pages:rename', (id, title) => {
  const c = requireProject();
  const list = listPages(c.root);
  const p = list.find((x) => x.id === id);
  if (p && String(title).trim()) { p.title = String(title).trim().slice(0, 120); writeJSON(pagesIndex(c.root), list); }
  return p;
});
handle('pages:delete', (id) => {
  const c = requireProject();
  const list = listPages(c.root);
  const p = list.find((x) => x.id === id);
  if (!p) return false;
  // Keep a copy in .researchdesk/trash instead of deleting it outright.
  const trash = path.join(metaDir(c.root), 'trash');
  fs.mkdirSync(trash, { recursive: true });
  try { fs.renameSync(pageFile(c.root, id), path.join(trash, `${id}-${now()}.html`)); } catch { /* ignore */ }
  writeJSON(pagesIndex(c.root), list.filter((x) => x.id !== id));
  addLog({ type: 'page', text: `Deleted write-up “${p.title}”` });
  return true;
});

// ----- file manager -----
handle('fs:mkdir', async (parentRel, name) => {
  const c = requireProject();
  const dir = dirAbsOf(c, parentRel);
  const abs = uniquePath(dir, validName(name));
  fs.mkdirSync(abs);
  const rel = relOf(c.root, abs);
  expectPaths(c, rel);
  addLog({ type: 'folder', path: rel });
  await afterChange();
  return rel;
});
handle('fs:newFile', async (parentRel, name) => {
  const c = requireProject();
  const dir = dirAbsOf(c, parentRel);
  const n = validName(name);
  const target = path.join(dir, n);
  if (fs.existsSync(target)) throw new Error(`“${n}” already exists in that folder.`);
  fs.writeFileSync(target, '', { flag: 'wx' });
  const rel = relOf(c.root, target);
  expectPaths(c, rel);
  addLog({ type: 'created', path: rel });
  await afterChange();
  return rel;
});
handle('fs:rename', async (rel, newName) => {
  const c = requireProject();
  const abs = inside(c.root, checkRel(rel));
  if (!fs.existsSync(abs)) throw new Error('That item no longer exists.');
  const n = validName(newName);
  const target = path.join(path.dirname(abs), n);
  if (target === abs) return rel;
  if (fs.existsSync(target) && target.toLowerCase() !== abs.toLowerCase()) throw new Error(`“${n}” already exists in that folder.`);
  const to = relOf(c.root, target);
  expectPaths(c, rel, to);
  fs.renameSync(abs, target);
  moveMeta(c, rel, to);
  addLog({ type: 'renamed', path: to, path2: rel });
  await afterChange();
  return to;
});
handle('fs:move', async (rels, destRel) => {
  const c = requireProject();
  const dest = dirAbsOf(c, destRel);
  const moved = [];
  for (const rel of rels) {
    const abs = inside(c.root, checkRel(rel));
    if (!fs.existsSync(abs)) continue;
    if (path.dirname(abs) === dest) continue;
    if (dest === abs || dest.startsWith(abs + path.sep)) throw new Error(`Can’t move “${path.basename(abs)}” into itself.`);
    const target = uniquePath(dest, path.basename(abs));
    const to = relOf(c.root, target);
    expectPaths(c, rel, to);
    fs.renameSync(abs, target);
    moveMeta(c, rel, to);
    addLog({ type: 'moved-app', path: to, path2: rel });
    moved.push(to);
  }
  await afterChange();
  return moved;
});
handle('fs:copy', async (rels, destRel) => {
  const c = requireProject();
  const dest = dirAbsOf(c, destRel);
  const out = [];
  for (const rel of rels) {
    const abs = inside(c.root, checkRel(rel));
    if (!fs.existsSync(abs)) continue;
    if (dest === abs || dest.startsWith(abs + path.sep)) throw new Error(`Can’t copy “${path.basename(abs)}” into itself.`);
    const target = path.dirname(abs) === dest ? uniquePath(dest, path.basename(abs), 'copy') : uniquePath(dest, path.basename(abs));
    await fsp.cp(abs, target, { recursive: true, errorOnExist: true, force: false });
    const to = relOf(c.root, target);
    expectPaths(c, to);
    addLog({ type: 'copied', path: to, path2: rel });
    out.push(to);
  }
  await afterChange();
  return out;
});
// Files dragged in from Finder (outside the project) are copied in; ones already inside are moved.
handle('fs:import', async (absPaths, destRel) => {
  const c = requireProject();
  const dest = dirAbsOf(c, destRel);
  const base = path.resolve(c.root);
  const out = [];
  for (const src of absPaths || []) {
    if (!src || !fs.existsSync(src)) continue;
    const s = path.resolve(src);
    if (s === base || s.startsWith(base + path.sep)) {
      const rel = relOf(c.root, s);
      if (path.dirname(s) === dest) continue;
      if (dest === s || dest.startsWith(s + path.sep)) continue;
      const target = uniquePath(dest, path.basename(s));
      const to = relOf(c.root, target);
      expectPaths(c, rel, to);
      fs.renameSync(s, target);
      moveMeta(c, rel, to);
      addLog({ type: 'moved-app', path: to, path2: rel });
      out.push(to);
    } else {
      const target = uniquePath(dest, path.basename(s));
      await fsp.cp(s, target, { recursive: true, errorOnExist: true, force: false });
      const to = relOf(c.root, target);
      expectPaths(c, to);
      addLog({ type: 'imported', path: to, text: shortHome(s) });
      out.push(to);
    }
  }
  await afterChange();
  return out;
});
handle('fs:trash', async (rels) => {
  const c = requireProject();
  let n = 0;
  for (const rel of rels) {
    const abs = inside(c.root, checkRel(rel));
    if (abs === path.resolve(c.root) || !fs.existsSync(abs)) continue;
    expectPaths(c, rel);
    await shell.trashItem(abs);
    addLog({ type: 'trashed', path: rel });
    n++;
  }
  await afterChange();
  return n;
});
handle('fs:isText', (rel) => versionable(rel));

// ----- tags -----
handle('tags:set', (kind, key, tags) => {
  const c = requireProject();
  if (!['files', 'pages'].includes(kind)) throw new Error('Bad tag kind');
  const clean = [...new Set((tags || []).map((t) => String(t).trim().toLowerCase().slice(0, 30)).filter(Boolean))];
  const before = c.tags[kind][key] || [];
  if (clean.length) c.tags[kind][key] = clean; else delete c.tags[kind][key];
  saveTags(c);
  const added = clean.filter((t) => !before.includes(t));
  if (added.length) {
    if (kind === 'files') addLog({ type: 'tagged', path: key, text: added.join(', ') });
    else {
      const p = listPages(c.root).find((x) => x.id === key);
      addLog({ type: 'tagged', text: `Tagged write-up “${p ? p.title : key}” as ${added.join(', ')}` });
    }
  }
  return c.tags;
});

// ----- search -----
function htmlToText(html) {
  return String(html).replace(/<(br|\/p|\/h[1-6]|\/li|\/tr|\/div|\/blockquote|\/pre)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '  ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
handle('search', (q) => {
  const c = requireProject();
  const query = String(q || '').trim().toLowerCase();
  const res = { pages: [], files: [], log: [] };
  if (query.length < 2) return res;
  const tagQuery = query.startsWith('#') ? query.slice(1) : null;
  for (const p of listPages(c.root)) {
    let text = '';
    try { text = htmlToText(fs.readFileSync(pageFile(c.root, p.id), 'utf8')); } catch { /* ignore */ }
    const lower = text.toLowerCase();
    const snippets = [];
    let i = tagQuery ? -1 : lower.indexOf(query);
    while (i >= 0 && snippets.length < 3) {
      const s = Math.max(0, i - 50), e = Math.min(text.length, i + query.length + 70);
      snippets.push((s > 0 ? '…' : '') + text.slice(s, e).replace(/\s+/g, ' ').trim() + (e < text.length ? '…' : ''));
      i = lower.indexOf(query, i + query.length);
    }
    const ptags = c.tags.pages[p.id] || [];
    const tagHit = tagQuery ? ptags.some((t) => t.includes(tagQuery)) : ptags.some((t) => t.includes(query));
    if (snippets.length || p.title.toLowerCase().includes(query) || tagHit) res.pages.push({ id: p.id, title: p.title, snippets });
  }
  res.refs = [];
  for (const it of loadRefs(c).items) {
    const hay = `${it.key} ${it.csl.title || ''} ${(it.csl.author || []).map((a) => a.family || a.literal).join(' ')} ${it.csl['container-title'] || ''} ${it.csl.DOI || ''}`.toLowerCase();
    if (!tagQuery && hay.includes(query)) res.refs.push({ id: it.id, key: it.key, title: it.csl.title || '(untitled)' });
  }
  const all = [...c.dirs].map((d) => ({ rel: d, dir: true })).concat([...c.known.keys()].map((f) => ({ rel: f, dir: false })));
  for (const f of all) {
    const ft = c.tags.files[f.rel] || [];
    const hit = tagQuery ? ft.some((t) => t.includes(tagQuery)) : (f.rel.toLowerCase().includes(query) || ft.some((t) => t.includes(query)));
    if (hit) res.files.push(f);
    if (res.files.length >= 80) break;
  }
  if (!tagQuery) {
    const log = readLog(c.root);
    for (let k = log.length - 1; k >= 0 && res.log.length < 80; k--) {
      const e = log[k];
      if (`${e.text || ''} ${e.path || ''} ${e.path2 || ''}`.toLowerCase().includes(query)) res.log.push(e);
    }
  }
  return res;
});

// ----- version history -----
handle('versions:list', (rel) => {
  const c = requireProject();
  const e = c.ver[rel];
  return e ? e.versions.slice().reverse() : [];
});
handle('versions:read', (rel, ts) => {
  const c = requireProject();
  const e = c.ver[rel];
  if (!e || !e.versions.some((v) => v.ts === ts)) throw new Error('Version not found');
  return fs.readFileSync(path.join(verDir(c.root), e.id, `${ts}.txt`), 'utf8');
});
handle('versions:current', (rel) => {
  const c = requireProject();
  const abs = inside(c.root, checkRel(rel));
  const st = fs.statSync(abs);
  if (st.size > VER_MAX_BYTES) throw new Error('File too large to show');
  return fs.readFileSync(abs, 'utf8');
});
handle('versions:restore', async (rel, ts) => {
  const c = requireProject();
  const e = c.ver[rel];
  if (!e || !e.versions.some((v) => v.ts === ts)) throw new Error('Version not found');
  const abs = inside(c.root, checkRel(rel));
  if (fs.existsSync(abs)) saveVersion(c, rel);           // keep what is there now
  const content = fs.readFileSync(path.join(verDir(c.root), e.id, `${ts}.txt`));
  expectPaths(c, rel);
  fs.writeFileSync(abs, content);
  saveVersion(c, rel);
  addLog({ type: 'restored', path: rel, text: new Date(ts).toLocaleString() });
  await afterChange();
  return true;
});
handle('versions:saveCopy', async (rel, ts) => {
  const c = requireProject();
  const e = c.ver[rel];
  if (!e || !e.versions.some((v) => v.ts === ts)) throw new Error('Version not found');
  const abs = inside(c.root, checkRel(rel));
  const d = new Date(ts);
  const stamp = `${d.toLocaleDateString('en-CA')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const ext = path.extname(abs);
  const name = `${path.basename(abs, ext)} (version ${stamp})${ext}`;
  const target = uniquePath(path.dirname(abs), name);
  fs.copyFileSync(path.join(verDir(c.root), e.id, `${ts}.txt`), target);
  const to = relOf(c.root, target);
  expectPaths(c, to);
  addLog({ type: 'copied', path: to, path2: rel });
  await afterChange();
  return to;
});

// ----- export and summary data -----
handle('export', async (format, title, bodyHtml, opts = {}) => {
  const c = requireProject();
  const ext = format === 'docx' ? 'docx' : 'pdf';
  const safe = String(title || 'Write-up').replace(/[/:\\]/g, '-').replace(/^\.+/, '').slice(0, 120) || 'Write-up';
  const r = await dialog.showSaveDialog(win, {
    title: ext === 'pdf' ? 'Export as PDF' : 'Export as Word document',
    defaultPath: path.join(c.root, `${safe}.${ext}`),
    filters: [ext === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'Word document', extensions: ['docx'] }],
  });
  if (r.canceled || !r.filePath) return null;
  if (ext === 'pdf') await exportPdf(String(title), String(bodyHtml), r.filePath, opts);
  else await exportDocx(String(title), String(bodyHtml), r.filePath, opts);
  const base = path.resolve(c.root);
  const insideProject = r.filePath.startsWith(base + path.sep);
  const rel = insideProject ? relOf(c.root, r.filePath) : null;
  if (rel) expectPaths(c, rel);
  addLog({ type: 'exported', path: rel || undefined, text: rel ? undefined : `Exported “${title}” to ${shortHome(r.filePath)}` });
  if (rel) await afterChange();
  return r.filePath;
});
handle('export:reveal', (file) => {
  const c = requireProject();
  if (typeof file === 'string' && fs.existsSync(file)) shell.showItemInFolder(file);
  return !!c;
});
handle('time:get', () => requireProject().time);
handle('open:url', (url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
});
handle('pages:readAll', () => {
  const c = requireProject();
  return listPages(c.root).map((p) => {
    let html = '';
    try { html = fs.readFileSync(pageFile(c.root, p.id), 'utf8'); } catch { /* ignore */ }
    return { ...p, html };
  });
});

// ----- references and citations -----
const cite = require('./cite');
// Journal pages are fetched with Chromium's own network stack, like a normal browser visit.
// It uses its own session, separate from the app window's, whose network access stays blocked.
let lookupSession = null;
cite.setPageFetch((url, opts) => {
  if (globalThis.fetch && globalThis.fetch.__mock) return globalThis.fetch(url, opts);
  if (!lookupSession) lookupSession = session.fromPartition('rd-lookups');
  return lookupSession.fetch(url, { headers: opts.headers, redirect: 'follow', signal: opts.signal });
});
const refsPath = (root) => path.join(metaDir(root), 'references.json');
function loadRefs(c) {
  if (!c.refs) c.refs = readJSON(refsPath(c.root), { style: 'apa', bibFile: true, items: [] });
  return c.refs;
}
function saveRefs(c) {
  writeJSON(refsPath(c.root), c.refs);
  if (c.refs.bibFile) {
    const target = path.join(c.root, 'references.bib');
    const text = c.refs.items.length
      ? `% Kept up to date by Research Desk. Edit references in the app; changes here are overwritten.\n\n${cite.bibtex(c.refs.items)}`
      : '% Kept up to date by Research Desk. No references yet.\n';
    let old = null;
    try { old = fs.readFileSync(target, 'utf8'); } catch { /* none */ }
    if (old !== text) { expectPaths(c, 'references.bib'); fs.writeFileSync(target, text); }
  }
  if (win && !win.isDestroyed()) win.webContents.send('refs:update', refsSummary(c));
}
function refsSummary(c) {
  const r = loadRefs(c);
  return { style: r.style, bibFile: r.bibFile, items: r.items, styles: cite.STYLES };
}
function addRefs(c, entries, source) {
  const r = loadRefs(c);
  const taken = new Set(r.items.map((x) => x.key));
  const added = [], dupes = [];
  for (const e of entries) {
    const csl = cite.cleanCSL(e.csl);
    if (csl._pdf) delete csl._pdf;
    const dup = csl.DOI && r.items.find((x) => x.csl.DOI && x.csl.DOI.toLowerCase() === csl.DOI.toLowerCase());
    if (dup) { if (e.file && !dup.file) dup.file = e.file; dupes.push(dup); continue; }
    let key = e.key && /^[\w:.-]{1,60}$/.test(e.key) && !taken.has(e.key) ? e.key : cite.makeKey(csl, taken);
    taken.add(key);
    const item = { id: uid(), key, csl, source: e.source || source || { type: 'manual' }, added: now() };
    if (e.file) item.file = e.file;
    r.items.push(item);
    added.push(item);
  }
  if (added.length || dupes.length) saveRefs(c);
  for (const it of added) addLog({ type: 'reference', text: `Added reference ${it.key}: ${it.csl.title || ''}`.slice(0, 300) });
  return { added, dupes };
}

handle('refs:list', () => refsSummary(requireProject()));
handle('refs:add', async (input) => {
  const c = requireProject();
  const text = String(input || '').trim();
  if (!text) throw new Error('Paste a DOI, a link, a title or BibTeX.');
  if (text.startsWith('@')) {
    let parsed;
    try { parsed = cite.parseBibtex(text); } catch (e) { throw new Error('That BibTeX could not be read: ' + e.message); }
    if (!parsed.length) throw new Error('No BibTeX entries found.');
    return addRefs(c, parsed.map((p) => ({ ...p, source: { type: 'bibtex' } })));
  }
  const doi = /^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)?10\.\d{4,9}\//i.test(text) ? cite.normalizeDoi(text) : null;
  if (doi) return addRefs(c, [{ csl: await cite.fromDOI(doi), source: { type: 'doi', value: doi } }]);
  if (/^(https?:\/\/|www\.)\S+$/i.test(text) || /^[\w-]+(\.[\w-]+)+\/\S*$/.test(text)) {
    const r = await cite.fromURL(text, (buf) => cite.fromPDF(buf));
    if (r.csl) { const res = addRefs(c, [{ csl: r.csl, source: r.source }]); res.partial = r.partial; return res; }
    return { candidates: r.candidates || [], guess: r.guess || {}, error: r.error, source: r.source };
  }
  return { candidates: await cite.searchCrossref(text), guess: { title: text } };
});
handle('refs:addDoi', async (doi, extra = {}) => {
  const c = requireProject();
  const entry = { csl: await cite.fromDOI(doi), source: { type: 'doi', value: doi } };
  if (extra.file) entry.file = extra.file;
  return addRefs(c, [entry]);
});
handle('refs:addManual', (csl, key, file) => {
  const c = requireProject();
  return addRefs(c, [{ csl, key, file, source: { type: 'manual' } }]);
});
handle('refs:fromPdf', async (rel) => {
  const c = requireProject();
  const abs = inside(c.root, checkRel(rel));
  const st = fs.statSync(abs);
  if (st.size > 200 * 1024 * 1024) throw new Error('That PDF is too large to read.');
  const existing = loadRefs(c).items.find((x) => x.file === rel);
  if (existing) return { dupes: [existing], added: [] };
  const r = await cite.fromPDF(fs.readFileSync(abs));
  if (r.csl) return addRefs(c, [{ csl: r.csl, file: rel, source: { type: 'pdf', value: rel } }]);
  return { candidates: r.candidates || [], guess: r.guess || {}, error: r.error, file: rel };
});
handle('refs:update', (id, csl, key) => {
  const c = requireProject();
  const r = loadRefs(c);
  const it = r.items.find((x) => x.id === id);
  if (!it) throw new Error('Reference not found');
  if (key && key !== it.key) {
    if (!/^[\w:.-]{1,60}$/.test(key)) throw new Error('Citation keys can use letters, numbers, and : . - _ only.');
    if (r.items.some((x) => x.key === key && x.id !== id)) throw new Error(`The key “${key}” is already used.`);
    it.key = key;
  }
  it.csl = cite.cleanCSL(csl);
  saveRefs(c);
  return it;
});
handle('refs:delete', (id) => {
  const c = requireProject();
  const r = loadRefs(c);
  const it = r.items.find((x) => x.id === id);
  r.items = r.items.filter((x) => x.id !== id);
  saveRefs(c);
  if (it) addLog({ type: 'reference', text: `Removed reference ${it.key}` });
  return true;
});
handle('refs:settings', (opts) => {
  const c = requireProject();
  const r = loadRefs(c);
  if (opts && cite.STYLES.some((s) => s.id === opts.style)) r.style = opts.style;
  if (opts && typeof opts.bibFile === 'boolean') r.bibFile = opts.bibFile;
  saveRefs(c);
  return refsSummary(c);
});
handle('refs:format', (ids, style) => {
  const c = requireProject();
  const r = loadRefs(c);
  const items = ids ? ids.map((id) => r.items.find((x) => x.id === id)).filter(Boolean) : r.items;
  const st = style || r.style;
  const bib = cite.bibliography(items, st);
  const cites = cite.citations(items, st === 'chicago-notes-bibliography' ? 'chicago-author-date' : st);
  const notes = st === 'chicago-notes-bibliography' ? cite.citations(items, st) : null;
  return { style: st, numbered: cite.NUMBERED.has(st), order: bib.order, html: bib.html, cites, notes };
});
handle('refs:copy', (ids, what, style) => {
  const c = requireProject();
  const r = loadRefs(c);
  const items = ids.map((id) => r.items.find((x) => x.id === id)).filter(Boolean);
  const st = style || r.style;
  if (what === 'bibtex' || what === 'biblatex') { clipboard.writeText(cite.bibtex(items, what)); return true; }
  if (what === 'key') { clipboard.writeText(items.map((x) => `\\cite{${x.key}}`).join(', ')); return true; }
  if (what === 'intext') {
    const t = Object.values(cite.citations(items, st === 'chicago-notes-bibliography' ? 'chicago-author-date' : st)).join('; ');
    clipboard.writeText(t);
    return true;
  }
  const bib = cite.bibliography(items, st);
  const entries = bib.order.map((id) => bib.html[id]);
  const html = entries.map((e) => `<p>${e.replace(/<div class="csl-left-margin">([^<]*)<\/div><div class="csl-right-inline">/g, '$1 ').replace(/<\/?div[^>]*>/g, '')}</p>`).join('');
  const text = entries.map((e) => entitiesText(e.replace(/<div class="csl-left-margin">([^<]*)<\/div>/g, '$1 ').replace(/<[^>]+>/g, ''))).join('\n');
  clipboard.write({ text, html });
  return true;
});
function entitiesText(s) {
  return s.replace(/&#38;|&amp;/g, '&').replace(/&#60;|&lt;/g, '<').replace(/&#62;|&gt;/g, '>').replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}
handle('refs:exportBib', async (kind) => {
  const c = requireProject();
  const r = loadRefs(c);
  const ext = 'bib';
  const res = await dialog.showSaveDialog(win, {
    title: kind === 'biblatex' ? 'Export BibLaTeX' : 'Export BibTeX',
    defaultPath: path.join(c.root, kind === 'biblatex' ? 'references-biblatex.bib' : 'references-export.bib'),
    filters: [{ name: 'BibTeX', extensions: [ext] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, cite.bibtex(r.items, kind));
  return res.filePath;
});
// Formatted citations and reference list for the keys cited in a write-up, in order of first use.
handle('refs:forDocument', (keys, style) => {
  const c = requireProject();
  const r = loadRefs(c);
  const st = style || r.style;
  const items = keys.map((k) => r.items.find((x) => x.key === k)).filter(Boolean);
  const bib = cite.bibliography(items, st);
  const cites = cite.citations(items, st === 'chicago-notes-bibliography' ? 'chicago-author-date' : st);
  const notes = st === 'chicago-notes-bibliography' ? cite.citations(items, st) : null;
  const byKey = {};
  for (const it of items) byKey[it.key] = { id: it.id, cite: cites[it.id], note: notes ? notes[it.id] : null };
  return { style: st, numbered: cite.NUMBERED.has(st), notesStyle: !!notes, byKey, bibliography: bib.order.map((id) => bib.html[id]), label: st === 'chicago-notes-bibliography' || st === 'modern-language-association' ? (st === 'modern-language-association' ? 'Works Cited' : 'Bibliography') : 'References' };
});

handle('log:add', (entry) => {
  requireProject();
  const allowed = ['note', 'focus'];
  if (!entry || !allowed.includes(entry.type)) throw new Error('Bad log entry');
  return addLog({ type: entry.type, text: String(entry.text || '').slice(0, 5000) });
});

handle('notify', (title, body) => {
  if (Notification.isSupported()) new Notification({ title: String(title), body: String(body || '') }).show();
});

handle('app:readyToClose', () => {
  allowClose = true;
  closeProject();
  if (win) win.close();
});

// ---------- theme ----------
let settings = { theme: 'system' };
const THEMES = [['system', 'System (Light or Dark)'], ['light', 'Light'], ['dark', 'Dark'], ['pitch', 'Pitch Black'], ['terminal', 'Terminal']];
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function themeBg(t) {
  if (t === 'pitch') return '#000000';
  if (t === 'terminal') return '#050805';
  if (t === 'dark' || (t === 'system' && nativeTheme.shouldUseDarkColors)) return '#1b1c1e';
  return '#f6f5f2';
}
function setTheme(t) {
  if (!THEMES.some(([id]) => id === t)) return;
  settings.theme = t;
  try { writeJSON(settingsPath(), settings); } catch { /* ignore */ }
  nativeTheme.themeSource = t === 'system' ? 'system' : t === 'light' ? 'light' : 'dark';
  if (win && !win.isDestroyed()) { win.setBackgroundColor(themeBg(t)); win.webContents.send('theme', t); }
}
handle('theme:get', () => settings.theme);

// ---------- menus ----------
function sendMenu(cmd) { if (win && !win.isDestroyed()) win.webContents.send('menu', cmd); }
function buildMenu() {
  const item = (label, cmd, accelerator) => ({ label, accelerator, click: () => sendMenu(cmd) });
  const template = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        item('Add Research Folder…', 'add-project', 'CmdOrCtrl+Shift+O'),
        item('New Write-up Page…', 'new-page', 'CmdOrCtrl+N'),
        item('New Folder…', 'new-folder', 'CmdOrCtrl+Shift+N'),
        { type: 'separator' },
        item('Export Write-up as PDF…', 'export-pdf', 'CmdOrCtrl+E'),
        item('Export Write-up as Word…', 'export-docx', 'CmdOrCtrl+Shift+E'),
        { type: 'separator' },
        item('Save', 'save', 'CmdOrCtrl+S'),
        { type: 'separator' },
        item('Back to Projects', 'home', 'CmdOrCtrl+Shift+H'),
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Format',
      submenu: [
        item('Normal Text', 'p', 'CmdOrCtrl+Alt+0'),
        item('Heading 1', 'h1', 'CmdOrCtrl+Alt+1'),
        item('Heading 2', 'h2', 'CmdOrCtrl+Alt+2'),
        item('Heading 3', 'h3', 'CmdOrCtrl+Alt+3'),
        item('Quote', 'quote'),
        item('Code Block', 'code'),
        { type: 'separator' },
        item('Bold', 'bold', 'CmdOrCtrl+B'),
        item('Italic', 'italic', 'CmdOrCtrl+I'),
        item('Underline', 'underline', 'CmdOrCtrl+U'),
        item('Strikethrough', 'strike', 'CmdOrCtrl+Shift+X'),
        item('Highlight', 'highlight', 'CmdOrCtrl+Shift+Y'),
        { type: 'separator' },
        item('Bulleted List', 'ul', 'CmdOrCtrl+Shift+8'),
        item('Numbered List', 'ol', 'CmdOrCtrl+Shift+7'),
        item('Checklist', 'check', 'CmdOrCtrl+Shift+9'),
        { type: 'separator' },
        item('Clear Formatting', 'clear', 'CmdOrCtrl+\\'),
        { type: 'separator' },
        item('Page Font and Size…', 'pagefont'),
      ],
    },
    {
      label: 'Insert',
      submenu: [
        item('Table…', 'table', 'CmdOrCtrl+Alt+T'),
        item('Link to File…', 'link', 'CmdOrCtrl+K'),
        item('Citation…', 'cite', 'CmdOrCtrl+Shift+C'),
        item('Equation…', 'equation', 'Ctrl+='),
        item('Reference List (cited on this page)', 'reflist-cited'),
        item('Reference List (all references)', 'reflist-all'),
        item('Date and Time', 'date', 'CmdOrCtrl+Shift+D'),
        item('Divider', 'hr'),
        { type: 'separator' },
        item('Table Row Below', 'addrow'),
        item('Table Column Right', 'addcol'),
        item('Delete Table Row', 'delrow'),
        item('Delete Table Column', 'delcol'),
        item('Delete Table', 'deltable'),
      ],
    },
    {
      label: 'Timer',
      submenu: [
        item('Start / Pause Focus Timer', 'focus-toggle', 'CmdOrCtrl+Shift+F'),
        item('Reset Focus Timer', 'focus-reset'),
        { type: 'separator' },
        item('Add Note to Activity Log', 'log-note', 'CmdOrCtrl+Shift+L'),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Search Everything…', 'search', 'CmdOrCtrl+F'),
        item('Find File', 'find', 'CmdOrCtrl+P'),
        {
          label: 'Theme',
          submenu: THEMES.map(([id, label]) => ({ label, type: 'radio', checked: settings.theme === id, click: () => setTheme(id) })),
        },
        item('Weekly Summary', 'summary', 'CmdOrCtrl+Shift+W'),
        item('References', 'refs', 'CmdOrCtrl+Shift+R'),
        item('Show / Hide Files Panel', 'toggle-left', 'CmdOrCtrl+Alt+['),
        item('Show / Hide Activity Panel', 'toggle-right', 'CmdOrCtrl+Alt+]'),
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1020,
    minHeight: 620,
    title: 'Research Desk',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: themeBg(settings.theme),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    sendMenu('prepare-close');           // renderer saves, then calls app:readyToClose
    setTimeout(() => { if (!allowClose) { allowClose = true; closeProject(); win.close(); } }, 2500);
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  projectsPath = path.join(app.getPath('userData'), 'projects.json');
  settings = { ...settings, ...readJSON(settingsPath(), {}) };
  nativeTheme.themeSource = settings.theme === 'system' ? 'system' : settings.theme === 'light' ? 'light' : 'dark';

  // Offline by design: cancel every network request.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (_d, cb) => cb({ cancel: true }),
  );
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'notifications'));

  buildMenu();
  createWindow();
});

app.on('before-quit', () => { closeProject(); });
app.on('window-all-closed', () => app.quit());
