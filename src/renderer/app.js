'use strict';
/* Research Desk — interface. Talks to the app only through window.rd (see preload.js). */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
const svg = (markup) => { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstChild; };
const FOLDER_SVG = '<svg viewBox="0 0 16 13" width="16" height="13"><path d="M1 2.2C1 1.5 1.5 1 2.2 1h3.4l1.5 1.6h6.7c.7 0 1.2.5 1.2 1.2v7c0 .7-.5 1.2-1.2 1.2H2.2C1.5 12 1 11.5 1 10.8z" fill="currentColor" opacity=".85"/></svg>';

const state = {
  project: null,
  tree: null,
  files: new Set(),
  dirs: new Set(),
  log: [],
  pages: [],
  pageId: null,
  dirty: false,
  saveTimer: null,
  expanded: new Set(),
  sel: new Set(),
  anchor: null,
  visible: [],
  clip: null,
  tags: { files: {}, pages: {} },
  tagFilter: null,
  view: 'page',
  weekOffset: 0,
  refs: null,
  refFmt: null,
  refFilter: '',
  filter: '',
  logFilter: 'all',
  todaySeconds: 0,
  lastRange: null,
};

// ---------- formatting ----------
const pad = (n) => String(n).padStart(2, '0');
function fmtClock(s) { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}`; }
function fmtHM(s) { s = Math.floor(s || 0); const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60); return hh ? `${hh}h ${mm}m` : `${mm}m`; }
function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function dayKey(ts) { return new Date(ts).toLocaleDateString('en-CA'); }
function dayLabel(key) {
  const today = dayKey(Date.now());
  const yest = dayKey(Date.now() - 864e5);
  if (key === today) return 'Today';
  if (key === yest) return 'Yesterday';
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short', year: y === new Date().getFullYear() ? undefined : 'numeric' });
}
function timeAgo(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}
const shortPath = (p) => p.replace(/^\/Users\/[^/]+/, '~');
const errMsg = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ext(name) { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; }
const EXT_GROUP = {
  dta: 'stata', do: 'stata', ado: 'stata', gph: 'stata', ster: 'stata', dct: 'stata', sthlp: 'stata',
  smcl: 'log', log: 'log',
  docx: 'word', doc: 'word', rtf: 'word', odt: 'word', pages: 'word',
  xlsx: 'sheet', xls: 'sheet', xlsm: 'sheet', csv: 'sheet', tsv: 'sheet', numbers: 'sheet', sav: 'sheet', rds: 'sheet',
  pdf: 'pdf',
  png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', svg: 'img', tif: 'img', tiff: 'img', heic: 'img', eps: 'img',
  txt: 'text', md: 'text', tex: 'text', bib: 'text', r: 'text', py: 'text', json: 'text',
};
function badge(name, isDir) {
  if (isDir) return h('span', { class: 'badge b-dir' }, 'DIR');
  const e = ext(name);
  return h('span', { class: `badge b-${EXT_GROUP[e] || 'other'}` }, (e || 'file').slice(0, 4).toUpperCase());
}

// ---------- toast, context menu, popover, modal ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function place(el, x, y) {
  el.classList.remove('hidden');
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
}
function showCtx(e, items) {
  e.preventDefault();
  e.stopPropagation();
  hidePop();
  const m = $('#ctx');
  m.replaceChildren(...items.filter(Boolean).map((it) => it === '-'
    ? h('div', { class: 'ctx-sep' })
    : h('div', { class: 'ctx-item' + (it.danger ? ' danger' : ''), onmousedown: (ev) => ev.preventDefault(), onclick: () => { hideCtx(); it.fn(); } }, it.label)));
  place(m, e.clientX, e.clientY);
}
function hideCtx() { $('#ctx').classList.add('hidden'); }
function showPop(anchor, content) {
  hideCtx();
  const p = $('#pop');
  p.replaceChildren(content);
  const r = anchor.getBoundingClientRect();
  place(p, r.left, r.bottom + 6);
}
function hidePop() { $('#pop').classList.add('hidden'); }
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#ctx')) hideCtx();
  if (!e.target.closest('#pop') && !e.target.closest('[data-pop]')) hidePop();
});
window.addEventListener('blur', () => { hideCtx(); });

let modalClose = null;
function modal(build, opts = {}) {
  return new Promise((resolve) => {
    const wrap = $('#modalWrap');
    const box = $('#modal');
    const done = (v) => { wrap.classList.add('hidden'); box.replaceChildren(); box.className = 'modal'; modalClose = null; resolve(v); };
    modalClose = () => done(null);
    box.className = 'modal' + (opts.wide ? ' wide' : '');
    box.replaceChildren(...build(done).filter(Boolean));
    wrap.classList.remove('hidden');
    const first = box.querySelector(opts.focus || 'input:not([type=checkbox]), select, button.primary');
    if (first) setTimeout(() => {
      first.focus();
      if (opts.selectBase && first.setSelectionRange) {
        const v = first.value, dot = v.lastIndexOf('.');
        first.setSelectionRange(0, dot > 0 ? dot : v.length);
      } else if (first.select) first.select();
    }, 0);
  });
}
$('#modalWrap').addEventListener('mousedown', (e) => { if (e.target.id === 'modalWrap' && modalClose) modalClose(); });

function askText({ title, text, value = '', placeholder = '', ok = 'OK', selectBase = false }) {
  return modal((done) => {
    const input = h('input', { type: 'text', value, placeholder, spellcheck: 'false' });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value.trim() || null); });
    return [
      h('h3', {}, title), text ? h('p', {}, text) : null, input,
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => done(input.value.trim() || null) }, ok)),
    ];
  }, { selectBase });
}
function confirmBox({ title, text, ok = 'OK', danger = false }) {
  return modal((done) => [
    h('h3', {}, title), h('p', {}, text),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'),
      h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => done(true) }, ok)),
  ]).then(Boolean);
}

// ---------- clock ----------
function tickClock() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#date').textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}
tickClock();
setInterval(tickClock, 1000);

// ---------- focus timer ----------
const FOCUS_PRESETS = [[25, 5], [50, 10], [90, 15], [15, 3]];
const focus = {
  preset: JSON.parse(localStorage.getItem('focusPreset') || '[25,5]'),
  mode: 'work',
  remaining: 0,
  running: false,
  endsAt: 0,
};
focus.remaining = focus.preset[0] * 60;
function renderFocus() {
  const s = Math.max(0, Math.ceil(focus.remaining));
  $('#focusTime').textContent = `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  $('#focusMode').textContent = focus.mode === 'work' ? `Focus ${focus.preset[0]}` : 'Break';
  $('#focusPlay').classList.toggle('hidden', focus.running);
  $('#focusPause').classList.toggle('hidden', !focus.running);
  const pill = $('#focusPill');
  pill.classList.toggle('running', focus.running && focus.mode === 'work');
  pill.classList.toggle('break', focus.mode === 'break');
}
function focusToggle() {
  if (focus.running) { focus.remaining = (focus.endsAt - Date.now()) / 1000; focus.running = false; }
  else { focus.endsAt = Date.now() + focus.remaining * 1000; focus.running = true; }
  renderFocus();
}
function focusReset() {
  focus.running = false;
  focus.mode = 'work';
  focus.remaining = focus.preset[0] * 60;
  renderFocus();
}
setInterval(() => {
  if (!focus.running) return;
  focus.remaining = (focus.endsAt - Date.now()) / 1000;
  if (focus.remaining <= 0) {
    if (focus.mode === 'work') {
      const mins = focus.preset[0];
      rd.notify('Focus session done', `Nice work. Take a ${focus.preset[1]}-minute break.`);
      if (state.project) rd.log.add({ type: 'focus', text: `Completed a ${mins}-minute focus session` }).catch(() => {});
      focus.mode = 'break';
      focus.remaining = focus.preset[1] * 60;
    } else {
      rd.notify('Break is over', 'Ready for the next focus session?');
      focus.mode = 'work';
      focus.remaining = focus.preset[0] * 60;
      focus.running = false;
      renderFocus();
      return;
    }
    focus.endsAt = Date.now() + focus.remaining * 1000;
  }
  renderFocus();
}, 250);
$('#focusToggle').addEventListener('click', focusToggle);
$('#focusReset').addEventListener('click', focusReset);
$('#focusMode').setAttribute('data-pop', '');
$('#focusMode').addEventListener('click', (e) => {
  const box = h('div', {}, h('div', { class: 'pop-title' }, 'Focus length'),
    ...FOCUS_PRESETS.map(([w, b]) => h('div', {
      class: 'ctx-item', onclick: () => {
        focus.preset = [w, b];
        localStorage.setItem('focusPreset', JSON.stringify(focus.preset));
        hidePop();
        focusReset();
      },
    }, `${w} min focus · ${b} min break${w === focus.preset[0] ? '  ✓' : ''}`)));
  showPop(e.currentTarget, box);
});
renderFocus();

// New lines in the write-up become paragraphs, and stray file drops never navigate away.
document.execCommand('defaultParagraphSeparator', false, 'p');
document.addEventListener('dragover', (e) => { if (!editor.contains(e.target)) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (!editor.contains(e.target)) e.preventDefault(); });

// ---------- home ----------
async function showHome() {
  if (state.project) {
    await saveNow();
    await rd.project.close();
    state.project = null;
    state.pageId = null;
  }
  $('#workspace').classList.add('hidden');
  $('#home').classList.remove('hidden');
  $('#backBtn').classList.add('hidden');
  $('#sessionPill').classList.add('hidden');
  $('#searchBtn').classList.add('hidden');
  $('#tbTitle').textContent = 'Research Desk';
  renderHome();
}

async function renderHome() {
  const list = await rd.projects.list();
  list.sort((a, b) => (b.lastOpened || b.added || 0) - (a.lastOpened || a.added || 0));
  const grid = $('#projectGrid');
  grid.replaceChildren();
  for (const p of list) {
    const more = (e) => showCtx(e, [
      { label: 'Open', fn: () => openProject(p.id) },
      { label: 'Show in Finder', fn: () => rd.projects.reveal(p.id) },
      { label: 'Rename…', fn: async () => { const n = await askText({ title: 'Rename project', value: p.name, ok: 'Rename' }); if (n) { await rd.projects.rename(p.id, n); renderHome(); } } },
      '-',
      { label: 'Remove from Research Desk…', danger: true, fn: async () => {
        const ok = await confirmBox({ title: `Remove “${p.name}”?`, text: 'The folder and all its files stay on your Mac. Research Desk just stops showing it. Add it again any time to pick up where you left off.', ok: 'Remove', danger: true });
        if (ok) { await rd.projects.remove(p.id); renderHome(); }
      } },
    ]);
    const card = h('div', {
      class: 'card' + (p.exists ? '' : ' missing'), tabindex: '0',
      onclick: () => (p.exists ? openProject(p.id) : toast('This folder was moved or deleted. Remove it and add it again from its new place.')),
      onkeydown: (e) => { if (e.key === 'Enter') card.click(); },
      oncontextmenu: more,
    },
    h('div', { class: 'card-top' },
      h('div', { class: 'folder-ic' }, svg(FOLDER_SVG)),
      h('button', { class: 'card-more', title: 'More', onclick: (e) => { e.stopPropagation(); more(e); } }, '⋯')),
    h('div', { class: 'card-name' }, p.name),
    h('div', { class: 'card-path', title: p.path }, '‎' + shortPath(p.path)),
    h('div', { class: 'card-stats' },
      h('span', {}, 'Today ', h('b', {}, fmtHM(p.todaySeconds))),
      h('span', {}, 'Total ', h('b', {}, fmtHM(p.totalSeconds)))),
    h('div', { class: 'card-foot' }, p.exists ? (p.lastOpened ? `Opened ${timeAgo(p.lastOpened)}` : 'Not opened yet') : 'Folder not found'));
    grid.append(card);
  }
  grid.append(h('button', { class: 'card add', onclick: addProject },
    h('div', { class: 'plus' }, '+'), h('div', {}, 'Add a research folder'), h('small', {}, 'Pick the folder where your .dta, .do and log files live')));
  if (!list.length) {
    grid.prepend(h('div', { class: 'home-empty' }, 'No projects yet. Add the folder you keep your work in, and it will appear here as a project.'));
  }
}

async function addProject() {
  const p = await rd.projects.add();
  if (p) openProject(p.id);
}

// ---------- open a project ----------
async function openProject(id) {
  let res;
  try { res = await rd.project.open(id); } catch (e) { toast(errMsg(e)); renderHome(); return; }
  state.project = res.project;
  state.log = res.log;
  state.pages = res.pages;
  setTree(res.tree);
  try { state.expanded = new Set(JSON.parse(localStorage.getItem('exp:' + id) || '[]')); } catch { state.expanded = new Set(); }
  state.filter = '';
  $('#treeFilter').value = '';
  state.sel = new Set();
  state.anchor = null;
  state.clip = null;
  state.tags = res.tags || { files: {}, pages: {} };
  state.tagFilter = null;
  state.view = 'page';
  state.pageId = null;
  state.todaySeconds = 0;
  state.refFilter = '';
  try { state.refs = await rd.refs.list(); } catch { state.refs = null; }
  showEditorView();

  $('#home').classList.add('hidden');
  $('#workspace').classList.remove('hidden');
  $('#backBtn').classList.remove('hidden');
  $('#sessionPill').classList.remove('hidden');
  $('#searchBtn').classList.remove('hidden');
  $('#sessionTime').textContent = '0:00:00';
  $('#tbTitle').textContent = state.project.name;

  renderTree();
  renderPages();
  renderLog();
  const saved = localStorage.getItem('page:' + id);
  const first = state.pages.find((p) => p.id === saved) || state.pages[0];
  if (first) await openPage(first.id);
}

function setTree(tree) {
  state.tree = tree;
  state.files = new Set();
  state.dirs = new Set();
  (function walk(n) {
    for (const c of n.children) {
      if (c.type === 'dir') { state.dirs.add(c.rel); walk(c); } else state.files.add(c.rel);
    }
  })(tree);
}

// ---------- file tree ----------
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const parentOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseName = (rel) => rel.split('/').pop() || rel;
const TEXT_EXT = new Set(['do', 'ado', 'txt', 'md', 'tex', 'bib', 'r', 'rmd', 'qmd', 'py', 'ipynb', 'jl', 'm', 'sas', 'sps', 'sql',
  'csv', 'tsv', 'json', 'yaml', 'yml', 'ini', 'cfg', 'toml', 'html', 'css', 'js', 'ts', 'sh', 'xml']);
const isTextFile = (rel) => TEXT_EXT.has(ext(rel));

