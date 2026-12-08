'use strict';
// Citations: look up references from DOIs, links, PDFs and BibTeX, and format them with
// Citation Style Language (CSL) styles. The only network calls the app ever makes live here:
// doi.org and api.crossref.org for lookups, and a link the user pastes, all on user request.

const fs = require('fs');
const path = require('path');
const { Cite, plugins } = require('@citation-js/core');
require('@citation-js/plugin-csl');
require('@citation-js/plugin-bibtex');

const UA = 'ResearchDesk/1.2 (https://github.com/sachinth19/research-desk)';
const TIMEOUT = 20000;

const STYLES = [
  { id: 'apa', label: 'APA 7th edition' },
  { id: 'modern-language-association', label: 'MLA 9th edition' },
  { id: 'chicago-author-date', label: 'Chicago (author-date)' },
  { id: 'chicago-notes-bibliography', label: 'Chicago (notes and bibliography)' },
  { id: 'harvard-cite-them-right', label: 'Harvard (Cite Them Right)' },
  { id: 'ieee', label: 'IEEE' },
  { id: 'vancouver', label: 'Vancouver' },
];
const NUMBERED = new Set(['ieee', 'vancouver']);

let ready = false;
function init() {
  if (ready) return;
  const cfg = plugins.config.get('@csl');
  const dir = path.join(__dirname, 'csl');
  for (const s of STYLES) cfg.styles.add('rd-' + s.id, fs.readFileSync(path.join(dir, s.id + '.csl'), 'utf8'));
  ready = true;
}

// ---------- CSL clean-up ----------
const TYPE_MAP = {
  'journal-article': 'article-journal', 'book-chapter': 'chapter', 'proceedings-article': 'paper-conference',
  'posted-content': 'article', dissertation: 'thesis', 'reference-entry': 'entry', monograph: 'book',
  'edited-book': 'book', 'reference-book': 'book', 'book-section': 'chapter', 'book-part': 'chapter',
  journal: 'periodical', 'report-series': 'report', 'peer-review': 'review', component: 'article',
  JournalArticle: 'article-journal', Preprint: 'article', Text: 'article',
};
const CSL_TYPES = new Set(['article', 'article-journal', 'article-magazine', 'article-newspaper', 'bill', 'book', 'broadcast',
  'chapter', 'dataset', 'entry', 'entry-dictionary', 'entry-encyclopedia', 'figure', 'graphic', 'interview', 'legal_case',
  'legislation', 'manuscript', 'map', 'motion_picture', 'musical_score', 'pamphlet', 'paper-conference', 'patent',
  'personal_communication', 'post', 'post-weblog', 'report', 'review', 'review-book', 'song', 'speech', 'thesis',
  'treaty', 'webpage', 'software', 'standard', 'periodical', 'document']);
const STRING_FIELDS = ['title', 'container-title', 'collection-title', 'publisher', 'publisher-place', 'volume', 'issue',
  'page', 'edition', 'DOI', 'URL', 'ISBN', 'ISSN', 'abstract', 'genre', 'number', 'event', 'event-place',
  'container-title-short', 'title-short', 'language', 'medium', 'note', 'archive', 'source', 'version', 'section',
  'number-of-pages', 'chapter-number', 'collection-number', 'status', 'authority', 'jurisdiction', 'references'];
const NAME_FIELDS = ['author', 'editor', 'translator', 'director', 'container-author', 'collection-editor', 'interviewer', 'recipient', 'composer', 'reviewed-author'];
const DATE_FIELDS = ['issued', 'accessed', 'event-date', 'original-date', 'submitted'];

function str(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.length ? str(v[0]) : '';
  if (typeof v === 'object') return '';
  return String(v).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}
