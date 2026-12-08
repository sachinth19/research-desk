'use strict';
// The only bridge between the page and the app. The page cannot touch the disk directly.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
const EVENTS = ['log:new', 'tree:update', 'time:update', 'menu', 'tags:update', 'links:update', 'refs:update', 'theme'];

contextBridge.exposeInMainWorld('rd', {
  projects: {
    list: () => inv('projects:list'),
    add: () => inv('projects:add'),
    rename: (id, name) => inv('projects:rename', id, name),
    remove: (id) => inv('projects:remove', id),
    reveal: (id) => inv('projects:reveal', id),
  },
  project: {
    open: (id) => inv('project:open', id),
    close: () => inv('project:close'),
  },
  files: {
    refresh: () => inv('fs:tree'),
    open: (rel) => inv('fs:open', rel),
    reveal: (rel) => inv('fs:reveal', rel),
    copyPath: (rel) => inv('fs:copyPath', rel),
    // For files dragged in from Finder: returns a project-relative path, or null if outside the project.
    relFromFile: (file) => {
      let p = '';
      try { p = webUtils.getPathForFile(file); } catch { p = ''; }
      return inv('fs:relFromAbs', p);
    },
    mkdir: (parentRel, name) => inv('fs:mkdir', parentRel, name),
    newFile: (parentRel, name) => inv('fs:newFile', parentRel, name),
    rename: (rel, name) => inv('fs:rename', rel, name),
    move: (rels, destRel) => inv('fs:move', rels, destRel),
    copy: (rels, destRel) => inv('fs:copy', rels, destRel),
    importFiles: (files, destRel) => {
      const paths = [];
      for (const f of files) { try { const p = webUtils.getPathForFile(f); if (p) paths.push(p); } catch { /* skip */ } }
      return inv('fs:import', paths, destRel);
    },
    trash: (rels) => inv('fs:trash', rels),
    isText: (rel) => inv('fs:isText', rel),
  },
  tags: { set: (kind, key, tags) => inv('tags:set', kind, key, tags) },
  search: (q) => inv('search', q),
  versions: {
    list: (rel) => inv('versions:list', rel),
    read: (rel, ts) => inv('versions:read', rel, ts),
    current: (rel) => inv('versions:current', rel),
    restore: (rel, ts) => inv('versions:restore', rel, ts),
    saveCopy: (rel, ts) => inv('versions:saveCopy', rel, ts),
  },
  refs: {
    list: () => inv('refs:list'),
    add: (input) => inv('refs:add', input),
    addDoi: (doi, extra) => inv('refs:addDoi', doi, extra),
    addManual: (csl, key, file) => inv('refs:addManual', csl, key, file),
    fromPdf: (rel) => inv('refs:fromPdf', rel),
    update: (id, csl, key) => inv('refs:update', id, csl, key),
    remove: (id) => inv('refs:delete', id),
    settings: (opts) => inv('refs:settings', opts),
    format: (ids, style) => inv('refs:format', ids, style),
    copy: (ids, what, style) => inv('refs:copy', ids, what, style),
    exportBib: (kind) => inv('refs:exportBib', kind),
    forDocument: (keys, style) => inv('refs:forDocument', keys, style),
  },
  exportDoc: (format, title, html, opts) => inv('export', format, title, html, opts),
  getTheme: () => inv('theme:get'),
  revealExport: (file) => inv('export:reveal', file),
  timeData: () => inv('time:get'),
  openUrl: (url) => inv('open:url', url),
  pagesAll: () => inv('pages:readAll'),
  pages: {
    read: (id) => inv('pages:read', id),
    write: (id, html) => inv('pages:write', id, html),
    create: (title, html, kind) => inv('pages:create', title, html, kind),
    setKind: (id, kind) => inv('pages:setKind', id, kind),
    setStyle: (id, font, size) => inv('pages:setStyle', id, font, size),
    rename: (id, title) => inv('pages:rename', id, title),
    remove: (id) => inv('pages:delete', id),
  },
  log: { add: (entry) => inv('log:add', entry) },
  notify: (title, body) => inv('notify', title, body),
  readyToClose: () => inv('app:readyToClose'),
  on: (channel, fn) => {
    if (!EVENTS.includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