const TAG_PRESETS = ['raw', 'cleaned', 'draft', 'final', 'needs re-run', 'important'];
const TAG_COLORS = { raw: '#8a8f96', cleaned: '#3d7fd1', draft: '#d19a1f', final: '#2f9a5c', 'needs re-run': '#d1503d', important: '#8e5bd1' };
function tagColor(t) {
  if (TAG_COLORS[t]) return TAG_COLORS[t];
  let n = 0;
  for (const ch of t) n = (n * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${n} 45% 50%)`;
}
function tagDots(tags) {
  if (!tags || !tags.length) return null;
  return h('span', { class: 'tdots', title: 'Tags: ' + tags.join(', ') }, ...tags.slice(0, 4).map((t) => h('i', { style: `background:${tagColor(t)}` })));
}
function allUsedTags() {
  const s = new Map();
  for (const list of [...Object.values(state.tags.files), ...Object.values(state.tags.pages)]) for (const t of list) s.set(t, (s.get(t) || 0) + 1);
  return s;
}

function selfMatch(node, f, tag) {
  const tags = state.tags.files[node.rel] || [];
  if (tag && !tags.includes(tag)) return false;
  if (!f) return true;
  if (f.startsWith('#')) return tags.some((t) => t.includes(f.slice(1)));
  return (node.type === 'dir' ? node.name : node.rel).toLowerCase().includes(f);
}
function anyMatch(node, f, tag) {
  return selfMatch(node, f, tag) || (node.type === 'dir' && node.children.some((c) => anyMatch(c, f, tag)));
}

function renderTree(flash = []) {
  const box = $('#tree');
  const scroll = box.scrollTop;
  const f = state.filter.trim().toLowerCase();
  const tag = state.tagFilter;
  const filtering = !!(f || tag);
  const today = startOfToday();
  const rows = [];
  state.visible = [];
  (function walk(node, depth) {
    for (const ch of node.children) {
      const isDir = ch.type === 'dir';
      if (filtering && !anyMatch(ch, f, tag)) continue;
      const open = isDir && (filtering ? ch.children.some((c) => anyMatch(c, f, tag)) || state.expanded.has(ch.rel) : state.expanded.has(ch.rel));
      state.visible.push(ch.rel);
      rows.push(treeRow(ch, depth, open, today, flash.includes(ch.rel)));
      if (open) walk(ch, depth + 1);
    }
  })(state.tree, 0);
  box.replaceChildren(...rows);
  if (!rows.length) box.append(h('div', { class: 'empty' }, filtering ? 'No files match.' : 'This folder is empty. Drag files here from Finder, or right-click to make a folder.'));
  box.scrollTop = scroll;
  renderTagChips();
}

function renderTagChips() {
  const used = new Map();
  for (const list of Object.values(state.tags.files)) for (const t of list) used.set(t, (used.get(t) || 0) + 1);
  const box = $('#tagChips');
  if (state.tagFilter && !used.has(state.tagFilter)) state.tagFilter = null;
  box.classList.toggle('hidden', !used.size);
  box.replaceChildren(...[...used.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => h('button', {
    class: 'tchip' + (state.tagFilter === t ? ' on' : ''), style: `--c:${tagColor(t)}`, title: `Show only files tagged “${t}”`,
    onclick: () => { state.tagFilter = state.tagFilter === t ? null : t; renderTree(); },
  }, h('i'), t, h('small', {}, n))));
}

function treeRow(node, depth, open, today, flash) {
  const isDir = node.type === 'dir';
  const cut = state.clip && state.clip.mode === 'cut' && state.clip.rels.includes(node.rel);
  const el = h('div', {
    class: 'trow' + (state.sel.has(node.rel) ? ' selected' : '') + (flash ? ' flash' : '') + (cut ? ' cut' : ''),
    draggable: 'true', title: node.rel, 'data-rel': node.rel, style: `padding-left:${8 + depth * 14}px`,
  },
  isDir ? h('span', { class: 'chev' + (open ? ' open' : '') }, '›') : h('span', { class: 'chev-sp' }),
  isDir ? h('span', { class: 'ficon' }, svg(FOLDER_SVG)) : badge(node.name),
  h('span', { class: 'tname' }, node.name),
  tagDots(state.tags.files[node.rel]),
  !isDir && node.mtime >= today ? h('span', { class: 'rdot', title: `Changed today at ${fmtTime(node.mtime)}` }) : null);

  el.addEventListener('click', (e) => {
    $('#tree').focus({ preventScroll: true });
    selectRow(node, e);
  });
  el.addEventListener('dblclick', (e) => { if (!isDir && !e.metaKey && !e.shiftKey) openFile(node.rel); });
  el.addEventListener('contextmenu', (e) => {
    if (!state.sel.has(node.rel)) { state.sel = new Set([node.rel]); state.anchor = node.rel; renderTree(); }
    showCtx(e, selectionMenu([...state.sel]));
  });
  el.addEventListener('dragstart', (e) => {
    const rels = state.sel.has(node.rel) ? [...state.sel] : [node.rel];
    e.dataTransfer.setData('application/x-rd-paths', JSON.stringify(rels));
    e.dataTransfer.setData('text/plain', rels.join('\n'));
    e.dataTransfer.effectAllowed = 'copyMove';
  });
  const dest = isDir ? node.rel : parentOf(node.rel);
  el.addEventListener('dragover', (e) => treeDragOver(e, el));
  el.addEventListener('dragleave', () => el.classList.remove('droptarget'));
  el.addEventListener('drop', (e) => { el.classList.remove('droptarget'); handleTreeDrop(e, dest); });
  return el;
}

function treeDragOver(e, el) {
  const types = [...e.dataTransfer.types];
  if (!types.includes('application/x-rd-paths') && !types.includes('Files')) return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = types.includes('Files') || e.altKey ? 'copy' : 'move';
  $$('.trow.droptarget').forEach((r) => r !== el && r.classList.remove('droptarget'));
  if (el) el.classList.add('droptarget');
}
async function handleTreeDrop(e, destRel) {
  e.preventDefault();
  e.stopPropagation();
  $$('.trow.droptarget').forEach((r) => r.classList.remove('droptarget'));
  $('#tree').classList.remove('droptarget');
  const internal = e.dataTransfer.getData('application/x-rd-paths');
  const files = [...e.dataTransfer.files];
  const copy = e.altKey;
  try {
    if (internal) {
      const rels = JSON.parse(internal);
      const out = copy ? await rd.files.copy(rels, destRel) : await rd.files.move(rels, destRel);
      afterFileOp(out, destRel);
    } else if (files.length) {
      const out = await rd.files.importFiles(files, destRel);
      afterFileOp(out, destRel);
      if (out.length) toast(`Added ${out.length} item${out.length > 1 ? 's' : ''} to ${destRel || state.project.name}`);
    }
  } catch (err) { toast(errMsg(err)); }
}
function afterFileOp(rels, destRel) {
  if (destRel) expandTo(destRel + '/x');
  if (rels && rels.length) { state.sel = new Set(rels); state.anchor = rels[0]; }
  saveExpanded();
}
const tree = $('#tree');
tree.addEventListener('dragover', (e) => { treeDragOver(e, null); tree.classList.add('droptarget'); });
tree.addEventListener('dragleave', (e) => { if (!tree.contains(e.relatedTarget)) tree.classList.remove('droptarget'); });
tree.addEventListener('drop', (e) => handleTreeDrop(e, ''));
tree.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.trow')) return;
  state.sel = new Set();
  renderTree();
  showCtx(e, [
    { label: 'New Folder…', fn: () => newFolder('') },
    { label: 'New Text File…', fn: () => newTextFile('') },
    state.clip ? { label: `Paste ${state.clip.rels.length} item${state.clip.rels.length > 1 ? 's' : ''}`, fn: () => paste('') } : null,
    '-',
    { label: 'Show Project in Finder', fn: () => rd.files.reveal('.') },
    { label: 'Refresh', fn: () => rd.files.refresh() },
  ]);
});
tree.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.trow') && e.button === 0) { state.sel = new Set(); renderTree(); }
});

function selectRow(node, e) {
  const rel = node.rel;
  if (e.metaKey) {
    if (state.sel.has(rel)) state.sel.delete(rel); else state.sel.add(rel);
    state.anchor = rel;
  } else if (e.shiftKey && state.anchor) {
    const a = state.visible.indexOf(state.anchor), b = state.visible.indexOf(rel);
    if (a >= 0 && b >= 0) state.sel = new Set(state.visible.slice(Math.min(a, b), Math.max(a, b) + 1));
  } else {
    state.sel = new Set([rel]);
    state.anchor = rel;
    if (node.type === 'dir') toggleDir(rel);
  }
  renderTree();
}
function toggleDir(rel, force) {
  const open = force !== undefined ? force : !state.expanded.has(rel);
  if (open) state.expanded.add(rel); else state.expanded.delete(rel);
  saveExpanded();
}
function saveExpanded() { if (state.project) localStorage.setItem('exp:' + state.project.id, JSON.stringify([...state.expanded])); }
function expandTo(rel) {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) state.expanded.add(parts.slice(0, i).join('/'));
}
function renamePrefix(set, from, to) {
  for (const r of [...set]) {
    if (r === from || r.startsWith(from + '/')) { set.delete(r); set.add(to + r.slice(from.length)); }
  }
}
function revealInTree(rel) {
  state.filter = '';
  $('#treeFilter').value = '';
  state.tagFilter = null;
  expandTo(rel);
  state.sel = new Set([rel]);
  state.anchor = rel;
  if (ws.classList.contains('no-left')) togglePanel('left');
  renderTree();
  const row = $(`.trow[data-rel="${CSS.escape(rel)}"]`);
  if (row) { row.scrollIntoView({ block: 'center' }); row.classList.add('flash'); }
}
function targetDir() {
  const r = [...state.sel][0];
  if (!r) return '';
  return state.dirs.has(r) ? r : parentOf(r);
}

function selectionMenu(rels) {
  const one = rels.length === 1 ? rels[0] : null;
  const isDir = !!one && state.dirs.has(one);
  const n = rels.length;
  const items = [];
  if (one) items.push({ label: isDir ? 'Open in Finder' : 'Open', fn: () => openFile(one) });
  else items.push({ label: `Open ${n} Items`, fn: () => rels.filter((r) => !state.dirs.has(r)).forEach(openFile) });
  items.push({ label: 'Show in Finder', fn: () => rd.files.reveal(rels[0]) });
  items.push('-');
  if (isDir) {
    items.push({ label: 'New Folder Inside…', fn: () => newFolder(one) });
    items.push({ label: 'New Text File Inside…', fn: () => newTextFile(one) });
    items.push('-');
  }
  if (one) items.push({ label: 'Rename…', fn: () => renameItem(one) });
  items.push({ label: 'Duplicate', fn: () => duplicate(rels) });
  items.push({ label: 'Copy', fn: () => setClip('copy', rels) });
  items.push({ label: 'Cut', fn: () => setClip('cut', rels) });
  if (state.clip && one) items.push({ label: `Paste ${state.clip.rels.length} Item${state.clip.rels.length > 1 ? 's' : ''} Here`, fn: () => paste(isDir ? one : parentOf(one)) });
  items.push({ label: 'Move to…', fn: () => moveTo(rels) });
  items.push('-');
  items.push({ label: n > 1 ? `Insert ${n} Links in Write-up` : 'Insert Link in Write-up', fn: () => insertChips(rels) });
  if (one) items.push({ label: 'Copy Full Path', fn: async () => { await rd.files.copyPath(one); toast('Path copied'); } });
  items.push({ label: n > 1 ? `Tag ${n} Items…` : 'Tags…', fn: () => editTags('files', rels) });
  if (one && !isDir && isTextFile(one)) items.push({ label: 'Version History…', fn: () => showHistory(one) });
  const pdfs = rels.filter((r) => ext(r) === 'pdf');
  if (pdfs.length) items.push({ label: pdfs.length > 1 ? `Create ${pdfs.length} Citations` : 'Create Citation', fn: async () => { for (const p of pdfs) await citeFromPdf(p); } });
  items.push('-');
  items.push({ label: 'Move to Trash', danger: true, fn: () => trashItems(rels) });
  return items;
}

function fileMenu(rel, isDir) {
  // Used for links in the write-up and the activity log.
  return [
    { label: isDir ? 'Open in Finder' : 'Open', fn: () => openFile(rel) },
    { label: 'Show in Finder', fn: () => rd.files.reveal(rel) },
    { label: 'Show in Files Panel', fn: () => revealInTree(rel) },
    '-',
    { label: 'Insert Link in Write-up', fn: () => insertChips([rel]) },
    { label: 'Copy Full Path', fn: async () => { await rd.files.copyPath(rel); toast('Path copied'); } },
    !isDir && isTextFile(rel) ? { label: 'Version History…', fn: () => showHistory(rel) } : null,
  ];
}

async function openFile(rel) {
  const err = await rd.files.open(rel).catch((e) => errMsg(e));
  if (err) toast(err);
}

// ----- file actions -----
async function newFolder(parent = targetDir()) {
  const name = await askText({ title: 'New folder', text: `Inside ${parent || state.project.name}`, value: 'New folder', ok: 'Create' });
  if (!name) return;
  try {
    const rel = await rd.files.mkdir(parent, name);
    expandTo(rel);
    state.sel = new Set([rel]);
    state.anchor = rel;
    saveExpanded();
    renderTree();
  } catch (e) { toast(errMsg(e)); }
}
async function newTextFile(parent = targetDir()) {
  const name = await askText({ title: 'New text file', text: `Inside ${parent || state.project.name}. Include the extension, e.g. notes.txt or cleaning.do`, value: 'notes.txt', ok: 'Create', selectBase: true });
  if (!name) return;
  try {
    const rel = await rd.files.newFile(parent, name);
    expandTo(rel);
    state.sel = new Set([rel]);
    saveExpanded();
    renderTree();
  } catch (e) { toast(errMsg(e)); }
}
async function renameItem(rel) {
  const old = baseName(rel);
  const name = await askText({ title: 'Rename', value: old, ok: 'Rename', selectBase: !state.dirs.has(rel) });
  if (!name || name === old) return;
  try {
    const to = await rd.files.rename(rel, name);
    renamePrefix(state.expanded, rel, to);
    saveExpanded();
    state.sel = new Set([to]);
    state.anchor = to;
    renderTree();
  } catch (e) { toast(errMsg(e)); }
}
async function duplicate(rels) {
  try {
    const out = [];
    for (const r of rels) out.push(...await rd.files.copy([r], parentOf(r)));
    afterFileOp(out, '');
  } catch (e) { toast(errMsg(e)); }
}
function setClip(mode, rels) {
  state.clip = { mode, rels: [...rels] };
  toast(`${rels.length} item${rels.length > 1 ? 's' : ''} ${mode === 'cut' ? 'cut' : 'copied'}. Select a folder and paste with ⌘V.`);
  renderTree();
}
async function paste(dest = targetDir()) {
  const clip = state.clip;
  if (!clip) return;
  try {
    const out = clip.mode === 'cut' ? await rd.files.move(clip.rels, dest) : await rd.files.copy(clip.rels, dest);
    if (clip.mode === 'cut') state.clip = null;
    afterFileOp(out, dest);
    renderTree();
  } catch (e) { toast(errMsg(e)); }
}
async function moveTo(rels) {
  const dirs = ['', ...[...state.dirs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))]
    .filter((d) => !rels.some((r) => d === r || d.startsWith(r + '/')));
  const dest = await modal((done) => {
    const input = h('input', { type: 'search', placeholder: 'Find a folder…', spellcheck: 'false' });
    const list = h('div', { class: 'picker-list' });
    let active = 0, shown = [];
    const draw = () => {
      const f = input.value.trim().toLowerCase();
      shown = dirs.filter((d) => !f || d.toLowerCase().includes(f));
      active = Math.min(active, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((d, i) => h('div', { class: 'picker-row' + (i === active ? ' active' : ''), onclick: () => done({ d }) },
        h('span', { class: 'ficon' }, svg(FOLDER_SVG)), h('span', { class: 'pr-path' }, d || `${state.project.name} (top level)`))));
    };
    input.addEventListener('input', () => { active = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { active = Math.min(active + 1, shown.length - 1); draw(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); draw(); e.preventDefault(); }
      if (e.key === 'Enter' && shown[active] !== undefined) done({ d: shown[active] });
    });
    draw();
    return [h('h3', {}, rels.length > 1 ? `Move ${rels.length} items to…` : `Move “${baseName(rels[0])}” to…`), input, list,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'))];
  });
  if (!dest) return;
  try { afterFileOp(await rd.files.move(rels, dest.d), dest.d); renderTree(); } catch (e) { toast(errMsg(e)); }
}
async function trashItems(rels) {
  if (!rels.length) return;
  const what = rels.length === 1 ? `“${baseName(rels[0])}”` : `${rels.length} items`;
  const folder = rels.some((r) => state.dirs.has(r));
  const ok = await confirmBox({
    title: `Move ${what} to the Trash?`,
    text: `${folder ? 'Folders go with everything inside them. ' : ''}You can get ${rels.length === 1 ? 'it' : 'them'} back from the Trash in the Dock.`,
    ok: 'Move to Trash', danger: true,
  });
  if (!ok) return;
  try {
    await rd.files.trash(rels);
    state.sel = new Set();
    if (state.clip) state.clip.rels = state.clip.rels.filter((r) => !rels.includes(r));
  } catch (e) { toast(errMsg(e)); }
}

// Keyboard in the Files panel, Finder-style.
tree.addEventListener('keydown', (e) => {
  const sel = [...state.sel];
  const one = sel.length === 1 ? sel[0] : null;
  const mod = e.metaKey || e.ctrlKey;
  if ((e.key === 'Backspace' && mod) || e.key === 'Delete') { e.preventDefault(); trashItems(sel); return; }
  if (e.key === 'Enter' && one) { e.preventDefault(); renameItem(one); return; }
  if (mod && e.key.toLowerCase() === 'd' && sel.length) { e.preventDefault(); duplicate(sel); return; }
  if (mod && e.key.toLowerCase() === 'o' && one) { e.preventDefault(); openFile(one); return; }
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); state.sel = new Set(state.visible); renderTree(); return; }
  if (mod && e.key.toLowerCase() === 'c' && sel.length) { e.preventDefault(); setClip('copy', sel); return; }
  if (mod && e.key.toLowerCase() === 'x' && sel.length) { e.preventDefault(); setClip('cut', sel); return; }
  if (mod && e.key.toLowerCase() === 'v' && state.clip) { e.preventDefault(); state.pasteAt = Date.now(); paste(); return; }
  if (['ArrowDown', 'ArrowUp'].includes(e.key) && state.visible.length) {
    e.preventDefault();
    const cur = state.anchor ? state.visible.indexOf(state.anchor) : -1;
    const next = Math.max(0, Math.min(state.visible.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
    const rel = state.visible[next];
    if (e.shiftKey && state.anchor) state.sel.add(rel); else state.sel = new Set([rel]);
    state.anchor = rel;
    renderTree();
    const row = $(`.trow[data-rel="${CSS.escape(rel)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (['ArrowRight', 'ArrowLeft'].includes(e.key) && one && state.dirs.has(one)) {
    e.preventDefault();
    toggleDir(one, e.key === 'ArrowRight');
    renderTree();
  }
});
// The Edit menu's Copy / Cut / Paste also work on files when the Files panel is focused.
for (const evName of ['copy', 'cut', 'paste']) {
  document.addEventListener(evName, (e) => {
    if (document.activeElement !== tree) return;
    e.preventDefault();
    const sel = [...state.sel];
    if (evName === 'paste') { if (state.clip && Date.now() - (state.pasteAt || 0) > 400) paste(); return; }
    if (sel.length) setClip(evName, sel);
  });
}

$('#treeFilter').addEventListener('input', (e) => { state.filter = e.target.value; renderTree(); });
$('#treeFilter').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; state.filter = ''; renderTree(); e.target.blur(); }
  if (e.key === 'Enter') {
    const f = state.filter.trim().toLowerCase();
    const hit = [...state.files].find((r) => r.toLowerCase().includes(f));
    if (hit) openFile(hit);
  }
});
$('#refreshBtn').addEventListener('click', () => rd.files.refresh());
$('#revealRootBtn').addEventListener('click', () => rd.files.reveal('.'));
$('#newFolderBtn').addEventListener('click', () => newFolder());

rd.on('tree:update', ({ tree: t, changed }) => {
  if (!state.project) return;
  const before = new Set(state.files);
  setTree(t);
  const fresh = changed ? [...state.files].filter((f) => !before.has(f)) : [];
  for (const f of fresh) expandTo(f);
  for (const r of [...state.sel]) if (!state.files.has(r) && !state.dirs.has(r)) state.sel.delete(r);
  renderTree(fresh);
  refreshChips();
  renderLog();
});
rd.on('tags:update', (tags) => { state.tags = tags; renderTree(); renderPages(); });
rd.on('links:update', ({ from, to }) => {
  let changed = false;
  for (const c of $$('.file-link', editor)) {
    const p = c.getAttribute('data-path');
    if (p === from || p.startsWith(from + '/')) {
      c.replaceWith(makeChip(to + p.slice(from.length)));
      changed = true;
    }
  }
  if (changed) { refreshChips(); scheduleSave(); }
});