function cleanCSL(raw) {
  const out = {};
  let type = str(raw.type);
  type = TYPE_MAP[type] || type;
  out.type = CSL_TYPES.has(type) ? type : 'article';
  for (const f of STRING_FIELDS) { const v = str(raw[f]); if (v) out[f] = v; }
  if (out.DOI) out.DOI = normalizeDoi(out.DOI) || out.DOI;
  if (out.URL && out.DOI && /doi\.org/i.test(out.URL)) out.URL = `https://doi.org/${out.DOI}`;
  for (const f of NAME_FIELDS) {
    if (!Array.isArray(raw[f])) continue;
    const names = raw[f].map((n) => {
      if (!n || typeof n !== 'object') return null;
      const o = {};
      if (n.family) o.family = str(n.family);
      if (n.given) o.given = str(n.given);
      if (!o.family && n.literal) o.literal = str(n.literal);
      if (!o.family && !o.literal && n.name) o.literal = str(n.name);
      if (n['non-dropping-particle']) o['non-dropping-particle'] = str(n['non-dropping-particle']);
      if (n['dropping-particle']) o['dropping-particle'] = str(n['dropping-particle']);
      if (n.suffix) o.suffix = str(n.suffix);
      return (o.family || o.literal) ? o : null;
    }).filter(Boolean);
    if (names.length) out[f] = names;
  }
  for (const f of DATE_FIELDS) {
    const d = raw[f];
    if (d && Array.isArray(d['date-parts']) && Array.isArray(d['date-parts'][0]) && d['date-parts'][0][0]) {
      out[f] = { 'date-parts': [d['date-parts'][0].slice(0, 3).map((x) => Number(x)).filter((x) => !Number.isNaN(x))] };
    } else if (d && d.raw) out[f] = { raw: str(d.raw) };
    else if (d && d.literal) out[f] = { literal: str(d.literal) };
  }
  if (!out.issued) {
    for (const alt of ['published-print', 'published-online', 'published', 'created']) {
      const d = raw[alt];
      if (d && Array.isArray(d['date-parts']) && d['date-parts'][0] && d['date-parts'][0][0]) {
        out.issued = { 'date-parts': [d['date-parts'][0].slice(0, 3).map(Number)] };
        break;
      }
    }
  }
  return out;
}

// ---------- helpers ----------
const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>]+)/i;
function normalizeDoi(s) {
  if (!s) return null;
  let t = decodeURIComponent(String(s)).trim();
  t = t.replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  const m = t.match(DOI_RE);
  if (!m) return null;
  return m[1].replace(/[.,;:)\]}>]+$/, '').replace(/(\.pdf|\/full|\/abstract|\/epdf|\/pdf)$/i, '');
}
function arxivId(s) {
  const m = String(s || '').match(/arxiv(?:\.org\/(?:abs|pdf)\/|:\s*)(\d{4}\.\d{4,5})(v\d+)?/i);
  return m ? m[1] : null;
}
async function get(url, accept) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: accept || '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  return res;
}
function offlineError(e) {
  if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return new Error('The lookup timed out. Check your internet connection and try again.');
  if (e && /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network/i.test(String(e.message || e) + String(e.cause || ''))) {
    return new Error('Could not reach the internet to look this up. You can still add the reference by hand.');
  }
  return e;
}
const entities = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function parseName(s) {
  const t = str(s);
  if (!t) return null;
  if (t.includes(',')) { const [family, given] = t.split(/,\s*/, 2); return { family, given }; }
  const parts = t.split(/\s+/);
  if (parts.length === 1) return { literal: t };
  return { family: parts.pop(), given: parts.join(' ') };
}
function parseDate(s) {
  const m = String(s || '').match(/(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?/);
  if (!m) return null;
  return { 'date-parts': [[Number(m[1]), m[2] && Number(m[2]), m[3] && Number(m[3])].filter(Boolean)] };
}
function today() { const d = new Date(); return { 'date-parts': [[d.getFullYear(), d.getMonth() + 1, d.getDate()]] }; }

// ---------- lookups ----------
async function fromDOI(doiInput) {
  const doi = normalizeDoi(doiInput);
  if (!doi) throw new Error('That does not look like a DOI.');
  let res;
  try { res = await get(`https://doi.org/${encodeURIComponent(doi).replace(/%2F/g, '/')}`, 'application/vnd.citationstyles.csl+json'); } catch (e) { throw offlineError(e); }
  if (res.status === 404) throw new Error(`DOI not found: ${doi}`);
  if (!res.ok) throw new Error(`DOI lookup failed (${res.status}).`);
  const text = await res.text();
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('The DOI service sent back something unexpected.'); }
  const csl = cleanCSL(raw);
  if (!csl.DOI) csl.DOI = doi;
  return csl;
}