// ----- tags -----
async function editTags(kind, keys) {
  const store = state.tags[kind];
  const names = new Set([...TAG_PRESETS, ...allUsedTags().keys()]);
  const label = kind === 'pages'
    ? `Tags for “${(state.pages.find((p) => p.id === keys[0]) || {}).title || 'page'}”`
    : keys.length === 1 ? `Tags for “${baseName(keys[0])}”` : `Tags for ${keys.length} items`;
  const result = await modal((done) => {
    const rows = [];
    const list = h('div', { class: 'tag-list' });
    const addRow = (t, checked, partial) => {
      const cb = h('input', { type: 'checkbox' });
      cb.checked = checked;
      cb.indeterminate = partial;
      rows.push({ t, cb });
      list.append(h('label', { class: 'tag-row' }, cb, h('span', { class: 'tag-pill', style: `--c:${tagColor(t)}` }, t)));
    };
    for (const t of names) {
      const have = keys.filter((k) => (store[k] || []).includes(t)).length;
      addRow(t, have === keys.length, have > 0 && have < keys.length);
    }
    const custom = h('input', { type: 'text', placeholder: 'New tag, e.g. chapter 2', spellcheck: 'false' });
    const add = () => {
      const t = custom.value.trim().toLowerCase().slice(0, 30);
      if (!t) return;
      const ex = rows.find((r) => r.t === t);
      if (ex) { ex.cb.checked = true; ex.cb.indeterminate = false; } else addRow(t, true, false);
      custom.value = '';
    };
    custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    return [h('h3', {}, label), list,
      h('div', { class: 'tag-add' }, custom, h('button', { class: 'btn', onclick: add }, 'Add')),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => { add(); done(rows.map((r) => ({ t: r.t, on: r.cb.indeterminate ? null : r.cb.checked }))); } }, 'Save'))];
  }, { focus: 'input[type=text]' });
  if (!result) return;
  try {
    for (const k of keys) {
      const tags = new Set(store[k] || []);
      for (const r of result) { if (r.on === null) continue; if (r.on) tags.add(r.t); else tags.delete(r.t); }
      state.tags = await rd.tags.set(kind, k, [...tags]);
    }
  } catch (e) { toast(errMsg(e)); }
  renderTree();
  renderPages();
}

// ---------- write-up pages ----------
function renderPages() {
  const icon = (m) => svg(m);
  const groupHead = (label, kind, title) => h('div', { class: 'section-head group-head' },
    h('span', {}, label),
    kind ? h('button', { class: 'icon-btn', title, onclick: () => newPage(kind) }, '+') : null);
  const nRefs = state.refs && state.refs.items ? state.refs.items.length : 0;
  const summaryRow = h('div', {
    class: 'prow special' + (state.view === 'summary' ? ' active' : ''), title: 'Hours, files and notes for the week',
    onclick: () => showSummary(state.view === 'summary' ? state.weekOffset : 0),
  }, h('span', { class: 'picon' }, icon('<svg viewBox="0 0 16 16" width="13" height="13"><path d="M2.5 13.5V8M6.2 13.5V4.5M9.8 13.5V7M13.5 13.5V2.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>')), h('span', { class: 'pname' }, 'Weekly summary'));
  const refsRow = h('div', {
    class: 'prow special' + (state.view === 'refs' ? ' active' : ''), title: 'Citations for this project (⌘⇧R)',
    onclick: () => showRefs(),
  }, h('span', { class: 'picon' }, '❝'), h('span', { class: 'pname' }, 'References'), nRefs ? h('span', { class: 'pcount' }, nRefs) : null);
  const pageRow = (p) => h('div', {
    class: 'prow' + (p.id === state.pageId && state.view === 'page' ? ' active' : ''),
    title: `Last edited ${timeAgo(p.updated)}`,
    onclick: () => openPage(p.id),
    oncontextmenu: (e) => showCtx(e, [
      { label: 'Rename…', fn: () => renamePage(p) },
      { label: 'Tags…', fn: () => editTags('pages', [p.id]) },
      { label: p.kind === 'draft' ? 'Move to Research Notes' : 'Move to Write-ups', fn: async () => { const u = await rd.pages.setKind(p.id, p.kind === 'draft' ? 'notes' : 'draft'); if (u) p.kind = u.kind; renderPages(); } },
      '-',
      { label: 'Export as PDF…', fn: async () => { await openPage(p.id); exportPage('pdf'); } },
      { label: 'Export as Word…', fn: async () => { await openPage(p.id); exportPage('docx'); } },
      '-',
      { label: 'Delete Page…', danger: true, fn: () => deletePage(p) },
    ]),
  }, h('span', { class: 'picon' }, p.kind === 'draft' ? '✎' : '¶'), h('span', { class: 'pname' }, p.title), tagDots(state.tags.pages[p.id]));
  const notes = state.pages.filter((p) => p.kind !== 'draft');
  const drafts = state.pages.filter((p) => p.kind === 'draft');
  $('#pages').replaceChildren(...[
    groupHead('Project'), summaryRow, refsRow,
    groupHead('Research notes', 'notes', 'New notes page'),
    ...notes.map(pageRow),
    notes.length ? null : h('div', { class: 'pempty' }, 'Tracking, run logs and reading notes'),
    groupHead('Write-ups', 'draft', 'New write-up (⌘N)'),
    ...drafts.map(pageRow),
    drafts.length ? null : h('div', { class: 'pempty', onclick: () => newPage('draft') }, '+ Start a draft: paper, chapter or report'),
  ].filter(Boolean));
  for (const n of [...$('#pages').childNodes]) if (n.nodeType === 3) n.remove();
}

function showEditorView() {
  state.view = 'page';
  $('#summaryView').classList.add('hidden');
  $('#refsView').classList.add('hidden');
  $('#toolbar').classList.remove('hidden');
  $('#editorScroll').classList.remove('hidden');
}

async function openPage(id) {
  if (state.pageId === id && state.view === 'page') return;
  if (state.view !== 'page') showEditorView();
  if (state.pageId === id) { renderPages(); return; }
  await saveNow();
  const html = await rd.pages.read(id);
  state.pageId = id;
  localStorage.setItem('page:' + state.project.id, id);
  editor.innerHTML = sanitize(html);
  applyPageStyle(state.pages.find((x) => x.id === id));
  if ($('.tb-tab.active') && $('.tb-tab.active').dataset.tab === 'equation') { eq.editing = null; eq.tex = ''; showTab('home'); }
  refreshChips();
  refreshCites();
  renderPages();
  setSaveState('Saved');
  $('#editorScroll').scrollTop = 0;
}

// ----- export -----
async function exportBody(format) {
  await refreshBibBlocks();
  const clone = editor.cloneNode(true);
  const origMath = $$('.math', editor);
  const cloneMath = $$('.math', clone);
  for (let i = 0; i < cloneMath.length; i++) {
    const m = cloneMath[i];
    const display = m.getAttribute('data-display') === '1';
    if (format === 'docx') {
      let img = null;
      try { img = await mathToImg(origMath[i]); } catch { img = null; }
      const el = img
        ? Object.assign(document.createElement('img'), { src: img.src, width: img.w, height: img.h, alt: m.getAttribute('data-tex') })
        : Object.assign(document.createElement('code'), { textContent: m.getAttribute('data-tex') });
      if (display) { const p = document.createElement('p'); p.setAttribute('style', 'text-align:center'); p.append(el); m.replaceWith(p); } else m.replaceWith(el);
    } else {
      const wrap = document.createElement(display ? 'div' : 'span');
      wrap.setAttribute('style', display ? 'text-align:center;margin:8pt 0' : 'display:inline-block;vertical-align:middle');
      wrap.append(...m.childNodes);
      m.replaceWith(wrap);
    }
  }
  const hasBlock = !!clone.querySelector('.bib-block');
  let refsHtml = await citationsForExport(clone);
  if (hasBlock) {
    refsHtml = refsHtml.replace(/<h2>(References|Works Cited|Bibliography)<\/h2>[\s\S]*$/, '');
    for (const b of $$('.bib-block', clone)) {
      if (!b.querySelector('.bib-entry')) { b.remove(); continue; }
      const out = document.createElement('div');
      out.innerHTML = `<h2>${escapeHTML(b.querySelector('h2').textContent)}</h2>` +
        [...b.querySelectorAll('.bib-entry')].map((p) => `<p class="ref-entry">${p.innerHTML.replace(/<div class="csl-left-margin">([^<]*)<\/div><div class="csl-right-inline">/g, '$1 ').replace(/<\/?div[^>]*>/g, '')}</p>`).join('');
      b.replaceWith(...out.childNodes);
    }
  }
  for (const c of $$('.file-link', clone)) {
    const code = document.createElement('code');
    code.textContent = c.getAttribute('data-path');
    c.replaceWith(code);
  }
  for (const ul of $$('ul.checklist', clone)) {
    for (const li of ul.children) {
      li.insertBefore(document.createTextNode(li.getAttribute('data-checked') === 'true' ? '☑ ' : '☐ '), li.firstChild);
      li.removeAttribute('data-checked');
    }
    ul.removeAttribute('class');
    ul.setAttribute('style', 'list-style:none;padding-left:4pt');
  }
  return clone.innerHTML + refsHtml;
}
async function exportPage(format) {
  if (!state.pageId || state.view !== 'page') { toast('Open a write-up page to export it.'); return; }
  await saveNow();
  const p = state.pages.find((x) => x.id === state.pageId);
  let html;
  try { html = await exportBody(format); } catch (e) { toast('Could not prepare the page for export: ' + errMsg(e)); return; }
  if (format === 'docx') html = html.replace(/<mark>/g, '<span style="background-color:#fff1a8">').replace(/<\/mark>/g, '</span>');
  try {
    setSaveState('Exporting…');
    const file = await rd.exportDoc(format, p ? p.title : 'Write-up', html, { font: p && p.font ? FONT_STACK.get(p.font) : '', fontName: p && p.font ? p.font : '', size: p && p.size ? p.size : null });
    setSaveState('Saved');
    if (file) toast(`Exported to ${shortPath(file)}`);
  } catch (e) { setSaveState('Saved'); toast('Export failed: ' + errMsg(e)); }
}
$('#exportBtn').setAttribute('data-pop', '');
$('#exportBtn').addEventListener('click', (e) => {
  showPop(e.currentTarget, h('div', {},
    h('div', { class: 'pop-title' }, 'Export this page'),
    h('div', { class: 'ctx-item', onclick: () => { hidePop(); exportPage('pdf'); } }, 'PDF document…'),
    h('div', { class: 'ctx-item', onclick: () => { hidePop(); exportPage('docx'); } }, 'Word document (.docx)…')));
});

// ----- search everything -----
function highlightText(text, q) {
  const out = [];
  const lower = text.toLowerCase(), ql = q.toLowerCase();
  let i = 0;
  if (!ql) return [text];
  for (;;) {
    const j = lower.indexOf(ql, i);
    if (j < 0) { out.push(text.slice(i)); break; }
    out.push(text.slice(i, j), h('mark', {}, text.slice(j, j + ql.length)));
    i = j + ql.length;
  }
  return out;
}
function logText(e) {
  const m = LOG_META[e.type] || { label: e.type };
  return e.path ? `${m.label} ${e.path}${e.path2 ? ' (' + e.path2 + ')' : ''}` : (e.text || m.label);
}
function findInEditor(q) {
  const ql = q.toLowerCase();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.textContent.toLowerCase().indexOf(ql);
    if (i >= 0) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + q.length);
      editor.focus();
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      n.parentElement.scrollIntoView({ block: 'center' });
      return;
    }
  }
}
function showLogEntry(id) {
  state.logFilter = 'all';
  $$('#logFilters .chip').forEach((x) => x.classList.toggle('active', x.dataset.f === 'all'));
  if (ws.classList.contains('no-right')) togglePanel('right');
  renderLog();
  const el = $(`.li[data-id="${CSS.escape(id)}"]`);
  if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
}
async function searchAll() {
  if (!state.project) return;
  await saveNow();
  const sel = getSelection().toString().trim();
  await modal((done) => {
    const input = h('input', { type: 'search', placeholder: 'Search write-ups, file names and the activity log   (#final finds tags)', spellcheck: 'false', value: sel.length < 60 ? sel : '' });
    const out = h('div', { class: 'search-results' }, h('div', { class: 'empty' }, 'Type at least 2 letters.'));
    let timer, seq = 0;
    const head = (t) => h('div', { class: 'sr-head' }, t);
    const run = async () => {
      const q = input.value.trim();
      const my = ++seq;
      if (q.length < 2) { out.replaceChildren(h('div', { class: 'empty' }, 'Type at least 2 letters.')); return; }
      const r = await rd.search(q);
      if (my !== seq) return;
      const qq = q.startsWith('#') ? '' : q;
      const g = [];
      if (r.pages.length) {
        g.push(head(`Pages · ${r.pages.length}`));
        for (const p of r.pages) {
          g.push(h('div', { class: 'sr-row', onclick: async () => { done(); await openPage(p.id); if (qq) findInEditor(qq); } },
            h('div', { class: 'sr-title' }, '¶ ', ...highlightText(p.title, qq), tagDots(state.tags.pages[p.id])),
            ...p.snippets.map((s) => h('div', { class: 'sr-snip' }, ...highlightText(s, qq)))));
        }
      }
      if (r.refs && r.refs.length) {
        g.push(head(`References · ${r.refs.length}`));
        for (const x of r.refs) g.push(h('div', { class: 'sr-row', onclick: () => { done(); showRefs(x.id); } }, h('div', { class: 'sr-title' }, '❝ ', ...highlightText(x.title, qq)), h('div', { class: 'sr-snip' }, ...highlightText(x.key, qq))));
      }
      if (r.files.length) {
        g.push(head(`Files · ${r.files.length}${r.files.length >= 80 ? '+' : ''}`));
        for (const f of r.files) {
          g.push(h('div', { class: 'sr-row sr-file', onclick: () => { done(); revealInTree(f.rel); } },
            badge(baseName(f.rel), f.dir), h('span', { class: 'pr-path' }, ...highlightText(f.rel, qq)), tagDots(state.tags.files[f.rel]),
            h('button', { class: 'sr-open', onclick: (e) => { e.stopPropagation(); done(); openFile(f.rel); } }, f.dir ? 'Finder' : 'Open')));
        }
      }
      if (r.log.length) {
        g.push(head(`Activity log · ${r.log.length}`));
        for (const e of r.log) {
          g.push(h('div', { class: 'sr-row sr-log', onclick: () => { done(); showLogEntry(e.id); } },
            h('span', { class: 'sr-when' }, `${dayLabel(dayKey(e.ts))}, ${fmtTime(e.ts)}`), h('span', {}, ...highlightText(logText(e), qq))));
        }
      }
      if (!g.length) g.push(h('div', { class: 'empty' }, 'Nothing found.'));
      out.replaceChildren(...g);
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 140); });
    if (input.value) setTimeout(run, 0);
    return [h('h3', {}, 'Search everything'), input, out];
  }, { wide: true });
}