async function searchCrossref(query) {
  const q = String(query || '').trim().slice(0, 400);
  if (q.length < 4) return [];
  let res;
  try {
    res = await get(`https://api.crossref.org/works?rows=6&select=DOI,title,author,issued,container-title,type&query.bibliographic=${encodeURIComponent(q)}`, 'application/json');
  } catch (e) { throw offlineError(e); }
  if (!res.ok) throw new Error(`Crossref search failed (${res.status}).`);
  const data = await res.json();
  return ((data.message && data.message.items) || []).map((it) => ({
    doi: it.DOI,
    title: str(it.title) || '(untitled)',
    authors: (it.author || []).slice(0, 4).map((a) => a.family || a.name).filter(Boolean).join(', ') + ((it.author || []).length > 4 ? ' et al.' : ''),
    year: it.issued && it.issued['date-parts'] && it.issued['date-parts'][0] ? it.issued['date-parts'][0][0] : '',
    container: str(it['container-title']),
  }));
}

function metaFromHtml(html, url) {
  const meta = {};
  for (const m of html.matchAll(/<meta\s+([^>]+?)\/?>/gi)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = entities(a[3] !== undefined ? a[3] : a[4]);
    const key = (attrs.name || attrs.property || '').toLowerCase();
    if (!key || attrs.content == null) continue;
    (meta[key] = meta[key] || []).push(attrs.content.trim());
  }
  const one = (...keys) => { for (const k of keys) if (meta[k] && meta[k][0]) return meta[k][0]; return ''; };
  const titleTag = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const doi = normalizeDoi(one('citation_doi', 'dc.identifier', 'prism.doi', 'bepress_citation_doi')) || null;
  const authorsRaw = meta.citation_author || meta['dc.creator'] || meta.author || meta['article:author'] || [];
  const csl = {
    title: one('citation_title', 'dc.title', 'og:title', 'twitter:title') || entities(titleTag || '').trim(),
    author: authorsRaw.map(parseName).filter(Boolean),
    'container-title': one('citation_journal_title', 'citation_conference_title', 'citation_book_title', 'citation_inbook_title', 'prism.publicationname'),
    volume: one('citation_volume', 'prism.volume'),
    issue: one('citation_issue', 'prism.number'),
    publisher: one('citation_publisher', 'dc.publisher', 'citation_technical_report_institution', 'citation_dissertation_institution'),
    URL: url,
  };
  const fp = one('citation_firstpage', 'prism.startingpage'), lp = one('citation_lastpage', 'prism.endingpage');
  if (fp) csl.page = lp ? `${fp}-${lp}` : fp;
  const date = parseDate(one('citation_publication_date', 'citation_date', 'citation_online_date', 'dc.date', 'article:published_time', 'prism.publicationdate'));
  if (date) csl.issued = date;
  if (meta.citation_journal_title) csl.type = 'article-journal';
  else if (meta.citation_conference_title) csl.type = 'paper-conference';
  else if (meta.citation_dissertation_institution) csl.type = 'thesis';
  else if (meta.citation_technical_report_institution) csl.type = 'report';
  else if (meta.citation_book_title || meta.citation_inbook_title) csl.type = 'chapter';
  else {
    csl.type = 'webpage';
    if (!csl['container-title']) csl['container-title'] = one('og:site_name');
    csl.accessed = today();
  }
  if (meta.citation_pdf_url) csl._pdf = meta.citation_pdf_url[0];
  return { csl: cleanCSL(csl), doi, hasScholarlyTags: !!(meta.citation_title || meta['dc.title']) };
}