// ----- version history -----
function diffLines(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  let mid = A.length + B.length > 8000 ? null : myers(A, B);
  if (!mid) mid = [...A.map((s) => ({ t: '-', s })), ...B.map((s) => ({ t: '+', s }))];
  return [...a.slice(0, pre).map((s) => ({ t: ' ', s })), ...mid, ...a.slice(a.length - suf).map((s) => ({ t: ' ', s }))];
}
function myers(a, b) {
  const n = a.length, m = b.length, max = n + m;
  if (!max) return [];
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    if (d > 1500) return null;
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d);
    }
  }
  return null;
}
function backtrack(trace, a, b, dEnd) {
  let x = a.length, y = b.length;
  const out = [];
  for (let d = dEnd; d > 0; d--) {
    const vs = trace[d];
    const get = (k) => vs[k + d + 1];
    const k = x - y;
    const pk = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
    const px = get(pk), py = px - pk;
    while (x > px && y > py) { out.push({ t: ' ', s: a[x - 1] }); x--; y--; }
    if (x === px) out.push({ t: '+', s: b[y - 1] }); else out.push({ t: '-', s: a[x - 1] });
    x = px; y = py;
  }
  while (x > 0 && y > 0) { out.push({ t: ' ', s: a[x - 1] }); x--; y--; }
  return out.reverse();
}
function renderDiff(box, a, b, firstVersion) {
  const lines = (t) => (t === '' ? [] : t.replace(/\r\n?/g, '\n').split('\n'));
  if (firstVersion) {
    const L = lines(b);
    box.replaceChildren(h('div', { class: 'vh-note' }, 'The first saved copy of this file. The whole file is shown.'),
      h('div', { class: 'diff' }, ...L.slice(0, 3000).map((s, i) => h('div', { class: 'dl' }, h('span', { class: 'ln' }, i + 1), h('span', { class: 'ln' }), h('span', { class: 'sig' }), h('span', { class: 'tx' }, s || ' ')))));
    return { add: L.length, del: 0 };
  }
  const ops = diffLines(lines(a), lines(b));
  let add = 0, del = 0;
  for (const o of ops) { if (o.t === '+') add++; else if (o.t === '-') del++; }
  if (!add && !del) { box.replaceChildren(h('div', { class: 'vh-note' }, 'No differences.')); return { add, del }; }
  const keep = new Uint8Array(ops.length);
  ops.forEach((o, i) => { if (o.t !== ' ') for (let j = Math.max(0, i - 3); j <= Math.min(ops.length - 1, i + 3); j++) keep[j] = 1; });
  const rows = [];
  let ln1 = 0, ln2 = 0, skipped = 0;
  const flush = () => { if (skipped) { rows.push(h('div', { class: 'dl gap' }, `⋯ ${skipped} unchanged line${skipped > 1 ? 's' : ''}`)); skipped = 0; } };
  ops.forEach((o, i) => {
    if (o.t !== '+') ln1++;
    if (o.t !== '-') ln2++;
    if (!keep[i]) { skipped++; return; }
    flush();
    rows.push(h('div', { class: 'dl ' + (o.t === '+' ? 'add' : o.t === '-' ? 'del' : '') },
      h('span', { class: 'ln' }, o.t === '+' ? '' : ln1), h('span', { class: 'ln' }, o.t === '-' ? '' : ln2),
      h('span', { class: 'sig' }, o.t === ' ' ? '' : o.t === '-' ? '−' : '+'), h('span', { class: 'tx' }, o.s || ' ')));
  });
  flush();
  box.replaceChildren(h('div', { class: 'diff' }, ...rows.slice(0, 4000)));
  return { add, del };
}
function fmtSize(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`; }

async function showHistory(rel) {
  let list;
  try { list = await rd.versions.list(rel); } catch (e) { toast(errMsg(e)); return; }
  if (!list.length) { toast('No saved versions yet. Research Desk keeps a copy each time this file changes.'); return; }
  let current = null;
  try { current = await rd.versions.current(rel); } catch { current = null; }
  const cache = new Map();
  const get = async (ts) => { if (!cache.has(ts)) cache.set(ts, await rd.versions.read(rel, ts)); return cache.get(ts); };
  await modal((done) => {
    const listBox = h('div', { class: 'vh-list' });
    const diffBox = h('div', { class: 'vh-diff' });
    const info = h('div', { class: 'vh-info' });
    const cmp = h('input', { type: 'checkbox' });
    let sel = 0;
    const show = async (i) => {
      sel = i;
      $$('.vh-row', listBox).forEach((r, j) => r.classList.toggle('active', j === i));
      const v = list[i];
      const text = await get(v.ts);
      let stats;
      if (cmp.checked) {
        stats = renderDiff(diffBox, text, current == null ? '' : current, false);
        info.textContent = `Changes from this version to the file as it is now: +${stats.add} −${stats.del} lines`;
      } else if (list[i + 1]) {
        stats = renderDiff(diffBox, await get(list[i + 1].ts), text, false);
        info.textContent = `What changed in this save: +${stats.add} −${stats.del} lines`;
      } else {
        renderDiff(diffBox, '', text, true);
        info.textContent = 'First saved copy';
      }
    };
    list.forEach((v, i) => listBox.append(h('div', { class: 'vh-row', onclick: () => show(i) },
      h('b', {}, `${dayLabel(dayKey(v.ts))}, ${fmtTime(v.ts)}`),
      h('span', {}, fmtSize(v.size) + (i === 0 ? ' · latest' : '')))));
    cmp.addEventListener('change', () => show(sel));
    setTimeout(() => show(0), 0);
    const restore = async () => {
      const v = list[sel];
      const ok = await confirmBox({ title: 'Restore this version?', text: `“${baseName(rel)}” will be replaced with the version from ${dayLabel(dayKey(v.ts))}, ${fmtTime(v.ts)}. The current file is kept in the history first, so you can undo this.`, ok: 'Restore' });
      if (!ok) return;
      try { await rd.versions.restore(rel, v.ts); toast('Version restored'); } catch (e) { toast(errMsg(e)); }
    };
    const saveCopy = async () => {
      try { const to = await rd.versions.saveCopy(rel, list[sel].ts); done(); revealInTree(to); toast(`Saved as ${baseName(to)}`); } catch (e) { toast(errMsg(e)); }
    };
    return [
      h('div', { class: 'vh-head' }, h('h3', {}, 'Version history'), h('span', { class: 'vh-file' }, rel)),
      h('div', { class: 'vh-body' }, listBox, h('div', { class: 'vh-right' }, info, diffBox)),
      h('div', { class: 'modal-actions spread' },
        h('label', { class: 'vh-cmp' }, cmp, ' Compare with the file as it is now'),
        h('span', {},
          h('button', { class: 'btn', onclick: saveCopy }, 'Save as Copy'), ' ',
          h('button', { class: 'btn', onclick: restore }, 'Restore This Version'), ' ',
          h('button', { class: 'btn primary', onclick: () => done(null) }, 'Done'))),
    ];
  }, { wide: true, focus: 'button.primary' });
}

// ----- references -----
const REF_TYPES = [
  ['article-journal', 'Journal article'], ['book', 'Book'], ['chapter', 'Book chapter'], ['report', 'Report / working paper'],
  ['thesis', 'Thesis'], ['paper-conference', 'Conference paper'], ['webpage', 'Web page'], ['dataset', 'Dataset'],
  ['article-newspaper', 'Newspaper article'], ['article', 'Preprint / other'],
];
const CSL_ALLOWED = new Set(['I', 'B', 'EM', 'STRONG', 'SUP', 'SUB', 'SPAN', 'DIV', 'BR']);
function cslHtml(html) {
  // Formatted references come from the citation engine; keep only simple formatting.
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  (function clean(n) {
    for (const ch of [...n.childNodes]) {
      if (ch.nodeType === 3) continue;
      if (ch.nodeType !== 1 || !CSL_ALLOWED.has(ch.tagName)) { if (ch.nodeType === 1) { clean(ch); ch.replaceWith(...ch.childNodes); } else ch.remove(); continue; }
      const cls = ch.getAttribute('class');
      for (const a of [...ch.attributes]) ch.removeAttribute(a.name);
      if (cls && /^csl-(left-margin|right-inline|indent|block)$/.test(cls)) ch.setAttribute('class', cls);
      clean(ch);
    }
  })(doc.body);
  const frag = document.createDocumentFragment();
  frag.append(...doc.body.childNodes);
  return frag;
}
const refName = (n) => n.family ? (n.given ? `${n.family}, ${n.given}` : n.family) : (n.literal || '');
const refYear = (csl) => (csl.issued && csl.issued['date-parts'] && csl.issued['date-parts'][0] ? csl.issued['date-parts'][0][0] : '');

async function showRefs(focusId) {
  if (!state.project) return;
  await saveNow();
  state.view = 'refs';
  $('#toolbar').classList.add('hidden');
  $('#editorScroll').classList.add('hidden');
  $('#summaryView').classList.add('hidden');
  $('#refsView').classList.remove('hidden');
  state.refs = await rd.refs.list();
  renderPages();
  await renderRefs();
  if (focusId) flashRef(focusId);
}
function hideRefs() { $('#refsView').classList.add('hidden'); }
function flashRef(id) {
  const el = $(`.ref-card[data-id="${CSS.escape(id)}"]`);
  if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
}

async function renderRefs() {
  const r = state.refs;
  const fmt = await rd.refs.format(null, r.style);
  state.refFmt = fmt;
  const view = $('#refsView');
  const keepInput = view.querySelector('.ref-input');
  const prevValue = keepInput ? keepInput.value : '';
  const input = h('input', { class: 'ref-input', type: 'text', placeholder: 'Paste a DOI, a link, an article title or BibTeX, then press Return', spellcheck: 'false', value: prevValue });
  const addBtn = h('button', { class: 'btn primary' }, 'Add');
  const go = () => addRefInput(input.value, input, addBtn);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  addBtn.addEventListener('click', go);
  const styleSel = h('select', { class: 'ref-style', title: 'Citation style' }, ...r.styles.map((s) => h('option', { value: s.id }, s.label)));
  styleSel.value = r.style;
  styleSel.addEventListener('change', async () => {
    state.refs = await rd.refs.settings({ style: styleSel.value });
    await renderRefs();
    refreshCites();
  });
  const filter = h('input', { class: 'filter ref-filter', type: 'search', placeholder: 'Filter references', value: state.refFilter || '' });
  filter.addEventListener('input', () => { state.refFilter = filter.value; drawList(); });
  const moreBtn = h('button', { class: 'btn', title: 'More', 'data-pop': '' }, '⋯');
  moreBtn.addEventListener('click', (e) => showCtx(e, [
    { label: 'Copy All (formatted)', fn: () => copyRefs(r.items.map((x) => x.id), 'bib') },
    { label: 'Copy All as BibTeX', fn: () => copyRefs(r.items.map((x) => x.id), 'bibtex') },
    '-',
    { label: 'Export BibTeX File…', fn: async () => { const f = await rd.refs.exportBib('bibtex'); if (f) toast(`Saved ${shortPath(f)}`); } },
    { label: 'Export BibLaTeX File…', fn: async () => { const f = await rd.refs.exportBib('biblatex'); if (f) toast(`Saved ${shortPath(f)}`); } },
    '-',
    { label: `${r.bibFile ? '✓ ' : ''}Keep references.bib Up to Date`, fn: async () => { state.refs = await rd.refs.settings({ bibFile: !r.bibFile }); renderRefs(); } },
    { label: 'Add a Reference by Hand…', fn: () => editRef(null, {}) },
  ]));
  const list = h('div', { class: 'ref-list' });
  const drawList = () => {
    const f = (state.refFilter || '').trim().toLowerCase();
    const byId = new Map(r.items.map((x) => [x.id, x]));
    const ids = fmt.order.filter((id) => byId.has(id));
    for (const it of r.items) if (!ids.includes(it.id)) ids.push(it.id);
    const cards = [];
    for (const id of ids) {
      const it = byId.get(id);
      const hay = `${it.key} ${it.csl.title || ''} ${(it.csl.author || []).map(refName).join(' ')} ${it.csl['container-title'] || ''} ${refYear(it.csl)}`.toLowerCase();
      if (f && !hay.includes(f)) continue;
      cards.push(refCard(it, fmt));
    }
    if (!r.items.length) {
      cards.push(h('div', { class: 'ref-empty' },
        h('h3', {}, 'No references yet'),
        h('p', {}, 'Paste a DOI (like 10.1038/nature14539), a link to an article, an article title, or BibTeX into the box above. Or click “From a PDF…”, or drag a PDF from the Files panel onto this page.'),
        h('p', {}, 'Citations are looked up online from doi.org and Crossref when you add them. Nothing else leaves your Mac.')));
    } else if (!cards.length) cards.push(h('div', { class: 'empty' }, 'No references match.'));
    list.replaceChildren(...cards);
  };
  drawList();
  const status = h('span', { class: 'ref-status' }, `${r.items.length} reference${r.items.length === 1 ? '' : 's'}`,
    r.bibFile ? h('span', { title: 'Updated automatically. Use \\bibliography{references} in LaTeX.' }, ' · references.bib kept up to date') : null);
  view.replaceChildren(
    h('div', { class: 'refs-bar' }, input, addBtn, h('button', { class: 'btn', onclick: pickPdfForRef }, 'From a PDF…')),
    h('div', { class: 'refs-sub' }, styleSel, filter, status, h('span', { class: 'tspacer' }),
      r.items.length ? h('button', {
        class: 'btn', 'data-pop': '', title: 'Add the reference list to the write-up you were last editing',
        onclick: (e) => showCtx(e, [
          { label: `All ${r.items.length} References`, fn: () => insertRefList('all') },
          { label: 'Only References Cited in the Write-up', fn: () => insertRefList('cited') },
        ]),
      }, 'Insert List in Write-up') : null,
      moreBtn),
    h('div', { class: 'refs-scroll' }, list));
  // Drop PDFs from the Files panel onto the page.
  view.ondragover = (e) => { if ([...e.dataTransfer.types].includes('application/x-rd-paths')) { e.preventDefault(); view.classList.add('drop'); } };
  view.ondragleave = (e) => { if (!view.contains(e.relatedTarget)) view.classList.remove('drop'); };
  view.ondrop = async (e) => {
    view.classList.remove('drop');
    const raw = e.dataTransfer.getData('application/x-rd-paths');
    if (!raw) return;
    e.preventDefault();
    const pdfs = JSON.parse(raw).filter((x) => ext(x) === 'pdf');
    if (!pdfs.length) { toast('Drop PDF files here to create citations.'); return; }
    for (const p of pdfs) await citeFromPdf(p);
  };
}

function refCard(it, fmt) {
  const csl = it.csl;
  const text = h('div', { class: 'ref-text' }, fmt.html[it.id] ? cslHtml(fmt.html[it.id]) : (csl.title || it.key));
  const meta = h('div', { class: 'ref-meta' },
    h('button', { class: 'ref-key', title: 'Copy \\cite{…} for LaTeX', onclick: () => copyRefs([it.id], 'key') }, `\\cite{${it.key}}`),
    fmt.cites[it.id] ? h('span', { class: 'ref-intext', title: 'In-text citation' }, fmt.cites[it.id]) : null,
    it.file ? h('button', { class: 'ref-src', title: `Open ${it.file}`, onclick: () => openFile(it.file) }, badge(it.file), baseName(it.file)) : null,
    csl.DOI ? h('button', { class: 'ref-src', title: 'Open the article page', onclick: () => rd.openUrl(`https://doi.org/${csl.DOI}`) }, 'DOI') : (csl.URL ? h('button', { class: 'ref-src', title: csl.URL, onclick: () => rd.openUrl(csl.URL) }, 'Link') : null),
    h('span', { class: 'tspacer' }),
    h('button', { class: 'ref-act', onclick: () => copyRefs([it.id], 'bib') }, 'Copy'),
    h('button', { class: 'ref-act', onclick: () => copyRefs([it.id], 'intext') }, 'Copy in-text'),
    h('button', { class: 'ref-act', onclick: () => copyRefs([it.id], 'bibtex') }, 'BibTeX'),
    h('button', { class: 'ref-act', title: 'Insert this citation in the write-up you were last editing', onclick: () => citeIntoPage([it.key]) }, 'Cite in write-up'),
    h('button', {
      class: 'ref-act more', title: 'More', onclick: (e) => showCtx(e, [
        { label: 'Edit…', fn: () => editRef(it) },
        it.file ? { label: 'Open PDF', fn: () => openFile(it.file) } : null,
        it.file ? { label: 'Show PDF in Files Panel', fn: () => revealInTree(it.file) } : null,
        { label: 'Copy as BibLaTeX', fn: () => copyRefs([it.id], 'biblatex') },
        '-',
        { label: 'Delete Reference…', danger: true, fn: async () => {
          if (await confirmBox({ title: `Delete ${it.key}?`, text: 'Citations to it in your write-ups will show as missing. Any linked PDF is not touched.', ok: 'Delete', danger: true })) await rd.refs.remove(it.id);
        } },
      ]),
    }, '⋯'));
  return h('div', { class: 'ref-card', 'data-id': it.id }, text, meta);
}

async function copyRefs(ids, what) {
  try { await rd.refs.copy(ids, what, state.refs.style); toast(what === 'bibtex' || what === 'biblatex' ? 'BibTeX copied' : what === 'key' ? 'LaTeX \\cite copied' : what === 'intext' ? 'In-text citation copied' : 'Reference copied, with formatting'); } catch (e) { toast(errMsg(e)); }
}

async function addRefInput(text, input, btn) {
  text = String(text || '').trim();
  if (!text) { input && input.focus(); return; }
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Looking up…'; }
  try {
    const res = await rd.refs.add(text);
    if (await handleRefResult(res, {})) { if (input) input.value = ''; }
  } catch (e) {
    const add = await confirmBox({ title: 'Couldn’t add that', text: errMsg(e), ok: 'Add by Hand' });
    if (add) editRef(null, /^10\.|doi/i.test(text) ? { DOI: text } : /^https?:/i.test(text) ? { URL: text } : { title: text });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

// Returns true when something was added.
async function handleRefResult(res, ctx) {
  if (res.added && res.added.length) {
    state.refs = await rd.refs.list();
    if (state.view === 'refs') { await renderRefs(); flashRef(res.added[0].id); }
    toast(res.added.length > 1 ? `Added ${res.added.length} references` : `Added ${res.added[0].key}` + (res.partial ? '. Only web page details were found; check them with Edit.' : ''));
    return true;
  }
  if (res.dupes && res.dupes.length) {
    toast(`Already in your references: ${res.dupes.map((d) => d.key).join(', ')}`);
    if (state.view === 'refs') flashRef(res.dupes[0].id);
    return true;
  }
  const file = ctx.file || res.file;
  if (res.candidates && res.candidates.length) {
    const pick = await modal((done) => [
      h('h3', {}, 'Which one is it?'),
      h('p', {}, res.guess && res.guess.title ? `Matches on Crossref for “${res.guess.title}”` : 'Matches on Crossref'),
      h('div', { class: 'cand-list' }, ...res.candidates.map((c) => h('div', { class: 'cand', onclick: () => done({ doi: c.doi }) },
        h('div', { class: 'cand-title' }, c.title),
        h('div', { class: 'cand-sub' }, [c.authors, c.year, c.container].filter(Boolean).join(' · ')),
        h('div', { class: 'cand-doi' }, c.doi)))),
      h('div', { class: 'modal-actions spread' },
        h('button', { class: 'btn', onclick: () => done({ manual: true }) }, 'None of these: add by hand'),
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel')),
    ], { wide: true, focus: '.btn' });
    if (!pick) return false;
    if (pick.manual) return editRef(null, res.guess || {}, file);
    try { return handleRefResult(await rd.refs.addDoi(pick.doi, { file }), ctx); } catch (e) { toast(errMsg(e)); return false; }
  }
  const msg = res.error || 'No matches were found.';
  const ok = await confirmBox({ title: 'Couldn’t find it automatically', text: `${msg} You can type in the details instead.`, ok: 'Add by Hand' });
  if (ok) return editRef(null, res.guess || {}, file);
  return false;
}

async function pickPdfForRef() {
  const pdfs = [...state.files].filter((f) => ext(f) === 'pdf').sort();
  if (!pdfs.length) { toast('There are no PDFs in this project folder yet. Drag one into the Files panel first.'); return; }
  const rel = await modal((done) => {
    const input = h('input', { type: 'search', placeholder: 'Find a PDF…', spellcheck: 'false' });
    const list = h('div', { class: 'picker-list' });
    const draw = () => {
      const f = input.value.trim().toLowerCase();
      list.replaceChildren(...pdfs.filter((p) => !f || p.toLowerCase().includes(f)).slice(0, 300).map((p) => h('div', { class: 'picker-row', onclick: () => done(p) }, badge(p), h('span', { class: 'pr-path' }, p))));
    };
    input.addEventListener('input', draw);
    draw();
    return [h('h3', {}, 'Create a citation from a PDF'), h('p', {}, 'Research Desk reads the DOI or title from the first pages and looks up the full details.'), input, list,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'))];
  });
  if (rel) citeFromPdf(rel);
}
async function citeFromPdf(rel) {
  if (state.view !== 'refs') await showRefs();
  toast(`Reading ${baseName(rel)}…`);
  try { await handleRefResult(await rd.refs.fromPdf(rel), { file: rel }); } catch (e) { toast(errMsg(e)); }
}

async function editRef(it, prefill = {}, file) {
  const csl = it ? JSON.parse(JSON.stringify(it.csl)) : { type: 'article-journal', ...('title' in prefill ? { title: prefill.title } : {}), ...(prefill.DOI ? { DOI: prefill.DOI } : {}), ...(prefill.URL ? { URL: prefill.URL } : {}) };
  const res = await modal((done) => {
    const f = {};
    const field = (label, name, value, attrs = {}) => {
      const el = attrs.multiline ? h('textarea', { rows: 3, spellcheck: 'false' }) : h('input', { type: 'text', spellcheck: 'false', placeholder: attrs.placeholder || '' });
      el.value = value || '';
      f[name] = el;
      return h('label', { class: 'rf' + (attrs.wide ? ' wide' : '') }, h('span', {}, label), el);
    };
    const type = h('select', {}, ...REF_TYPES.map(([v, l]) => h('option', { value: v }, l)));
    type.value = REF_TYPES.some(([v]) => v === csl.type) ? csl.type : 'article';
    const save = () => {
      const out = { ...csl, type: type.value };
      const set = (k, v) => { v = (v || '').trim(); if (v) out[k] = v; else delete out[k]; };
      set('title', f.title.value);
      set('container-title', f.container.value);
      set('volume', f.volume.value);
      set('issue', f.issue.value);
      set('page', f.page.value.replace(/\s*[–—-]+\s*/g, '-'));
      set('publisher', f.publisher.value);
      set('DOI', f.doi.value.replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, ''));
      set('URL', f.url.value);
      const names = f.authors.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        if (l.includes(',')) { const [family, given] = l.split(/,\s*/, 2); return given ? { family, given } : { family }; }
        const parts = l.split(/\s+/);
        return parts.length > 1 ? { family: parts.pop(), given: parts.join(' ') } : { literal: l };
      });
      if (names.length) out.author = names; else delete out.author;
      const y = f.year.value.trim();
      const old = csl.issued && csl.issued['date-parts'] && csl.issued['date-parts'][0];
      if (/^\d{4}$/.test(y)) out.issued = { 'date-parts': [old && old[0] === Number(y) ? old : [Number(y)]] };
      else if (!y) delete out.issued;
      if (!out.title) { toast('Please give it a title.'); return; }
      done({ csl: out, key: f.key ? f.key.value.trim() : undefined });
    };
    return [
      h('h3', {}, it ? `Edit ${it.key}` : 'Add a reference'),
      h('div', { class: 'ref-form' },
        h('label', { class: 'rf' }, h('span', {}, 'Type'), type),
        field('Year', 'year', refYear(csl) ? String(refYear(csl)) : '', { placeholder: '2024' }),
        field('Title', 'title', csl.title, { wide: true }),
        field('Authors, one per line as “Family, Given”', 'authors', (csl.author || []).map(refName).join('\n'), { wide: true, multiline: true }),
        field('Journal, book or website', 'container', csl['container-title'], { wide: true }),
        field('Volume', 'volume', csl.volume),
        field('Issue', 'issue', csl.issue),
        field('Pages', 'page', csl.page, { placeholder: '772-793' }),
        field('Publisher or institution', 'publisher', csl.publisher),
        field('DOI', 'doi', csl.DOI, { placeholder: '10.xxxx/…' }),
        field('URL', 'url', csl.URL),
        it ? field('Citation key (for LaTeX)', 'key', it.key) : null),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: save }, it ? 'Save' : 'Add')),
    ];
  }, { wide: true, focus: 'input[type=text]' });
  if (!res) return false;
  try {
    if (it) await rd.refs.update(it.id, res.csl, res.key);
    else { const r = await rd.refs.addManual(res.csl, null, file); return handleRefResult(r, {}); }
    state.refs = await rd.refs.list();
    if (state.view === 'refs') renderRefs();
    refreshCites();
    return true;
  } catch (e) { toast(errMsg(e)); return false; }
}