async function fromURL(input, pdfHandler) {
  let url = String(input).trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const doiInUrl = /doi\.org\//i.test(url) || /\/doi\/(abs\/|full\/|pdf\/|epdf\/)?10\./i.test(url) ? normalizeDoi(url) : null;
  if (doiInUrl) return { csl: await fromDOI(doiInUrl), source: { type: 'doi', value: doiInUrl } };
  const ax = arxivId(url);
  if (ax) {
    try { return { csl: await fromDOI(`10.48550/arXiv.${ax}`), source: { type: 'url', value: url } }; } catch { /* fall through */ }
  }
  let res;
  try { res = await get(url, 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8'); } catch (e) { throw offlineError(e); }
  if (!res.ok) throw new Error(`That page could not be opened (${res.status}). Some journal sites block apps; try pasting the DOI instead.`);
  const type = res.headers.get('content-type') || '';
  if (/application\/pdf/i.test(type)) {
    const buf = Buffer.from(await res.arrayBuffer());
    const r = await pdfHandler(buf);
    return { ...r, source: { type: 'url', value: url } };
  }
  const html = (await res.text()).slice(0, 4_000_000);
  const { csl, doi } = metaFromHtml(html, res.url || url);
  if (doi) {
    try { const full = await fromDOI(doi); if (!full.URL) full.URL = url; return { csl: full, source: { type: 'url', value: url } }; } catch { /* use page data */ }
  }
  if (!csl.title) throw new Error('No citation details found on that page.');
  return { csl, source: { type: 'url', value: url }, partial: csl.type === 'webpage' };
}

// ---------- PDFs ----------
let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}
async function readPdf(buf) {
  const lib = await loadPdfjs();
  const loadingTask = lib.getDocument({
    data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
  });
  const doc = await loadingTask.promise;
  const out = { info: {}, xmp: '', pages: [], titleGuess: '' };
  try {
    const md = await doc.getMetadata();
    out.info = md.info || {};
    if (md.metadata) out.xmp = JSON.stringify(md.metadata.getAll ? md.metadata.getAll() : {});
  } catch { /* ignore */ }
  const n = Math.min(doc.numPages, 3);
  let best = null;
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const items = tc.items.filter((t) => t.str && t.str.trim());
    out.pages.push(items.map((t) => t.str).join(' '));
    if (i === 1) {
      // The title is usually the largest text near the top of the first page.
      const sized = items.map((t) => ({ s: t.str, h: Math.round(Math.abs(t.transform[3]) * 10) / 10, y: t.transform[5] }));
      const heights = [...new Set(sized.map((t) => t.h))].sort((a, b) => b - a);
      for (const hgt of heights.slice(0, 3)) {
        const text = sized.filter((t) => Math.abs(t.h - hgt) < 0.6).sort((a, b) => b.y - a.y).map((t) => t.s).join(' ').replace(/\s+/g, ' ').trim();
        if (text.length >= 12 && text.length <= 300 && /[a-z]/i.test(text)) { best = text; break; }
      }
    }
    page.cleanup();
  }
  try { await (doc.destroy ? doc.destroy() : loadingTask.destroy()); } catch { /* ignore */ }
  const infoTitle = str(out.info.Title);
  const usable = infoTitle && infoTitle.length > 8 && !/^(microsoft word|untitled|document\d*|\S+\.(docx?|tex|pdf))/i.test(infoTitle);
  out.titleGuess = usable ? infoTitle : (best || '');
  return out;
}
async function fromPDF(buf) {
  let p;
  try { p = await readPdf(buf); } catch (e) { throw new Error('This PDF could not be read. ' + (e && e.message ? e.message : '')); }
  const firstText = p.pages.join('\n');
  const doi = normalizeDoi((p.xmp.match(DOI_RE) || [])[1]) || normalizeDoi(str(p.info.Subject).match(DOI_RE)?.[1]) || normalizeDoi((firstText.match(/doi[:\s/]*\.?(?:org\/)?\s*(10\.\d{4,9}\/\S+)/i) || [])[1]) || normalizeDoi((firstText.match(DOI_RE) || [])[1]);
  if (doi) {
    try { return { csl: await fromDOI(doi), via: 'doi' }; } catch (e) {
      if (!/DOI not found/.test(e.message)) return { error: e.message, guess: { title: p.titleGuess, DOI: doi } };
    }
  }
  const ax = arxivId(firstText);
  if (ax) { try { return { csl: await fromDOI(`10.48550/arXiv.${ax}`), via: 'arxiv' }; } catch { /* continue */ } }
  if (!p.titleGuess) {
    if (!firstText.trim()) return { error: 'This PDF has no readable text (it may be a scan). Add the details by hand.', guess: {} };
    return { error: 'Could not find a DOI or title in this PDF. Add the details by hand.', guess: {} };
  }
  try {
    const candidates = await searchCrossref(p.titleGuess);
    return { candidates, guess: { title: p.titleGuess } };
  } catch (e) {
    return { error: e.message, guess: { title: p.titleGuess } };
  }
}