// ----- citations inside write-ups -----
function makeCite(keys) {
  const k = keys.join(',');
  return h('span', { class: 'cite', 'data-key': k, contenteditable: 'false', title: k }, `(${keys.join('; ')})`);
}
function docCiteKeys() {
  const keys = [];
  for (const c of $$('.cite', editor)) for (const k of c.getAttribute('data-key').split(',')) if (k && !keys.includes(k)) keys.push(k);
  return keys;
}
function joinCites(parts, numbered) {
  if (numbered) return parts.join(', ');
  const paren = parts.every((p) => /^\(.*\)$/.test(p));
  const inner = parts.map((p) => (paren ? p.slice(1, -1) : p));
  return paren ? `(${inner.join('; ')})` : inner.join('; ');
}
let citeSeq = 0;
async function refreshCites() {
  if (!state.project || !state.pageId) return;
  refreshBibBlocks();
  const chips = $$('.cite', editor);
  if (!chips.length) return;
  const my = ++citeSeq;
  let d;
  try { d = await rd.refs.forDocument(docCiteKeys()); } catch { return; }
  if (my !== citeSeq) return;
  state.citeDoc = d;
  for (const c of chips) {
    const keys = c.getAttribute('data-key').split(',').filter(Boolean);
    const found = keys.map((k) => d.byKey[k]);
    const missing = keys.filter((k, i) => !found[i]);
    c.classList.toggle('missing', missing.length > 0);
    const parts = found.filter(Boolean).map((x) => x.cite);
    c.textContent = parts.length ? joinCites(parts, d.numbered) + (missing.length ? ` [missing: ${missing.join(', ')}]` : '') : `[missing: ${missing.join(', ')}]`;
    c.title = missing.length ? `No reference with key ${missing.join(', ')} in this project` : `${keys.join(', ')} · click for options`;
  }
}
// ----- reference list block in a write-up -----
function bibLabel(style) {
  return style === 'modern-language-association' ? 'Works Cited' : style === 'chicago-notes-bibliography' ? 'Bibliography' : 'References';
}
function makeBibBlock(scope) {
  return h('div', { class: 'bib-block', 'data-scope': scope, contenteditable: 'false' },
    h('h2', {}, 'References'),
    h('div', { class: 'bib-body' }, h('p', { class: 'bib-empty' }, 'Loading…')));
}
let bibSeq = 0;
async function refreshBibBlocks() {
  const blocks = $$('.bib-block', editor);
  if (!blocks.length) return;
  const my = ++bibSeq;
  let all = null, cited = null;
  try {
    if (blocks.some((b) => b.getAttribute('data-scope') === 'all')) all = await rd.refs.format(null);
    if (blocks.some((b) => b.getAttribute('data-scope') !== 'all')) cited = await rd.refs.forDocument(docCiteKeys());
  } catch { return; }
  if (my !== bibSeq) return;
  for (const b of blocks) {
    const isAll = b.getAttribute('data-scope') === 'all';
    const entries = isAll ? all.order.map((id) => all.html[id]).filter(Boolean) : cited.bibliography;
    const style = isAll ? all.style : cited.style;
    b.querySelector('h2').textContent = bibLabel(style);
    b.title = isAll ? 'Reference list: all references in this project. Updates automatically. Click for options.' : 'Reference list: everything cited on this page. Updates automatically. Click for options.';
    const body = b.querySelector('.bib-body');
    body.replaceChildren(...(entries.length
      ? entries.map((e) => h('p', { class: 'bib-entry' }, cslHtml(e)))
      : [h('p', { class: 'bib-empty' }, isAll ? 'No references in this project yet.' : 'Nothing cited yet. Use Cite (⌘⇧C) in the text and the list fills in here.')]));
  }
}
async function insertRefList(scope) {
  const id = state.pageId || (state.pages[0] && state.pages[0].id);
  if (!id) return;
  if (state.view !== 'page') { showEditorView(); if (state.pageId !== id) await openPage(id); renderPages(); }
  const existing = $('.bib-block', editor);
  if (existing) {
    existing.setAttribute('data-scope', scope);
    existing.scrollIntoView({ block: 'center' });
    existing.classList.add('flash');
    scheduleSave();
    refreshBibBlocks();
    toast('This page already has a reference list, so it was updated instead.');
    return;
  }
  restoreRange();
  const sel = getSelection();
  let node = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
  while (node && node.parentNode !== editor) node = node.parentNode;
  const block = makeBibBlock(scope);
  const after = h('p', {}, h('br'));
  if (node && node !== editor) node.after(block, after); else editor.append(block, after);
  placeCaret(after);
  state.lastRange = getSelection().getRangeAt(0).cloneRange();
  scheduleSave();
  await refreshBibBlocks();
  block.scrollIntoView({ block: 'nearest' });
}

async function citeIntoPage(keys) {
  const id = state.pageId || (state.pages[0] && state.pages[0].id);
  if (!id) return;
  // The write-up stays loaded while References is open, so the cursor position is kept.
  if (state.view !== 'page') { showEditorView(); if (state.pageId !== id) await openPage(id); renderPages(); }
  insertCiteChip(keys);
}
function insertCiteChip(keys) {
  restoreRange();
  const range = getSelection().getRangeAt(0);
  const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const inChip = host && host.closest('.cite, .file-link');
  if (inChip) { range.setStartAfter(inChip); range.collapse(true); }
  const chip = makeCite(keys);
  const space = document.createTextNode('\u00a0');
  const sc = range.startContainer;
  const before = sc.nodeType === 3 ? sc.textContent.slice(0, range.startOffset) : '';
  const afterText = sc.nodeType === 3 ? sc.textContent.slice(range.startOffset) : '';
  if (/^[\s\u00a0.,;:)]/.test(afterText)) space.textContent = '';
  range.insertNode(space);
  range.insertNode(chip);
  if (before && !/[\s\u00a0(\[]$/.test(before)) chip.before(document.createTextNode(' '));
  const r = document.createRange();
  r.setStartAfter(space);
  r.collapse(true);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
  state.lastRange = r.cloneRange();
  scheduleSave();
  refreshCites();
}
async function citePicker() {
  if (!state.pageId) return;
  const saved = state.lastRange;
  const r = state.refs && state.refs.items ? state.refs : await rd.refs.list();
  state.refs = r;
  if (!r.items.length) {
    if (await confirmBox({ title: 'No references yet', text: 'Add references first: paste a DOI, link or title, or create one from a PDF.', ok: 'Open References' })) showRefs();
    return;
  }
  const keys = await modal((done) => {
    const chosen = new Set();
    const input = h('input', { type: 'search', placeholder: 'Find by author, title, year or key…', spellcheck: 'false' });
    const list = h('div', { class: 'picker-list' });
    const btn = h('button', { class: 'btn primary', onclick: () => done(chosen.size ? [...chosen] : null) }, 'Insert');
    const draw = () => {
      const f = input.value.trim().toLowerCase();
      list.replaceChildren(...r.items.filter((it) => !f || `${it.key} ${it.csl.title || ''} ${(it.csl.author || []).map(refName).join(' ')} ${refYear(it.csl)}`.toLowerCase().includes(f)).map((it) => {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = chosen.has(it.key);
        const row = h('label', { class: 'picker-row cite-row' }, cb,
          h('span', { class: 'cr-main' }, h('b', {}, `${(it.csl.author || [])[0] ? ((it.csl.author[0].family || it.csl.author[0].literal) + ((it.csl.author || []).length > 1 ? ' et al.' : '')) : ''} ${refYear(it.csl)}`), ' ', it.csl.title || ''),
          h('code', {}, it.key));
        cb.addEventListener('change', () => { if (cb.checked) chosen.add(it.key); else chosen.delete(it.key); btn.textContent = chosen.size > 1 ? `Insert ${chosen.size} together` : 'Insert'; });
        row.addEventListener('dblclick', () => done([it.key]));
        return row;
      }));
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const first = list.querySelector('input[type=checkbox]'); if (chosen.size) done([...chosen]); else if (first) { first.click(); done([...chosen]); } } });
    draw();
    return [h('h3', {}, 'Insert citation'), h('p', {}, 'Tick one or more references. Several ticked together become one citation, like (Card & Krueger, 1994; LeCun et al., 2015).'), input, list,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), btn)];
  });
  if (!keys) return;
  state.lastRange = saved;
  insertCiteChip(keys);
}