// ---------- BibTeX ----------
function parseBibtex(text) {
  const c = new Cite(String(text), { forceType: '@bibtex/text' });
  return c.data.map((d) => ({ csl: cleanCSL(d), key: d['citation-key'] || d.id }));
}

// ---------- formatting ----------
function toItems(refs) {
  return refs.map((r) => ({ ...r.csl, id: r.id, 'citation-key': r.key }));
}
function splitEntries(html) {
  const map = {};
  const re = /<div data-csl-entry-id="([^"]+)" class="csl-entry">([\s\S]*?)<\/div>\s*(?=<div data-csl-entry-id|<\/div>\s*$)/g;
  for (const m of html.matchAll(re)) map[m[1]] = m[2].trim();
  return map;
}
function bibliography(refs, style) {
  init();
  if (!refs.length) return { order: [], html: {} };
  const c = new Cite(toItems(refs));
  const html = c.format('bibliography', { format: 'html', template: 'rd-' + style, lang: 'en-US' });
  const map = splitEntries(html);
  const order = [...html.matchAll(/data-csl-entry-id="([^"]+)"/g)].map((m) => m[1]);
  return { order, html: map, full: html };
}
// In-text citations for references in the order they first appear in a document.
function citations(refs, style) {
  init();
  const out = {};
  if (!refs.length) return out;
  const c = new Cite(toItems(refs));
  refs.forEach((r, i) => {
    try {
      if (NUMBERED.has(style)) out[r.id] = style === 'ieee' ? `[${i + 1}]` : `(${i + 1})`;
      else out[r.id] = c.format('citation', { format: 'text', template: 'rd-' + style, lang: 'en-US', entry: [r.id] });
    } catch { out[r.id] = `(${r.key})`; }
  });
  return out;
}
function bibtex(refs, kind = 'bibtex') {
  init();
  if (!refs.length) return '';
  return new Cite(toItems(refs)).format(kind === 'biblatex' ? 'biblatex' : 'bibtex', { format: 'text' })
    .replace(/month = \{([a-z]{3})[^}]*\}/g, 'month = {$1}')
    .split(/\n(?=@)/).map((e) => (/^@misc/i.test(e) || !/\turl = /.test(e) ? e : e.replace(/\thowpublished = \{https?:[^}]*\},\n/, ''))).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function makeKey(csl, taken) {
  const first = csl.author && csl.author[0] ? (csl.author[0].family || csl.author[0].literal || '') : (csl.editor && csl.editor[0] ? csl.editor[0].family || '' : '');
  const year = csl.issued && csl.issued['date-parts'] && csl.issued['date-parts'][0] ? csl.issued['date-parts'][0][0] : 'nd';
  const STOP = new Set(['a', 'an', 'the', 'on', 'of', 'in', 'and', 'for', 'to', 'with', 'from', 'at', 'by', 'is', 'are']);
  const word = (csl.title || '').toLowerCase().normalize('NFKD').replace(/[^\w\s]/g, '').split(/\s+/).find((w) => w && !STOP.has(w)) || '';
  const base = (`${first.normalize('NFKD').replace(/[^\w]/g, '').toLowerCase() || 'ref'}${year}${word}`).replace(/_/g, '').slice(0, 40);
  let key = base, i = 0;
  while (taken.has(key)) key = base + String.fromCharCode(97 + (i++ % 26)) + (i > 26 ? Math.floor(i / 26) : '');
  return key;
}

module.exports = {
  STYLES, NUMBERED, init, cleanCSL, normalizeDoi, fromDOI, fromURL, fromPDF, searchCrossref, parseBibtex,
  bibliography, citations, bibtex, makeKey, metaFromHtml, readPdf,
};