// Turn citation chips into plain text and add the reference list, for PDF and Word export.
async function citationsForExport(root) {
  const chips = $$('.cite', root);
  if (!chips.length) return '';
  const keys = [];
  for (const c of chips) for (const k of c.getAttribute('data-key').split(',')) if (k && !keys.includes(k)) keys.push(k);
  const d = await rd.refs.forDocument(keys);
  const notes = [];
  for (const c of chips) {
    const found = c.getAttribute('data-key').split(',').map((k) => d.byKey[k]).filter(Boolean);
    if (d.notesStyle) {
      notes.push(found.map((x) => x.note).join(' '));
      const sup = document.createElement('sup');
      sup.textContent = String(notes.length);
      c.replaceWith(sup);
    } else {
      const prev = c.previousSibling;
      const pad = prev && prev.nodeType === 3 && prev.textContent && !/[\s(\[]$/.test(prev.textContent) ? ' ' : '';
      c.replaceWith(document.createTextNode(found.length ? pad + joinCites(found.map((x) => x.cite), d.numbered) : ''));
    }
  }
  const entry = (html) => `<p class="ref-entry">${html.replace(/<div class="csl-left-margin">([^<]*)<\/div><div class="csl-right-inline">/g, '$1 ').replace(/<\/?div[^>]*>/g, '')}</p>`;
  let out = '';
  if (notes.length) out += `<h2>Notes</h2><ol>${notes.map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ol>`;
  out += `<h2>${escapeHTML(d.label)}</h2>${d.bibliography.map(entry).join('')}`;
  return out;
}

rd.on('refs:update', async (data) => {
  if (!state.project) return;
  state.refs = data;
  renderPages();
  if (state.view === 'refs') await renderRefs();
  refreshCites();
});

// ----- weekly summary -----
function mondayOf(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
async function showSummary(offset = 0) {
  if (!state.project) return;
  await saveNow();
  state.view = 'summary';
  state.weekOffset = offset;
  $('#refsView').classList.add('hidden');
  $('#toolbar').classList.add('hidden');
  $('#editorScroll').classList.add('hidden');
  $('#summaryView').classList.remove('hidden');
  renderPages();
  const [time, pages] = await Promise.all([rd.timeData(), rd.pagesAll()]);
  const start = mondayOf(new Date());
  start.setDate(start.getDate() + offset * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const k = d.toLocaleDateString('en-CA');
    days.push({ k, label: d.toLocaleDateString([], { weekday: 'short' }), date: d.getDate(), secs: time[k] || 0 });
  }
  const inWeek = state.log.filter((e) => e.ts >= start.getTime() && e.ts < end.getTime());
  const total = days.reduce((a, d) => a + d.secs, 0);
  const active = days.filter((d) => d.secs >= 60 || inWeek.some((e) => dayKey(e.ts) === d.k && e.type !== 'session-start')).length;
  const FILE_TYPES = ['created', 'modified', 'moved', 'renamed', 'moved-app', 'copied', 'imported', 'restored', 'folder'];
  const files = new Map();
  for (const e of inWeek) {
    if (!FILE_TYPES.includes(e.type) || !e.path) continue;
    if (!state.files.has(e.path) && !state.dirs.has(e.path)) continue;
    const f = files.get(e.path) || { n: 0, last: 0, kinds: new Set() };
    f.n++; f.last = Math.max(f.last, e.ts); f.kinds.add(['created', 'imported', 'folder', 'copied'].includes(e.type) ? 'new' : 'changed');
    files.set(e.path, f);
  }
  const opened = inWeek.filter((e) => e.type === 'opened');
  const notes = inWeek.filter((e) => e.type === 'note').sort((a, b) => a.ts - b.ts);
  const focusN = inWeek.filter((e) => e.type === 'focus').length;
  const edited = pages.filter((p) => p.updated >= start.getTime() && p.updated < end.getTime());
  const todos = [];
  let doneCount = 0;
  for (const p of pages) {
    const doc = new DOMParser().parseFromString(p.html, 'text/html');
    for (const li of doc.querySelectorAll('ul.checklist > li')) {
      if (li.getAttribute('data-checked') === 'true') doneCount++;
      else if (li.textContent.trim()) todos.push({ page: p.title, text: li.textContent.trim() });
    }
  }
  const maxSecs = Math.max(3600, ...days.map((d) => d.secs));
  const range = `${start.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${new Date(end - 1).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const isThisWeek = offset === 0;

  const body = h('div', { id: 'summaryBody' },
    h('h1', {}, `${state.project.name}: week of ${range}`),
    h('div', { class: 'meta' }, `Weekly summary from Research Desk · made ${new Date().toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`),
    h('div', { class: 'stats' },
      ...[[fmtHM(total), 'worked'], [active, 'active days'], [files.size, 'files new or changed'], [opened.length, 'files opened'], [notes.length, 'notes'], [focusN, 'focus sessions']]
        .map(([v, l]) => h('div', {}, h('b', {}, v), h('span', {}, l)))),
    h('h2', {}, 'Time worked per day'),
    h('div', { class: 'bars' }, ...days.map((d) => h('div', { class: 'bar' + (d.k === dayKey(Date.now()) ? ' today' : '') },
      h('span', { class: 'bv' }, d.secs >= 60 ? fmtHM(d.secs) : ''),
      h('i', { style: `height:${Math.max(2, Math.round((d.secs / maxSecs) * 80))}px` }),
      `${d.label} ${d.date}`))),
    h('h2', {}, `Notes (${notes.length})`),
    notes.length ? h('ul', {}, ...notes.map((e) => h('li', {}, h('span', { class: 'when' }, `${new Date(e.ts).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(e.ts)} · `), e.text))) : h('p', { class: 'muted' }, 'No notes this week.'),
    h('h2', {}, `Files new or changed (${files.size})`),
    files.size ? h('table', {}, h('tbody', {}, h('tr', {}, h('th', {}, 'File'), h('th', {}, ''), h('th', {}, 'Last change')),
      ...[...files.entries()].sort((a, b) => b[1].last - a[1].last).slice(0, 60).map(([rel, f]) => h('tr', {},
        h('td', {}, h('code', {}, rel)), h('td', {}, [...f.kinds].join(', ')),
        h('td', {}, `${new Date(f.last).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(f.last)}`))))) : h('p', { class: 'muted' }, 'No file changes this week.'),
    h('h2', {}, `Pages edited (${edited.length})`),
    edited.length ? h('ul', {}, ...edited.map((p) => h('li', {}, p.title))) : h('p', { class: 'muted' }, 'None this week.'),
    h('h2', {}, `Open to-dos (${todos.length} open · ${doneCount} done)`),
    todos.length ? h('ul', {}, ...todos.slice(0, 60).map((t) => h('li', {}, `☐ ${t.text} `, h('span', { class: 'when' }, `(${t.page})`)))) : h('p', { class: 'muted' }, 'No open checklist items in your write-ups.'));

  $('#summaryView').replaceChildren(
    h('div', { class: 'sum-bar' },
      h('button', { class: 'btn', title: 'Previous week', onclick: () => showSummary(offset - 1) }, '‹'),
      h('button', { class: 'btn', title: 'Next week', disabled: isThisWeek, onclick: () => showSummary(offset + 1) }, '›'),
      isThisWeek ? null : h('button', { class: 'btn', onclick: () => showSummary(0) }, 'This week'),
      h('span', { class: 'tspacer' }),
      h('button', {
        class: 'btn', onclick: async () => {
          try { const f = await rd.exportDoc('pdf', `${state.project.name} weekly summary ${start.toLocaleDateString('en-CA')}`, $('#summaryBody').innerHTML); if (f) toast(`Exported to ${shortPath(f)}`); } catch (e) { toast('Export failed: ' + errMsg(e)); }
        },
      }, 'Export PDF…'),
      h('button', { class: 'btn primary', onclick: () => { const id = state.pageId || state.pages[0].id; state.pageId = null; openPage(id); } }, 'Back to Write-up')),
    h('div', { class: 'sum-scroll' }, body));
}

function templateHTML(kind, title) {
  const t = escapeHTML(title);
  const date = new Date().toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  if (kind === 'model') {
    return `<h1>${t}</h1><p><b>Started:</b> ${date}</p>
<h2>Objective</h2><p>What is this run testing?</p>
<h2>Data and files</h2><p>Drag the data, code and log files here from the left panel.</p>
<h2>Settings</h2><table><tbody><tr><th>Setting</th><th>Value</th></tr><tr><td>Steps / reps</td><td>1000</td></tr><tr><td>Seed</td><td><br></td></tr><tr><td>Dependent variable</td><td><br></td></tr><tr><td>Controls</td><td><br></td></tr></tbody></table>
<h2>Results</h2><p>Paste the key results here.</p>
<h2>Interpretation</h2><p><br></p>
<h2>Next steps</h2><ul class="checklist"><li data-checked="false">Next step</li></ul>`;
  }
  if (kind === 'reading') {
    return `<h1>${t}</h1><p><b>Date:</b> ${date}</p><h2>Key points</h2><ul><li><br></li></ul><h2>Methods and data</h2><p><br></p><h2>Useful for my work</h2><p><br></p>`;
  }
  const bib = '<div class="bib-block" data-scope="cited"></div><p><br></p>';
  if (kind === 'paper') {
    return `<h1>${t}</h1><p><i>Draft · ${date}</i></p>
<h2>Abstract</h2><p><br></p>
<h2>1. Introduction</h2><p><br></p>
<h2>2. Literature Review</h2><p><br></p>
<h2>3. Data</h2><p><br></p>
<h2>4. Methodology</h2><p><br></p>
<h2>5. Results</h2><p><br></p>
<h2>6. Conclusion</h2><p><br></p>${bib}`;
  }
  if (kind === 'chapter') {
    return `<h1>${t}</h1><p><i>Draft · ${date}</i></p>
<h2>Introduction</h2><p><br></p>
<h2>Background</h2><p><br></p>
<h2>Analysis</h2><p><br></p>
<h2>Discussion</h2><p><br></p>
<h2>Summary</h2><p><br></p>${bib}`;
  }
  if (kind === 'blank-draft') return `<h1>${t}</h1><p><br></p>${bib}`;
  return `<h1>${t}</h1><p><br></p>`;
}

async function newPage(section) {
  if (!state.project) return;
  const res = await modal((done) => {
    const name = h('input', { type: 'text', placeholder: section === 'notes' ? 'e.g. Model 2: fixed effects' : 'e.g. Chapter 2: Gender wage gaps', spellcheck: 'false' });
    const where = h('select', {}, h('option', { value: 'notes' }, 'Research notes (tracking, run logs, reading notes)'), h('option', { value: 'draft' }, 'Write-ups (drafts and final documents)'));
    where.value = section === 'notes' ? 'notes' : 'draft';
    const kind = h('select', {});
    const fill = () => {
      const opts = where.value === 'draft'
        ? [['paper', 'Paper (abstract, introduction … conclusion, references)'], ['chapter', 'Thesis chapter'], ['blank-draft', 'Blank write-up with a reference list']]
        : [['model', 'Model run (objective, files, settings, results, next steps)'], ['reading', 'Reading notes'], ['blank', 'Blank page']];
      kind.replaceChildren(...opts.map(([v, l]) => h('option', { value: v }, l)));
    };
    fill();
    where.addEventListener('change', fill);
    const go = () => done(name.value.trim() ? { title: name.value.trim(), kind: kind.value, section: where.value } : null);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return [
      h('h3', {}, where.value === 'draft' ? 'New write-up' : 'New notes page'),
      h('label', {}, 'Name'), name,
      h('label', {}, 'Section'), where,
      h('label', {}, 'Start from'), kind,
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: go }, 'Create')),
    ];
  });
  if (!res) return;
  const p = await rd.pages.create(res.title, templateHTML(res.kind, res.title), res.section);
  state.pages.push(p);
  await openPage(p.id);
}
async function renamePage(p) {
  const n = await askText({ title: 'Rename page', value: p.title, ok: 'Rename' });
  if (!n) return;
  const upd = await rd.pages.rename(p.id, n);
  if (upd) p.title = upd.title;
  renderPages();
}
async function deletePage(p) {
  if (state.pages.length <= 1) { toast('A project needs at least one page.'); return; }
  const ok = await confirmBox({ title: `Delete “${p.title}”?`, text: 'A copy is kept in the hidden .researchdesk/trash folder inside the project, in case you need it back.', ok: 'Delete', danger: true });
  if (!ok) return;
  if (state.pageId === p.id) { state.dirty = false; state.pageId = null; }
  await rd.pages.remove(p.id);
  state.pages = state.pages.filter((x) => x.id !== p.id);
  if (!state.pageId) await openPage(state.pages[0].id);
  renderPages();
}

// ---------- editor ----------
const editor = $('#editor');

function setSaveState(text, err = false) {
  const s = $('#saveState');
  s.textContent = text;
  s.classList.toggle('err', err);
}
function scheduleSave() {
  state.dirty = true;
  setSaveState('Editing…');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveNow, 700);
}
async function saveNow() {
  clearTimeout(state.saveTimer);
  if (!state.dirty || !state.pageId || !state.project) return;
  state.dirty = false;
  try {
    const out = editor.cloneNode(true);
    for (const m of out.querySelectorAll('.math')) m.replaceChildren();
    const meta = await rd.pages.write(state.pageId, out.innerHTML);
    const p = state.pages.find((x) => x.id === state.pageId);
    if (p && meta) p.updated = meta.updated;
    setSaveState('Saved ' + fmtTime(Date.now()));
  } catch (e) {
    state.dirty = true;
    setSaveState('Not saved — ' + errMsg(e), true);
  }
}
editor.addEventListener('input', scheduleSave);

// Clean any HTML that comes in (pasted from Word, the web, or loaded from disk).
const ALLOWED = {
  P: [], H1: [], H2: [], H3: [], H4: [], B: [], STRONG: [], I: [], EM: [], U: [], S: [], STRIKE: [], DEL: [], MARK: [],
  SUB: [], SUP: [], UL: ['class'], OL: ['start'], LI: ['data-checked'], TABLE: [], THEAD: [], TBODY: [], TFOOT: [],
  TR: [], TD: ['colspan', 'rowspan'], TH: ['colspan', 'rowspan'], BR: [], HR: [], BLOCKQUOTE: [], PRE: [], CODE: [],
  DIV: [], SPAN: ['class', 'data-path'],
};
const DROP = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS']);
function cleanNode(node) {
  for (const ch of [...node.childNodes]) {
    if (ch.nodeType === Node.TEXT_NODE) continue;
    if (ch.nodeType !== Node.ELEMENT_NODE) { ch.remove(); continue; }
    const tag = ch.tagName;
    if (DROP.has(tag) || tag.includes(':')) { ch.remove(); continue; }
    if (tag === 'SPAN' && ch.classList.contains('math') && ch.getAttribute('data-tex')) {
      ch.replaceWith(makeMath(ch.getAttribute('data-tex').slice(0, 5000), ch.getAttribute('data-display') === '1'));
      continue;
    }
    if (tag === 'SPAN' && ch.getAttribute('style') && !ch.classList.length && cleanStyle(ch)) {
      for (const a of [...ch.attributes]) if (a.name !== 'style') ch.removeAttribute(a.name);
      cleanNode(ch);
      continue;
    }
    if (tag === 'FONT' && ch.getAttribute('face')) {
      const sp = document.createElement('span');
      sp.style.fontFamily = ch.getAttribute('face');
      if (cleanStyle(sp)) { cleanNode(ch); sp.append(...ch.childNodes); ch.replaceWith(sp); continue; }
    }
    if (tag === 'DIV' && ch.classList.contains('bib-block')) {
      ch.replaceWith(makeBibBlock(ch.getAttribute('data-scope') === 'all' ? 'all' : 'cited'));
      continue;
    }
    if (tag === 'SPAN' && ch.classList.contains('cite') && ch.getAttribute('data-key')) {
      ch.replaceWith(makeCite(ch.getAttribute('data-key').split(',').filter((k) => /^[\w:.-]{1,60}$/.test(k))));
      continue;
    }
    if (tag === 'SPAN' && ch.classList.contains('file-link') && ch.getAttribute('data-path')) {
      ch.replaceWith(makeChip(ch.getAttribute('data-path')));
      continue;
    }
    if (!ALLOWED[tag] || tag === 'SPAN') { cleanNode(ch); ch.replaceWith(...ch.childNodes); continue; }
    for (const a of [...ch.attributes]) if (!ALLOWED[tag].includes(a.name)) ch.removeAttribute(a.name);
    if (tag === 'UL' && ch.getAttribute('class') !== 'checklist') ch.removeAttribute('class');
    if (tag === 'LI' && !['true', 'false'].includes(ch.getAttribute('data-checked'))) ch.removeAttribute('data-checked');
    cleanNode(ch);
  }
}
function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  cleanNode(doc.body);
  return doc.body.innerHTML;
}

function makeChip(rel) {
  const name = rel.split('/').pop() || rel;
  const isDir = state.dirs.has(rel);
  return h('span', { class: 'file-link', 'data-path': rel, contenteditable: 'false', title: `${rel}\nClick to open · right-click for more` },
    badge(name, isDir), h('span', { class: 'fl-path' }, rel));
}
function refreshChips() {
  for (const c of $$('.file-link', editor)) {
    const rel = c.getAttribute('data-path');
    const missing = !state.files.has(rel) && !state.dirs.has(rel);
    c.classList.toggle('missing', missing);
    c.title = missing ? `${rel}\nThis file is no longer in the project folder` : `${rel}\nClick to open · right-click for more`;
  }
}

// Remember where the cursor was, so menu and toolbar actions land in the right place.
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (sel.rangeCount && editor.contains(sel.anchorNode)) {
    state.lastRange = sel.getRangeAt(0).cloneRange();
    updateToolbar();
  }
});
function restoreRange() {
  const hadFocus = document.activeElement === editor;
  const sel = getSelection();
  const valid = state.lastRange && editor.contains(state.lastRange.startContainer);
  if (!hadFocus) editor.focus({ preventScroll: true });
  if (valid) {
    sel.removeAllRanges();
    sel.addRange(state.lastRange);
  } else if (!hadFocus || !sel.rangeCount || !editor.contains(sel.anchorNode)) {
    // No known cursor position: use the end of the text, above any reference list.
    const blocks = [...editor.children].filter((el) => !el.classList.contains('bib-block'));
    const last = blocks.length ? blocks[blocks.length - 1] : editor;
    const r = document.createRange();
    r.selectNodeContents(last);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}
function exec(cmd, val = null) {
  restoreRange();
  document.execCommand(cmd, false, val);
  scheduleSave();
  updateToolbar();
}
function closestInEditor(selector) {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  let n = sel.anchorNode;
  if (!n) return null;
  n = n.nodeType === 1 ? n : n.parentElement;
  const el = n && n.closest(selector);
  return el && editor.contains(el) && el !== editor ? el : null;
}

function insertChips(rels, range) {
  if (!state.pageId || !rels.length) return;
  editor.focus();
  if (!range) { restoreRange(); range = getSelection().getRangeAt(0); }
  if (!editor.contains(range.startContainer)) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const inChip = host && host.closest('.file-link');
  if (inChip) { range.setStartAfter(inChip); range.collapse(true); }
  range.deleteContents();
  const frag = document.createDocumentFragment();
  rels.forEach((rel) => { frag.append(makeChip(rel), document.createTextNode(' ')); });
  const last = frag.lastChild;
  range.insertNode(frag);
  const sel = getSelection();
  const r = document.createRange();
  r.setStartAfter(last);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  refreshChips();
  scheduleSave();
}

function toggleChecklist() {
  const ul = closestInEditor('ul');
  if (ul && ul.classList.contains('checklist')) {
    exec('insertUnorderedList');
    return;
  }
  if (!ul) exec('insertUnorderedList');
  const ul2 = closestInEditor('ul');
  if (ul2) {
    ul2.classList.add('checklist');
    for (const li of ul2.children) if (!li.hasAttribute('data-checked')) li.setAttribute('data-checked', 'false');
  }
  scheduleSave();
  updateToolbar();
}

function insertTable(rows, cols) {
  let html = '<table><tbody>';
  for (let r = 0; r < rows; r++) {
    html += '<tr>';
    for (let c = 0; c < cols; c++) html += r === 0 ? '<th><br></th>' : '<td><br></td>';
    html += '</tr>';
  }
  html += '</tbody></table><p><br></p>';
  exec('insertHTML', html);
}
function tablePicker(anchor) {
  const grid = h('div', { class: 'tgrid' });
  const label = h('div', { class: 'tgrid-label' }, 'Choose a size');
  const R = 8, C = 8;
  for (let r = 1; r <= R; r++) {
    for (let c = 1; c <= C; c++) {
      const cell = h('div');
      cell.addEventListener('mouseenter', () => {
        label.textContent = `${r} × ${c}`;
        $$('div', grid).forEach((d, i) => d.classList.toggle('on', Math.floor(i / C) < r && (i % C) < c));
      });
      cell.addEventListener('mousedown', (e) => e.preventDefault());
      cell.addEventListener('click', () => { hidePop(); insertTable(r, c); });
      grid.append(cell);
    }
  }
  showPop(anchor || $('[data-cmd=table]'), h('div', {}, h('div', { class: 'pop-title' }, 'Insert table'), grid, label));
}

function tableOp(op) {
  const cell = closestInEditor('td, th');
  if (!cell) { toast('Put the cursor inside a table first.'); return; }
  const row = cell.parentElement;
  const table = cell.closest('table');
  const idx = cell.cellIndex;
  if (op === 'addrow') {
    const nr = document.createElement('tr');
    for (let i = 0; i < row.cells.length; i++) { const td = document.createElement('td'); td.innerHTML = '<br>'; nr.append(td); }
    row.after(nr);
    placeCaret(nr.cells[idx] || nr.cells[0]);
  } else if (op === 'addcol') {
    for (const tr of table.rows) {
      const ref = tr.cells[Math.min(idx, tr.cells.length - 1)];
      const n = document.createElement(ref && ref.tagName === 'TH' ? 'th' : 'td');
      n.innerHTML = '<br>';
      if (ref) ref.after(n); else tr.append(n);
    }
  } else if (op === 'delrow') {
    if (table.rows.length > 1) row.remove(); else table.remove();
  } else if (op === 'delcol') {
    for (const tr of [...table.rows]) if (tr.cells[idx]) tr.cells[idx].remove();
    if (!table.rows[0] || !table.rows[0].cells.length) table.remove();
  } else if (op === 'deltable') {
    table.remove();
  }
  scheduleSave();
  updateToolbar();
}
function placeCaret(el, atEnd = false) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(!atEnd);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

async function linkPicker() {
  if (!state.pageId) return;
  const saved = state.lastRange;
  const all = [...state.files].sort();
  const rel = await modal((done) => {
    const input = h('input', { type: 'search', placeholder: 'Type to find a file…', spellcheck: 'false' });
    const list = h('div', { class: 'picker-list' });
    let active = 0, shown = [];
    const draw = () => {
      const f = input.value.trim().toLowerCase();
      shown = all.filter((r) => !f || r.toLowerCase().includes(f)).slice(0, 200);
      active = Math.min(active, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((r, i) => h('div', {
        class: 'picker-row' + (i === active ? ' active' : ''), onclick: () => done(r),
      }, badge(r.split('/').pop()), h('span', { class: 'pr-path' }, r))));
      if (!shown.length) list.append(h('div', { class: 'empty' }, 'No matching files'));
    };
    input.addEventListener('input', () => { active = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { active = Math.min(active + 1, shown.length - 1); draw(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); draw(); e.preventDefault(); }
      if (e.key === 'Enter' && shown[active]) done(shown[active]);
    });
    draw();
    return [h('h3', {}, 'Link to a file'), input, list,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'))];
  });
  if (rel) { state.lastRange = saved; insertChips([rel]); }
}

const COMMANDS = {
  p: () => exec('formatBlock', '<p>'),
  h1: () => exec('formatBlock', '<h1>'),
  h2: () => exec('formatBlock', '<h2>'),
  h3: () => exec('formatBlock', '<h3>'),
  quote: () => exec('formatBlock', '<blockquote>'),
  code: () => exec('formatBlock', '<pre>'),
  bold: () => exec('bold'),
  italic: () => exec('italic'),
  underline: () => exec('underline'),
  strike: () => exec('strikeThrough'),
  highlight: () => {
    const m = closestInEditor('mark');
    if (m) { m.replaceWith(...m.childNodes); scheduleSave(); return; }
    restoreRange();
    const sel = getSelection();
    if (sel.isCollapsed) { toast('Select some text to highlight.'); return; }
    exec('insertHTML', `<mark>${escapeHTML(sel.toString())}</mark>`);
  },
  ul: () => exec('insertUnorderedList'),
  ol: () => exec('insertOrderedList'),
  check: toggleChecklist,
  hr: () => exec('insertHorizontalRule'),
  table: () => tablePicker(),
  link: linkPicker,
  cite: () => citePicker(),
  'reflist-cited': () => insertRefList('cited'),
  reflist: () => showPop($('.tbtn[data-cmd=reflist]'), h('div', {},
    h('div', { class: 'pop-title' }, 'Reference list'),
    h('div', { class: 'ctx-item', onclick: () => { hidePop(); insertRefList('cited'); } }, 'Only references cited on this page'),
    h('div', { class: 'ctx-item', onclick: () => { hidePop(); insertRefList('all'); } }, 'All references in the project'))),
  equation: () => startEquation(null),
  pagefont: () => pageFontDialog(),
  'reflist-all': () => insertRefList('all'),
  date: () => exec('insertText', new Date().toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })),
  clear: () => { exec('removeFormat'); exec('formatBlock', '<p>'); },
  addrow: () => tableOp('addrow'),
  addcol: () => tableOp('addcol'),
  delrow: () => tableOp('delrow'),
  delcol: () => tableOp('delcol'),
  deltable: () => tableOp('deltable'),
};

for (const b of $$('.tbtn')) {
  b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
  if (b.dataset.cmd === 'table' || b.dataset.cmd === 'reflist') b.setAttribute('data-pop', '');
  b.addEventListener('click', (e) => {
    const cmd = b.dataset.cmd;
    if (cmd === 'table') tablePicker(e.currentTarget);
    else COMMANDS[cmd] && COMMANDS[cmd]();
  });
}
$('#blockSelect').addEventListener('change', (e) => {
  const v = e.target.value;
  exec('formatBlock', `<${v}>`);
});

function updateToolbar() {
  const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
  const set = (cmd, on) => { const b = $(`.tbtn[data-cmd=${cmd}]`); if (b) b.classList.toggle('on', on); };
  set('bold', q('bold'));
  set('italic', q('italic'));
  set('underline', q('underline'));
  set('strike', q('strikeThrough'));
  set('highlight', !!closestInEditor('mark'));
  const ul = closestInEditor('ul');
  const isCheck = !!(ul && ul.classList.contains('checklist'));
  set('ul', !!ul && !isCheck);
  set('ol', !!closestInEditor('ol'));
  set('check', isCheck);
  const block = closestInEditor('h1, h2, h3, blockquote, pre');
  $('#blockSelect').value = block ? block.tagName.toLowerCase() : 'p';
  const styled = closestInEditor('span[style]');
  const fam = styled && styled.style.fontFamily ? firstFamily(styled.style.fontFamily) : '';
  $('#fontSelect').value = FONT_STACK.has(fam) ? fam : '';
  const szEl = closestInEditor('span[style*="font-size"]');
  $('#sizeSelect').value = szEl ? String(parseFloat(szEl.style.fontSize)) : '';
  $('#tableTools').classList.toggle('hidden', !closestInEditor('td, th'));
}

// Clicks inside the write-up: file links and checkboxes.
editor.addEventListener('click', (e) => {
  const mth = e.target.closest('.math');
  if (mth) { e.preventDefault(); startEquation(mth); return; }
  const bblock = e.target.closest('.bib-block');
  if (bblock) {
    e.preventDefault();
    const all = bblock.getAttribute('data-scope') === 'all';
    showCtx(e, [
      { label: all ? '✓ All References in the Project' : 'All References in the Project', fn: () => { bblock.setAttribute('data-scope', 'all'); scheduleSave(); refreshBibBlocks(); } },
      { label: all ? 'Only References Cited on This Page' : '✓ Only References Cited on This Page', fn: () => { bblock.setAttribute('data-scope', 'cited'); scheduleSave(); refreshBibBlocks(); } },
      '-',
      { label: 'Open References', fn: () => showRefs() },
      { label: 'Remove Reference List', fn: () => { bblock.remove(); scheduleSave(); } },
    ]);
    return;
  }
  const cchip = e.target.closest('.cite');
  if (cchip) {
    e.preventDefault();
    const keys = cchip.getAttribute('data-key').split(',');
    const items = (state.refs && state.refs.items || []).filter((x) => keys.includes(x.key));
    showCtx(e, [
      ...items.map((it) => ({ label: `${it.key}: ${(it.csl.title || '').slice(0, 60)}${(it.csl.title || '').length > 60 ? '…' : ''}`, fn: () => showRefs(it.id) })),
      '-',
      { label: 'Remove Citation', fn: () => { cchip.remove(); scheduleSave(); } },
    ]);
    return;
  }
  const chip = e.target.closest('.file-link');
  if (chip) { e.preventDefault(); openFile(chip.getAttribute('data-path')); return; }
  const li = e.target.closest('ul.checklist > li');
  if (li && e.target === li) {
    const r = li.getBoundingClientRect();
    if (e.clientX - r.left < 22) {
      li.setAttribute('data-checked', li.getAttribute('data-checked') === 'true' ? 'false' : 'true');
      scheduleSave();
    }
  }
});
editor.addEventListener('contextmenu', (e) => {
  const chip = e.target.closest('.file-link');
  if (!chip) return;
  const rel = chip.getAttribute('data-path');
  showCtx(e, [
    { label: 'Open', fn: () => openFile(rel) },
    { label: 'Show in Finder', fn: () => rd.files.reveal(rel) },
    { label: 'Copy full path', fn: async () => { await rd.files.copyPath(rel); toast('Path copied'); } },
    '-',
    { label: 'Remove link', fn: () => { chip.remove(); scheduleSave(); } },
  ]);
});

// Dropping files into the write-up creates links (nothing is copied or moved).
const hasType = (e, t) => [...(e.dataTransfer && e.dataTransfer.types || [])].includes(t);
editor.addEventListener('dragover', (e) => {
  if (hasType(e, 'application/x-rd-paths') || hasType(e, 'Files')) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'link';
    editor.classList.add('drop');
  }
});
editor.addEventListener('dragleave', (e) => { if (!editor.contains(e.relatedTarget)) editor.classList.remove('drop'); });
editor.addEventListener('drop', async (e) => {
  editor.classList.remove('drop');
  const internal = e.dataTransfer.getData('application/x-rd-paths');
  const files = [...e.dataTransfer.files];
  if (!internal && !files.length) return;
  e.preventDefault();
  const range = document.caretRangeFromPoint(e.clientX, e.clientY);
  let rels = [];
  let outside = 0;
  if (internal) { try { rels = JSON.parse(internal); } catch { rels = []; } } else {
    for (const f of files) {
      const r = await rd.files.relFromFile(f);
      if (r == null || r === '') outside++; else rels.push(r);
    }
  }
  if (outside) toast(outside === 1 ? 'That file is outside this project folder, so it was not linked.' : `${outside} files are outside this project folder and were not linked.`);
  if (rels.length) insertChips(rels, range);
});

editor.addEventListener('paste', (e) => {
  const html = e.clipboardData.getData('text/html');
  if (html) {
    e.preventDefault();
    document.execCommand('insertHTML', false, sanitize(html));
  }
});

editor.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    const cell = closestInEditor('td, th');
    if (cell) {
      e.preventDefault();
      const cells = [...cell.closest('table').querySelectorAll('td, th')];
      const i = cells.indexOf(cell);
      if (e.shiftKey) { if (i > 0) placeCaret(cells[i - 1], true); }
      else if (i < cells.length - 1) placeCaret(cells[i + 1], true);
      else { tableOp('addrow'); }
      return;
    }
    if (closestInEditor('li')) { e.preventDefault(); exec(e.shiftKey ? 'outdent' : 'indent'); return; }
    e.preventDefault();
    exec('insertText', '    ');
  }
  // Markdown-style shortcuts at the start of a line: "# ", "## ", "- ", "1. ", "[] "
  if (e.key === ' ' && !e.metaKey && !e.ctrlKey) {
    const sel = getSelection();
    if (!sel.isCollapsed || !sel.anchorNode || sel.anchorNode.nodeType !== 3) return;
    const text = sel.anchorNode.textContent.slice(0, sel.anchorOffset);
    const block = sel.anchorNode.parentElement && sel.anchorNode.parentElement.closest('p, div, h1, h2, h3, li');
    if (!block || block === editor || block.closest('td, th, pre') || block.firstChild !== sel.anchorNode) return;
    const map = { '#': 'h1', '##': 'h2', '###': 'h3', '-': 'ul', '*': 'ul', '1.': 'ol', '[]': 'check', '>': 'quote' };
    const cmd = map[text];
    if (!cmd || block.tagName === 'LI') return;
    e.preventDefault();
    sel.anchorNode.textContent = sel.anchorNode.textContent.slice(text.length);
    placeCaret(block);
    state.lastRange = getSelection().getRangeAt(0).cloneRange();
    COMMANDS[cmd]();
  }
});

// ---------- toolbar tabs ----------
function showTab(name) {
  for (const t of $$('.tb-tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const p of $$('.tb-row')) p.classList.toggle('hidden', p.dataset.pane !== name);
  if (name === 'equation') renderEqPane();
}
for (const t of $$('.tb-tab')) {
  t.addEventListener('mousedown', (e) => e.preventDefault());
  t.addEventListener('click', () => showTab(t.dataset.tab));
}

// ---------- fonts ----------
const FONTS = [
  ['', 'Default font'],
  ['Times New Roman', "'Times New Roman', Times, serif"],
  ['Georgia', 'Georgia, serif'],
  ['Palatino', "Palatino, 'Palatino Linotype', 'Book Antiqua', serif"],
  ['Baskerville', "Baskerville, 'Baskerville Old Face', serif"],
  ['Garamond', "Garamond, 'EB Garamond', 'Hoefler Text', serif"],
  ['Hoefler Text', "'Hoefler Text', serif"],
  ['Charter', "Charter, 'Bitstream Charter', serif"],
  ['Iowan Old Style', "'Iowan Old Style', serif"],
  ['Cambria', 'Cambria, Georgia, serif'],
  ['Didot', 'Didot, serif'],
  ['Calibri', "Calibri, Carlito, 'Helvetica Neue', sans-serif"],
  ['Arial', 'Arial, Helvetica, sans-serif'],
  ['Helvetica Neue', "'Helvetica Neue', Helvetica, sans-serif"],
  ['Avenir Next', "'Avenir Next', Avenir, sans-serif"],
  ['Gill Sans', "'Gill Sans', 'Gill Sans MT', sans-serif"],
  ['Optima', 'Optima, sans-serif'],
  ['Futura', 'Futura, sans-serif'],
  ['Verdana', 'Verdana, sans-serif'],
  ['Trebuchet MS', "'Trebuchet MS', sans-serif"],
  ['SF Pro', '-apple-system, BlinkMacSystemFont, sans-serif'],
  ['Courier New', "'Courier New', Courier, monospace"],
  ['Menlo', 'Menlo, Monaco, monospace'],
];
const FONT_STACK = new Map(FONTS.filter(([n]) => n).map(([n, st]) => [n, st]));
const SIZES = [9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 40];
const firstFamily = (css) => String(css || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
function fontOptions(sel, withDefault = true) {
  sel.replaceChildren(...FONTS.filter(([n]) => withDefault || n).map(([n]) => {
    const o = h('option', { value: n }, n || 'Default font');
    if (n) o.style.fontFamily = FONT_STACK.get(n);
    return o;
  }));
}
fontOptions($('#fontSelect'));
$('#sizeSelect').replaceChildren(h('option', { value: '' }, 'Size'), ...SIZES.map((n) => h('option', { value: String(n) }, `${n} pt`)));
function applyInlineStyle(cmd, value) {
  restoreRange();
  document.execCommand('styleWithCSS', false, true);
  document.execCommand(cmd, false, value);
  document.execCommand('styleWithCSS', false, false);
}
$('#fontSelect').addEventListener('change', (e) => {
  const name = e.target.value;
  if (!name) { applyInlineStyle('fontName', 'inherit'); }
  else applyInlineStyle('fontName', FONT_STACK.get(name));
  scheduleSave();
});
$('#sizeSelect').addEventListener('change', (e) => {
  const pt = e.target.value;
  if (!pt) return;
  // Chromium only knows sizes 1-7; mark with 7, then replace with the real size.
  applyInlineStyle('fontSize', '7');
  for (const el of $$('span[style*="xxx-large"], font[size="7"]', editor)) {
    const span = document.createElement('span');
    span.style.fontSize = `${pt}pt`;
    if (el.tagName === 'FONT') { span.append(...el.childNodes); el.replaceWith(span); } else el.style.fontSize = `${pt}pt`;
  }
  scheduleSave();
});
function cleanStyle(el) {
  // Keep only a font from the list and a size in pt; drop all other inline styling.
  const fam = firstFamily(el.style.fontFamily);
  const size = el.style.fontSize;
  const keepFam = fam && FONT_STACK.has(fam) ? FONT_STACK.get(fam) : (fam === 'inherit' ? '' : (FONTS.find(([, st]) => firstFamily(st) === fam) || [])[1] || '');
  const keepSize = /^\d{1,2}(\.\d)?pt$/.test(size) ? size : '';
  el.removeAttribute('style');
  if (keepFam) el.style.fontFamily = keepFam;
  if (keepSize) el.style.fontSize = keepSize;
  return !!(keepFam || keepSize);
}

// Page-wide font and size, stored with the page.
function applyPageStyle(p) {
  const ws2 = $('#editor');
  ws2.style.setProperty('--page-font', p && p.font && FONT_STACK.has(p.font) ? FONT_STACK.get(p.font) : '');
  ws2.style.setProperty('--page-size', p && p.size ? `${p.size}pt` : '');
  if (!(p && p.font)) ws2.style.removeProperty('--page-font');
  if (!(p && p.size)) ws2.style.removeProperty('--page-size');
}
async function pageFontDialog() {
  const p = state.pages.find((x) => x.id === state.pageId);
  if (!p) return;
  const res = await modal((done) => {
    const f = h('select', {});
    fontOptions(f);
    f.value = p.font || '';
    const sz = h('select', {}, h('option', { value: '' }, 'Default size'), ...SIZES.map((n) => h('option', { value: String(n) }, `${n} pt`)));
    sz.value = p.size ? String(p.size) : '';
    const preview = h('p', { class: 'font-preview' }, 'The quick brown fox jumps over the lazy dog. Minimum wages and employment, 1994.');
    const upd = () => { preview.style.fontFamily = FONT_STACK.get(f.value) || ''; preview.style.fontSize = sz.value ? `${sz.value}pt` : ''; };
    f.addEventListener('change', upd); sz.addEventListener('change', upd); upd();
    return [h('h3', {}, 'Page font'), h('p', {}, `Sets the font and size for all of “${p.title}”, in the app and in PDF and Word exports. Text you have styled separately keeps its own font.`),
      h('label', {}, 'Font'), f, h('label', {}, 'Size'), sz, preview,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => done({ font: f.value, size: sz.value ? Number(sz.value) : null }) }, 'Apply'))];
  }, { focus: 'select' });
  if (!res) return;
  const u = await rd.pages.setStyle(p.id, res.font, res.size);
  if (u) { p.font = u.font; p.size = u.size; }
  applyPageStyle(p);
}

// ---------- equations ----------
const mathReady = () => !!(window.MathJax && MathJax.tex2svg);
function renderTex(tex, display) {
  if (!mathReady()) return h('span', { class: 'math-raw' }, tex);
  try {
    const node = MathJax.tex2svg(tex, { display });
    for (const a of node.querySelectorAll('mjx-assistive-mml')) a.remove();
    const err = node.querySelector('[data-mjx-error]');
    if (err) return h('span', { class: 'math-error', title: err.getAttribute('data-mjx-error') }, tex);
    return node;
  } catch (e) {
    return h('span', { class: 'math-error', title: String(e.message || e) }, tex);
  }
}
if (window.MathJax && MathJax.startup && MathJax.startup.promise) {
  MathJax.startup.promise.then(() => {
    try { document.head.append(MathJax.svgStylesheet()); } catch { /* ignore */ }
    if (state.pageId) rerenderMath();
  });
}
function makeMath(tex, display) {
  const el = h('span', { class: 'math' + (display ? ' display' : ''), 'data-tex': tex, 'data-display': display ? '1' : '0', contenteditable: 'false', title: 'Equation: click to edit' });
  el.append(renderTex(tex, display));
  return el;
}
function rerenderMath(root = editor) {
  for (const m of $$('.math', root)) m.replaceChildren(renderTex(m.getAttribute('data-tex'), m.getAttribute('data-display') === '1'));
}
const EQ_GROUPS = [
  ['Basic', [['x²', '^{2}'], ['xᵢ', '_{i}'], ['a⁄b', '\\frac{a}{b}'], ['√x', '\\sqrt{x}'], ['ⁿ√x', '\\sqrt[n]{x}'], ['∑', '\\sum_{i=1}^{n}'], ['∏', '\\prod_{i=1}^{n}'], ['∫', '\\int_{a}^{b}'], ['lim', '\\lim_{x \\to \\infty}'], ['log', '\\log'], ['ln', '\\ln'], ['exp', '\\exp'], ['( )', '\\left( \\right)'], ['[ ]', '\\left[ \\right]'], ['| |', '\\left| \\right|'], ['‖ ‖', '\\lVert \\rVert']]],
  ['Greek', [['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\varepsilon'], ['θ', '\\theta'], ['λ', '\\lambda'], ['μ', '\\mu'], ['π', '\\pi'], ['ρ', '\\rho'], ['σ', '\\sigma'], ['τ', '\\tau'], ['φ', '\\phi'], ['χ', '\\chi'], ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'], ['Σ', '\\Sigma'], ['Ω', '\\Omega']]],
  ['Operators', [['±', '\\pm'], ['×', '\\times'], ['÷', '\\div'], ['·', '\\cdot'], ['≤', '\\leq'], ['≥', '\\geq'], ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∝', '\\propto'], ['∼', '\\sim'], ['∈', '\\in'], ['∉', '\\notin'], ['⊂', '\\subset'], ['∪', '\\cup'], ['∩', '\\cap'], ['∀', '\\forall'], ['∃', '\\exists'], ['∞', '\\infty'], ['∂', '\\partial'], ['∇', '\\nabla'], ['…', '\\ldots']]],
  ['Arrows', [['→', '\\to'], ['←', '\\leftarrow'], ['⇒', '\\Rightarrow'], ['⇔', '\\Leftrightarrow'], ['↦', '\\mapsto'], ['→ᵈ', '\\xrightarrow{d}'], ['→ᵖ', '\\xrightarrow{p}']]],
  ['Accents', [['x̂', '\\hat{x}'], ['x̄', '\\bar{x}'], ['x̃', '\\tilde{x}'], ['ẋ', '\\dot{x}'], ['x⃗', '\\vec{x}'], ['x′', "x'"], ['𝐱', '\\mathbf{x}'], ['ℝ', '\\mathbb{R}'], ['𝔼', '\\mathbb{E}'], ['𝒩', '\\mathcal{N}'], ['text', '\\text{}']]],
  ['Structures', [['matrix', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}'], ['cases', 'f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}'], ['aligned', '\\begin{aligned} y &= a + b \\\\ &= c \\end{aligned}'], ['binom', '\\binom{n}{k}'], ['overbrace', '\\overbrace{a+b}^{\\text{label}}'], ['underbrace', '\\underbrace{a+b}_{\\text{label}}']]],
  ['Econometrics', [
    ['Regression', 'y_{i} = \\beta_{0} + \\beta_{1} x_{i} + \\varepsilon_{i}'],
    ['Panel FE', 'y_{it} = \\alpha_{i} + \\lambda_{t} + \\beta x_{it} + \\varepsilon_{it}'],
    ['DiD', 'y_{it} = \\alpha + \\beta\\, \\text{Treat}_{i} + \\gamma\\, \\text{Post}_{t} + \\delta\\, (\\text{Treat}_{i} \\times \\text{Post}_{t}) + \\varepsilon_{it}'],
    ['OLS β̂', '\\hat{\\beta} = (X^{\\top} X)^{-1} X^{\\top} y'],
    ['Log wage', '\\ln w_{i} = \\alpha + \\beta\\, \\text{Female}_{i} + X_{i}^{\\top}\\gamma + u_{i}'],
    ['Oaxaca', '\\bar{y}_{m} - \\bar{y}_{f} = (\\bar{X}_{m} - \\bar{X}_{f})^{\\top}\\hat{\\beta}_{m} + \\bar{X}_{f}^{\\top}(\\hat{\\beta}_{m} - \\hat{\\beta}_{f})'],
    ['E[y|x]', '\\mathbb{E}[y \\mid x]'],
    ['Var', '\\operatorname{Var}(\\hat{\\beta})'],
    ['Normal', '\\varepsilon \\sim \\mathcal{N}(0, \\sigma^{2})'],
    ['plim', '\\operatorname*{plim}_{n \\to \\infty} \\hat{\\theta} = \\theta'],
    ['Logit', 'P(y_{i}=1 \\mid x_{i}) = \\frac{e^{x_{i}^{\\top}\\beta}}{1 + e^{x_{i}^{\\top}\\beta}}'],
    ['Loss', '\\min_{\\theta} \\frac{1}{n}\\sum_{i=1}^{n} \\ell(y_{i}, f_{\\theta}(x_{i}))'],
  ]],
];
const eq = { tex: '', display: true, editing: null, group: 'Basic', savedRange: null };
function renderEqPane() {
  const pane = $('#eqPane');
  const input = h('textarea', { class: 'eq-input', rows: 2, spellcheck: 'false', placeholder: 'Type LaTeX, e.g. y_i = \\beta_0 + \\beta_1 x_i + \\varepsilon_i   or use the buttons below' });
  input.value = eq.tex;
  const preview = h('div', { class: 'eq-preview' });
  const draw = () => {
    eq.tex = input.value;
    preview.replaceChildren(eq.tex.trim() ? renderTex(eq.tex, eq.display) : h('span', { class: 'eq-hint' }, 'Preview appears here'));
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitEq(); }
    if (e.key === 'Escape') { e.preventDefault(); cancelEq(); }
  });
  const insertSnippet = (snip) => {
    const s0 = input.selectionStart, s1 = input.selectionEnd;
    const v = input.value;
    const pad = s0 > 0 && /[\w}]$/.test(v.slice(0, s0)) && /^\\/.test(snip) ? ' ' : '';
    input.value = v.slice(0, s0) + pad + snip + v.slice(s1);
    // Put the cursor in the first empty {} or after the snippet.
    const start = s0 + pad.length;
    const emptyAt = snip.indexOf('{}');
    const pos = emptyAt >= 0 ? start + emptyAt + 1 : start + snip.length;
    input.focus();
    input.setSelectionRange(pos, pos);
    draw();
  };
  const modeBtn = (label, val) => h('button', { class: 'seg' + (eq.display === val ? ' on' : ''), onclick: () => { eq.display = val; renderEqPane(); } }, label);
  const groups = h('div', { class: 'eq-groups' }, ...EQ_GROUPS.map(([g]) => h('button', { class: 'eq-gtab' + (eq.group === g ? ' on' : ''), onclick: () => { eq.group = g; renderEqPane(); } }, g)));
  const items = (EQ_GROUPS.find(([g]) => g === eq.group) || EQ_GROUPS[0])[1];
  const palette = h('div', { class: 'eq-palette' + (eq.group === 'Econometrics' || eq.group === 'Structures' ? ' wide' : '') },
    ...items.map(([label, snip]) => h('button', { class: 'eq-sym', title: snip, onmousedown: (e) => e.preventDefault(), onclick: () => insertSnippet(snip) }, label)));
  pane.replaceChildren(
    h('div', { class: 'eq-top' },
      h('div', { class: 'eq-edit' }, input, preview),
      h('div', { class: 'eq-actions' },
        h('div', { class: 'segs' }, modeBtn('Inline', false), modeBtn('Display', true)),
        h('button', { class: 'btn primary', onclick: commitEq }, eq.editing ? 'Update' : 'Insert'),
        eq.editing ? h('button', { class: 'btn', onclick: () => { const m = eq.editing; cancelEq(); m.remove(); scheduleSave(); } }, 'Delete') : null,
        h('button', { class: 'btn', onclick: cancelEq }, 'Cancel'))),
    groups, palette);
  draw();
  setTimeout(() => input.focus(), 0);
}
function startEquation(existing) {
  if (!state.pageId || state.view !== 'page') return;
  eq.savedRange = state.lastRange;
  if (existing) { eq.editing = existing; eq.tex = existing.getAttribute('data-tex'); eq.display = existing.getAttribute('data-display') === '1'; }
  else { eq.editing = null; eq.tex = ''; }
  showTab('equation');
}
function commitEq() {
  const tex = eq.tex.trim();
  if (!tex) { toast('Type an equation first.'); return; }
  if (eq.editing && editor.contains(eq.editing)) {
    eq.editing.replaceWith(makeMath(tex, eq.display));
  } else {
    state.lastRange = eq.savedRange || state.lastRange;
    restoreRange();
    const range = getSelection().getRangeAt(0);
    const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const inChip = host && host.closest('.cite, .file-link, .math, .bib-block');
    if (inChip) { range.setStartAfter(inChip); range.collapse(true); }
    const m = makeMath(tex, eq.display);
    const space = document.createTextNode(' ');
    range.insertNode(space);
    range.insertNode(m);
    const r = document.createRange();
    r.setStartAfter(space);
    r.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    state.lastRange = r.cloneRange();
  }
  scheduleSave();
  eq.editing = null;
  eq.tex = '';
  showTab('home');
}
function cancelEq() {
  eq.editing = null;
  eq.tex = '';
  showTab('home');
  if (eq.savedRange) { state.lastRange = eq.savedRange; restoreRange(); }
}
// Equations become pictures in Word exports, sharp at 3x.
async function mathToImg(original) {
  const svgEl = original.querySelector('svg');
  if (!svgEl) return null;
  const rect = svgEl.getBoundingClientRect();
  const w = Math.max(1, Math.ceil(rect.width)), hgt = Math.max(1, Math.ceil(rect.height));
  const clone = svgEl.cloneNode(true);
  clone.setAttribute('width', w);
  clone.setAttribute('height', hgt);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.style.color = '#000';
  const xml = new XMLSerializer().serializeToString(clone).replace(/currentColor/g, '#000');
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  await img.decode();
  const scale = 3;
  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = hgt * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, w, hgt);
  return { src: canvas.toDataURL('image/png'), w, h: hgt };
}

// ---------- themes ----------
const darkMq = matchMedia('(prefers-color-scheme: dark)');
let themeSetting = localStorage.getItem('theme') || 'system';
function applyTheme() {
  const t = themeSetting === 'system' ? (darkMq.matches ? 'dark' : 'light') : themeSetting;
  document.documentElement.setAttribute('data-theme', t);
}
applyTheme();
darkMq.addEventListener('change', applyTheme);
rd.on('theme', (t) => { themeSetting = t; localStorage.setItem('theme', t); applyTheme(); });
rd.getTheme().then((t) => { if (t) { themeSetting = t; localStorage.setItem('theme', t); applyTheme(); } });

// ---------- activity log ----------
const LOG_META = {
  opened: { icon: '↗', label: 'Opened', cls: 'open' },
  created: { icon: '+', label: 'New file', cls: 'new' },
  modified: { icon: '✎', label: 'Changed', cls: 'mod' },
  moved: { icon: '→', label: 'Moved or renamed to', cls: 'mod' },
  deleted: { icon: '−', label: 'Removed', cls: 'del' },
  note: { icon: '✦', label: 'Note', cls: 'note' },
  page: { icon: '¶', label: 'Write-up', cls: 'note' },
  session: { icon: '◷', label: 'Session', cls: 'time' },
  'session-start': { icon: '●', label: 'Opened project', cls: 'time' },
  focus: { icon: '◎', label: 'Focus', cls: 'time' },
  project: { icon: '★', label: 'Project', cls: 'time' },
  folder: { icon: '▣', label: 'New folder', cls: 'new' },
  renamed: { icon: '→', label: 'Renamed to', cls: 'mod' },
  'moved-app': { icon: '→', label: 'Moved to', cls: 'mod' },
  copied: { icon: '⧉', label: 'Copied to', cls: 'new' },
  imported: { icon: '↓', label: 'Added', cls: 'new' },
  trashed: { icon: '✕', label: 'Moved to Trash', cls: 'del' },
  tagged: { icon: '#', label: 'Tagged', cls: 'note' },
  restored: { icon: '↺', label: 'Restored an earlier version of', cls: 'mod' },
  exported: { icon: '⇪', label: 'Exported', cls: 'note' },
  reference: { icon: '❝', label: 'Reference', cls: 'note' },
};
const LOG_SUFFIX = {
  moved: (e) => ` (was ${e.path2})`,
  renamed: (e) => ` (was ${baseName(e.path2)})`,
  'moved-app': (e) => ` (was ${e.path2})`,
  copied: (e) => ` (from ${e.path2})`,
  imported: (e) => (e.text ? ` (from ${e.text})` : ''),
  tagged: (e) => ` as ${e.text}`,
  restored: (e) => (e.text ? ` (version from ${e.text})` : ''),
};
const FILE_LOG_TYPES = ['created', 'modified', 'moved', 'deleted', 'folder', 'renamed', 'moved-app', 'copied', 'imported', 'trashed', 'restored'];
const FILTERS = {
  all: () => true,
  files: (e) => FILE_LOG_TYPES.includes(e.type),
  opened: (e) => e.type === 'opened',
  notes: (e) => ['note', 'page', 'tagged', 'exported', 'reference'].includes(e.type),
  time: (e) => ['session', 'session-start', 'focus', 'project'].includes(e.type),
};

function logItem(e) {
  const m = LOG_META[e.type] || { icon: '•', label: e.type, cls: '' };
  const body = h('div', { class: 'li-body' });
  if (e.path) {
    const gone = !state.files.has(e.path) && !state.dirs.has(e.path);
    body.append(h('span', { class: 'li-label' }, m.label + ' '), pathLink(e.path, gone));
    const suf = LOG_SUFFIX[e.type] ? LOG_SUFFIX[e.type](e) : '';
    if (suf) body.append(h('span', { class: 'li-sub' }, suf));
    if (e.away) body.append(h('span', { class: 'li-away', title: 'Happened while Research Desk was closed. The time shown is when the file was last saved.' }, 'while away'));
  } else {
    body.append(h('span', { class: 'li-text' }, e.text || m.label));
  }
  return h('div', { class: `li li-${m.cls}`, 'data-id': e.id }, h('span', { class: 'li-ic' }, m.icon), body, h('span', { class: 'li-when' }, fmtTime(e.ts)));
}
function pathLink(rel, gone) {
  return h('a', {
    class: 'li-path' + (gone ? ' gone' : ''), href: '#', title: gone ? `${rel} (no longer in the folder)` : `Open ${rel}`,
    onclick: (ev) => { ev.preventDefault(); if (!gone) openFile(rel); },
    oncontextmenu: (ev) => { if (!gone) showCtx(ev, fileMenu(rel, state.dirs.has(rel))); },
  }, rel);
}

function renderLog() {
  const box = $('#log');
  const test = FILTERS[state.logFilter] || FILTERS.all;
  const items = state.log.filter(test).sort((a, b) => b.ts - a.ts).slice(0, 2000);
  const out = [];
  let lastDay = null;
  for (const e of items) {
    const k = dayKey(e.ts);
    if (k !== lastDay) { out.push(h('div', { class: 'log-day' }, dayLabel(k))); lastDay = k; }
    out.push(logItem(e));
  }
  if (!items.length) out.push(h('div', { class: 'empty' }, 'Nothing here yet.'));
  box.replaceChildren(...out);
  renderToday();
}

function renderToday() {
  const today = dayKey(Date.now());
  const todays = state.log.filter((e) => dayKey(e.ts) === today);
  const opened = todays.filter((e) => e.type === 'opened').length;
  const changed = new Set(todays.filter((e) => FILE_LOG_TYPES.includes(e.type) && e.type !== 'deleted' && e.type !== 'trashed').map((e) => e.path)).size;
  const notes = todays.filter((e) => e.type === 'note').length;
  const stat = (v, label) => h('div', { class: 'stat' }, h('b', {}, v), h('span', {}, label));
  $('#today').replaceChildren(
    h('div', { class: 'today-title' }, 'Today'),
    stat(fmtHM(state.todaySeconds), 'worked'),
    stat(opened, 'opened'),
    stat(changed, 'changed'),
    stat(notes, 'notes'));
}

rd.on('log:new', (e) => {
  if (!state.project || state.log.some((x) => x.id === e.id)) return;
  state.log.push(e);
  renderLog();
});

for (const c of $$('#logFilters .chip')) {
  c.addEventListener('click', () => {
    state.logFilter = c.dataset.f;
    $$('#logFilters .chip').forEach((x) => x.classList.toggle('active', x === c));
    renderLog();
  });
}

const noteBox = $('#logNote');
noteBox.addEventListener('input', () => { noteBox.style.height = 'auto'; noteBox.style.height = noteBox.scrollHeight + 2 + 'px'; });
noteBox.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    const text = noteBox.value.trim();
    if (!text) return;
    try {
      await rd.log.add({ type: 'note', text });
      noteBox.value = '';
      noteBox.style.height = 'auto';
    } catch (err) { toast(errMsg(err)); }
  }
});

// ---------- work time ----------
rd.on('time:update', ({ session, today, idle }) => {
  if (!state.project) return;
  $('#sessionTime').textContent = fmtClock(session);
  $('#sessionPill').classList.toggle('idle', idle);
  const minuteChanged = Math.floor(today / 60) !== Math.floor(state.todaySeconds / 60);
  state.todaySeconds = today;
  if (minuteChanged) renderToday();
});

// ---------- panel resizing ----------
const ws = $('#workspace');
for (const side of ['left', 'right']) {
  const saved = Number(localStorage.getItem('w:' + side));
  if (saved) ws.style.setProperty(`--${side}-w`, saved + 'px');
}
if (localStorage.getItem('hide:left') === '1') ws.classList.add('no-left');
if (localStorage.getItem('hide:right') === '1') ws.classList.add('no-right');
for (const rz of $$('.resizer')) {
  rz.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const side = rz.dataset.side;
    const startX = e.clientX;
    const startW = $('#' + side).getBoundingClientRect().width;
    rz.classList.add('drag');
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const w = Math.max(200, Math.min(560, side === 'left' ? startW + dx : startW - dx));
      ws.style.setProperty(`--${side}-w`, w + 'px');
    };
    const up = () => {
      rz.classList.remove('drag');
      removeEventListener('mousemove', move);
      removeEventListener('mouseup', up);
      localStorage.setItem('w:' + side, Math.round($('#' + side).getBoundingClientRect().width));
    };
    addEventListener('mousemove', move);
    addEventListener('mouseup', up);
  });
}
function togglePanel(side) {
  const on = ws.classList.toggle('no-' + side);
  localStorage.setItem('hide:' + side, on ? '1' : '0');
}

// ---------- menu bar and keys ----------
const EDITOR_CMDS = new Set(['cite', 'reflist-cited', 'reflist-all', 'reflist', 'equation', 'pagefont', 'p', 'h1', 'h2', 'h3', 'quote', 'code', 'bold', 'italic', 'underline', 'strike', 'highlight', 'ul', 'ol', 'check', 'clear', 'table', 'link', 'date', 'hr', 'addrow', 'addcol', 'delrow', 'delcol', 'deltable']);
rd.on('menu', async (cmd) => {
  if (cmd === 'prepare-close') { await saveNow(); rd.readyToClose(); return; }
  if (cmd === 'add-project') return addProject();
  if (cmd === 'home') return state.project && showHome();
  if (cmd === 'focus-toggle') return focusToggle();
  if (cmd === 'focus-reset') return focusReset();
  if (!state.project) return;
  if (cmd === 'save') { state.dirty = true; return saveNow(); }
  if (cmd === 'new-page') return newPage('draft');
  if (cmd === 'new-folder') return newFolder();
  if (cmd === 'export-pdf') return exportPage('pdf');
  if (cmd === 'export-docx') return exportPage('docx');
  if (cmd === 'search') { if ($('#modalWrap').classList.contains('hidden')) searchAll(); return; }
  if (cmd === 'summary') return showSummary(0);
  if (cmd === 'refs') return showRefs();
  if (cmd === 'find') { if (ws.classList.contains('no-left')) togglePanel('left'); $('#treeFilter').focus(); $('#treeFilter').select(); return; }
  if (cmd === 'log-note') { if (ws.classList.contains('no-right')) togglePanel('right'); noteBox.focus(); return; }
  if (cmd === 'toggle-left') return togglePanel('left');
  if (cmd === 'toggle-right') return togglePanel('right');
  if (EDITOR_CMDS.has(cmd)) {
    // Formatting shortcuts only apply to the write-up, not to the filter or note boxes.
    const a = document.activeElement;
    if (a && a !== editor && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) {
      if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') return;
    }
    if (!$('#modalWrap').classList.contains('hidden')) return;
    if (state.view !== 'page') return;
    COMMANDS[cmd]();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideCtx(); hidePop(); if (modalClose) modalClose(); }
});
$('#backBtn').addEventListener('click', showHome);
$('#searchBtn').addEventListener('click', searchAll);
$('#addProjectBtn').addEventListener('click', addProject);

// Refresh "opened 5 min ago" on the start screen now and then.
setInterval(() => { if (!state.project && !$('#home').classList.contains('hidden')) renderHome(); }, 60000);

renderHome();
