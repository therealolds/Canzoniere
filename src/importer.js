// Turns songs pasted from the web (chords on the line ABOVE the lyrics) or
// read out of a PDF into ChordPro, in the site's notation (DO RE MI, LAm).
// A port of scripts/add_songs.py (convert) and build_index.py (the lint):
// keep the two in step when changing the rules.

export const CATEGORIES = ['preghiera', 'italiane', 'internazionali', 'scout', 'popolari'];

// ---- Chords -------------------------------------------------------------------
const IT_NOTE = '(?:DO|Do|RE|Re|MI|Mi|FA|Fa|SOL|Sol|LA|La|SI|Si)[#b]?';
const EN_NOTE = '[A-G][#b]?';
const SUFFIX = '(?:maj|min|dim|aug|sus|add|m|M|\\d|\\+|-|°|[#b]\\d|\\([#b]?\\d+\\))*';
const CHORD_RE = new RegExp(`^(${IT_NOTE}|${EN_NOTE})(${SUFFIX})(?:/(${IT_NOTE}|${EN_NOTE}|\\d+))?$`);
const EN_TO_IT = { C: 'DO', D: 'RE', E: 'MI', F: 'FA', G: 'SOL', A: 'LA', B: 'SI' };
// Tokens that may sit on a chord line without being chords: bars, repeats, dots.
const FILLER_RE = /^(?:\|+|\/|-+|x\s?\d+|\(x\s?\d+\)|\.{2,}|…|%|:|\(|\))$/i;

function siteNote(note) {
  const acc = note.length > 1 && '#b'.includes(note.at(-1)) ? note.at(-1) : '';
  const base = note.slice(0, note.length - acc.length);
  return (EN_TO_IT[base] || base.toUpperCase()) + acc;
}

// 'La-' -> 'LAm', 'Bb7' -> 'SIb7', 'Re/Fa#' -> 'RE/FA#'; null if not a chord.
export function asChord(tok) {
  let t = tok.replace(/♯/g, '#').replace(/♭/g, 'b');
  if (t.startsWith('(') && t.endsWith(')')) t = t.slice(1, -1);
  const m = t.match(CHORD_RE);
  if (!m) return null;
  const [, root, suffix, bass] = m;
  let out = siteNote(root) + suffix.replace(/^(?:min|-)/, 'm');
  if (bass) out += '/' + (/^\d+$/.test(bass) ? bass : siteNote(bass));
  return out;
}

// [{col, chord|null, tok}] if every token is a chord or a filler, else null.
function chordLine(line) {
  const out = [...line.matchAll(/\S+/g)].map((m) => ({ col: m.index, chord: asChord(m[0]), tok: m[0] }));
  if (!out.some((t) => t.chord)) return null;
  if (out.some((t) => !t.chord && !FILLER_RE.test(t.tok))) return null;
  return out;
}

// Drop each chord into the lyric at its column. A chord over a space moves
// onto the next word, unless another chord is waiting there.
function merge(tokens, lyric) {
  const chords = tokens.filter((t) => t.chord);
  const places = chords.map(({ col, chord }, k) => {
    let pos = Math.min(col, lyric.length);
    if (pos < lyric.length && lyric[pos] === ' ') {
      let nxt = pos;
      while (nxt < lyric.length && lyric[nxt] === ' ') nxt++;
      if (k + 1 === chords.length || chords[k + 1].col > nxt) pos = nxt;
    }
    return [pos, chord];
  });
  let out = '';
  let last = 0;
  for (const [pos, chord] of places) {
    out += lyric.slice(last, pos) + `[${chord}]`;
    last = pos;
  }
  out += lyric.slice(last);
  return out.trim().replace(/\]\s+\[/g, '] [');
}

const chordsOnly = (tokens) => tokens.map((t) => (t.chord ? `[${t.chord}]` : t.tok)).join(' ');

// ---- Section labels -------------------------------------------------------------
const RIT = 'Rit.';
// label word -> comment to print (null: drop it, e.g. every [Verse] on Ultimate Guitar)
const LABELS = {
  intro: 'Intro', strofa: null, verse: null, verso: null,
  ritornello: RIT, rit: RIT, chorus: RIT, refrain: RIT,
  'pre-rit': 'Pre-rit.', 'pre-chorus': 'Pre-rit.', prechorus: 'Pre-rit.',
  bridge: 'Bridge', ponte: 'Bridge', special: 'Special',
  solo: 'Solo', assolo: 'Solo', strumentale: 'Strumentale', instrumental: 'Strumentale',
  interludio: 'Interludio', interlude: 'Interludio',
  finale: 'Finale', outro: 'Finale', coda: 'Coda', fine: 'Fine',
};
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
const LABEL_RE = new RegExp(
  '^\\s*(?<open>[\\[(])?\\s*(?<word>'
  + Object.keys(LABELS).sort((a, b) => b.length - a.length).map(reEscape).join('|')
  + ')\\b(?<dot>\\.)?\\s*\\d*\\s*(?<rep>x\\s*\\d+|\\(x\\s*\\d+\\)|\\(\\s*\\d+\\s*v\\s*\\))?\\s*(?<close>[\\])])?\\s*(?<colon>:)?\\s*',
  'i',
);
const PAGE_RE = /^\s*(?:page|pagina|pag\.?)\s*\d+\s*(?:\/|di|of)\s*\d+\s*$/i;

// {text, isRit, bracketed, end} if the line opens with a section label.
function label(line) {
  const m = line.match(LABEL_RE);
  if (!m) return null;
  const g = m.groups;
  const rest = line.slice(m[0].length);
  const word = g.word.toLowerCase();
  const bracketed = !!(g.open && g.close);
  const isRit = LABELS[word] === RIT;
  if (!(bracketed || g.colon || !rest.trim() || chordLine(rest) || (isRit && g.dot))) {
    return null; // a lyric that starts with "Solo", "Fine"...
  }
  let text = LABELS[word];
  if (text && g.rep) text += ' x' + g.rep.match(/\d+/)[0];
  return { text, isRit, bracketed, end: m[0].length };
}

// ---- Body conversion --------------------------------------------------------------
function expandTabs(line, size = 8) {
  let out = '';
  for (const ch of line) out += ch === '\t' ? ' '.repeat(size - (out.length % size)) : ch;
  return out;
}

// Text lines without page markers (and the blank lines around them).
function cleanLines(text) {
  const out = [];
  let skipBlank = false;
  for (const raw of text.split('\n')) {
    const line = expandTabs(raw).replace(/\s+$/, '');
    if (PAGE_RE.test(line)) {
      while (out.length && !out.at(-1).trim()) out.pop();
      skipBlank = true;
      continue;
    }
    if (skipBlank && !line.trim()) continue;
    skipBlank = false;
    out.push(line);
  }
  return out;
}

const labelItem = (lab) => ({ kind: 'label', text: lab.text, isRit: lab.isRit, bracketed: lab.bracketed });

// Lines -> items: {kind:'blank'} | {kind:'label', text, isRit, bracketed} | {kind:'line', text}.
function items(input) {
  const lines = [...input];
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let line = lines[i];
    if (!line.trim()) {
      out.push({ kind: 'blank' });
      i++;
      continue;
    }
    let lab = label(line);
    if (lab) {
      out.push(labelItem(lab));
      if (!line.slice(lab.end).trim()) { i++; continue; }
      lines[i] = ' '.repeat(lab.end) + line.slice(lab.end); // keep columns for the chords above
      line = lines[i];
    }
    const chords = chordLine(line);
    if (!chords) {
      out.push({ kind: 'line', text: line.trim() });
      i++;
      continue;
    }
    let nxt = i + 1 < lines.length ? lines[i + 1] : '';
    lab = nxt.trim() ? label(nxt) : null;
    if (lab && nxt.slice(lab.end).trim() && !chordLine(nxt.slice(lab.end))) {
      out.push(labelItem(lab)); // "Rit. Lyrics..." under a chord line
      nxt = lines[i + 1] = ' '.repeat(lab.end) + nxt.slice(lab.end);
    } else if (lab) {
      nxt = '';
    }
    if (nxt.trim() && !chordLine(nxt)) {
      out.push({ kind: 'line', text: merge(chords, nxt) });
      i += 2;
    } else {
      out.push({ kind: 'line', text: chordsOnly(chords) });
      i++;
    }
  }
  return out;
}

function plain(stanza) {
  const text = stanza.filter((it) => it.kind === 'line').map((it) => it.text).join(' ');
  return (text.replace(/\[[^\]]*\]/g, '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []).join(' ');
}

// Chords-above-lyrics text -> ChordPro body, with the chorus marked once.
function convertPlain(text) {
  const stanzas = [];
  let cur = [];
  for (const it of items(cleanLines(text))) {
    if (it.kind === 'blank') {
      if (cur.length) stanzas.push(cur);
      cur = [];
    } else cur.push(it);
  }
  if (cur.length) stanzas.push(cur);

  const blocks = [];
  let chorus = null;
  let k = 0;
  while (k < stanzas.length) {
    let s = stanzas[k];
    k++;
    // A lone label heading the next stanza ("[Chorus]", blank, lyrics). A bare
    // "Rit." between stanzas is a repeat, unless no chorus has been written yet.
    if (s.length === 1 && s[0].kind === 'label' && k < stanzas.length && stanzas[k][0].kind !== 'label') {
      const { isRit, bracketed } = s[0];
      const nxt = stanzas[k];
      if (bracketed || !isRit || chorus === null || plain(nxt) === chorus) {
        s = s.concat(nxt);
        k++;
      }
    }
    const body = s[0].kind === 'label' && s[0].isRit ? s.slice(1) : null;
    if (body && body.some((it) => it.kind === 'line')) {
      if (chorus !== null && plain(body) === chorus) {
        blocks.push(`{comment: ${s[0].text}}`);
        continue;
      }
      if (chorus === null) chorus = plain(body);
      s = [{ kind: 'raw', text: '{start_of_chorus}' }, ...body, { kind: 'raw', text: '{end_of_chorus}' }];
    }
    const out = [];
    for (const it of s) {
      if (it.kind === 'label') { if (it.text) out.push(`{comment: ${it.text}}`); } else out.push(it.text);
    }
    if (out.length) blocks.push(out.join('\n'));
  }
  return blocks.join('\n\n');
}

const DIRECTIVE_RE = /^\{\s*([^:}]+?)\s*(?::\s*(.*?)\s*)?\}\s*$/;
// Directives that live in the form fields, not in the body.
const META_DIRECTIVES = {
  title: 'title', t: 'title', subtitle: 'subtitle', st: 'subtitle', key: 'key',
  categories: 'categories', category: 'categories', tags: 'categories', explicit: 'explicit',
};

// Already ChordPro: keep it, only writing the chords in the site's notation.
function convertChordpro(text) {
  const lines = [];
  for (const line of text.trim().split('\n')) {
    const m = line.trim().match(DIRECTIVE_RE);
    if (m && META_DIRECTIVES[m[1].toLowerCase()]) continue;
    lines.push(line.replace(/\s+$/, '').replace(/\[([^\]]+)\]/g, (all, c) => `[${asChord(c) || c}]`));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const isChordpro = (text) => [...text.matchAll(/\[([^\]\s]+)\]/g)].some((m) => asChord(m[1]));

// Text as it comes from a web page or the clipboard: one kind of newline,
// plain spaces (sites pad chord lines with &nbsp;), no zero-width junk.
function tidy(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[   ]/g, ' ')
    .replace(/[​‌‍﻿]/g, '');
}

// Metadata found in the pasted text itself: a "=== Title | Artist | cat"
// header line (the tbd.txt format) or ChordPro {title:} etc. directives.
function sourceMeta(lines) {
  const meta = {};
  const rest = [];
  for (const line of lines) {
    const m = line.trim().match(DIRECTIVE_RE);
    const field = m && META_DIRECTIVES[m[1].toLowerCase()];
    if (line.startsWith('===') && !('title' in meta)) {
      const parts = line.replace(/^=+/, '').split('|').map((p) => p.trim());
      meta.title = parts[0];
      const cats = (p) => p.split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
      if (parts.length === 2 && cats(parts[1]).every((c) => CATEGORIES.includes(c))) {
        meta.categories = cats(parts[1]);
      } else if (parts.length >= 2) {
        meta.subtitle = parts[1];
        if (parts[2]) meta.categories = cats(parts[2]);
      }
      continue;
    }
    if (field === 'categories') meta.categories = (m[2] || '').split(',').map((c) => c.trim()).filter(Boolean);
    else if (field === 'explicit') meta.explicit = true;
    else if (field) meta[field] = m[2] || '';
    if (!line.startsWith('#')) rest.push(line);
  }
  return { meta, text: rest.join('\n') };
}

// Pasted text -> { meta: fields found in it, body: ChordPro body }.
export function convertText(raw) {
  const { meta, text } = sourceMeta(tidy(raw).split('\n'));
  const body = isChordpro(text) ? convertChordpro(text) : convertPlain(text);
  return { meta, body };
}

// ---- Song file ---------------------------------------------------------------------
export function slugify(s) {
  return s.replace(/[’‘]/g, "'")
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Form fields + body -> the .cho text, as add_songs.py writes it.
export function buildCho({ title, subtitle, categories, key, explicit }, body) {
  const head = [`{title: ${title.trim().toUpperCase()}}`];
  if (subtitle.trim()) head.push(`{subtitle: ${subtitle.trim()}}`);
  if (categories.length) head.push(`{categories: ${categories.join(', ')}}`);
  if (key.trim()) head.push(`{key: ${key.trim()}}`);
  if (explicit) head.push('{explicit}');
  return head.join('\n') + '\n\n' + body.trim() + '\n';
}

// The songs.json entry for a song, as build_index.py makes it.
export function songEntry(fields, body) {
  return {
    slug: fields.slug || slugify(fields.title),
    title: fields.title.trim().toUpperCase(),
    subtitle: fields.subtitle.trim(),
    key: fields.key.trim(),
    categories: fields.categories,
    explicit: !!fields.explicit,
    body: buildCho(fields, body),
  };
}

// ---- Lint (mirrors build_index.py) ---------------------------------------------------
const SITE_CHORD_RE = /^(?:SOL|DO|RE|MI|FA|LA|SI)(?:#|b)?/;
const NOTE = '(?:SOL|DO|RE|MI|FA|LA|SI)(?:#|b)?';
const VALID_CHORD_RE = new RegExp(
  `^${NOTE}(?:maj|min|dim|aug|sus|add|m|M|\\d|\\+|-|°|[#b]\\d|\\([#b]?\\d+\\))*(?:/(?:${NOTE}|\\d+))?$`,
);
const LOOSE_CHORD_RE = /^(?:do|re|mi|fa|sol|la|si|[a-g])(?:#|b)?(?:m|maj|dim|sus|add|\d|\+)*$/i;
const MARKS = new Set(['*', '§', '𝄋']);
const RIT_COMMENT_RE = /^\(?\s*rit(?:ornello)?\b\.?\s*(?:x\s*\d+|\(\s*x\s*\d+\s*\)|\([^)]*\))?\s*\)?\s*:?\s*$/i;

// [{line, msg}] for what the site would draw wrongly in a ChordPro body.
export function lint(body) {
  const out = [];
  const lines = body.split('\n');
  const marked = lines.some((l) => {
    const m = l.match(DIRECTIVE_RE);
    return m && ['start_of_chorus', 'soc'].includes(m[1].toLowerCase());
  });
  lines.forEach((line, i) => {
    const n = i + 1;
    const d = line.match(DIRECTIVE_RE);
    if (d) {
      const name = d[1].toLowerCase();
      const value = (d[2] || '').trim();
      const repeat = name === 'chorus' || (['comment', 'c'].includes(name) && RIT_COMMENT_RE.test(value));
      if (repeat && !marked) {
        out.push({ line: n, msg: 'Rit. senza ritornello: segna il ritornello con «Segna ritornello»' });
      }
      return;
    }
    if ((line.match(/\[/g) || []).length !== (line.match(/\]/g) || []).length) {
      out.push({ line: n, msg: 'parentesi [ ] non bilanciate' });
    }
    const asText = [];
    const malformed = [];
    for (const [, tok] of line.matchAll(/\[([^\]]*)\]/g)) {
      if (MARKS.has(tok)) continue;
      if (SITE_CHORD_RE.test(tok) && !/\s/.test(tok)) {
        if (!VALID_CHORD_RE.test(tok)) malformed.push(`[${tok}]`);
      } else if (SITE_CHORD_RE.test(tok) || tok.includes('[') || tok.length < 2
        || !/\p{L}/u.test(tok) || LOOSE_CHORD_RE.test(tok)) {
        asText.push(`[${tok}]`);
      }
    }
    if (asText.length) out.push({ line: n, msg: `${asText.join(' ')} finirebbe nel testo (accordo rotto?)` });
    if (malformed.length) out.push({ line: n, msg: `${malformed.join(' ')} non è un accordo valido` });
    if (/\S\s+Rit\.?\s*$/.test(line)) {
      out.push({ line: n, msg: 'Rit. in fondo alla riga: mettilo su una riga sua' });
    }
  });
  return out;
}

// ---- PDF -----------------------------------------------------------------------------
// pdf.js is big and only needed here, so it is fetched the first time a PDF
// is opened (this part needs a connection; the rest works offline).
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(`${PDFJS}pdf.min.mjs`).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
      return lib;
    }).catch((err) => {
      pdfjsPromise = null;
      throw new Error('Impossibile caricare il lettore PDF (serve la connessione).', { cause: err });
    });
  }
  return pdfjsPromise;
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// Width of each prefix of `str` in the PDF's units, spread over the item's
// real width in proportion to how wide the letters are in a similar font
// (an "m" is wider than an "i"), so a chord lands on the right letter.
const measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
function charStarts(str, x, width) {
  const n = str.length;
  if (!measureCtx || n === 0) return Array.from({ length: n }, (_, i) => x + (width * i) / n);
  measureCtx.font = '100px sans-serif';
  const total = measureCtx.measureText(str).width || 1;
  const out = [];
  for (let i = 0; i < n; i++) out.push(x + (width * measureCtx.measureText(str.slice(0, i)).width) / total);
  return out;
}

// pdf.js text items -> rows top to bottom: {y, size, text, xs (x of each char)}.
function rowsOf(pieces) {
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const p of pieces) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - p.y) < Math.min(row.size, p.size) * 0.5) row.pieces.push(p);
    else rows.push({ y: p.y, size: p.size, pieces: [p] });
  }
  return rows.map((row) => {
    row.pieces.sort((a, b) => a.x - b.x);
    let text = '';
    const xs = [];
    let end = -Infinity;
    for (const p of row.pieces) {
      // pdf.js often drops the space between words placed separately; two
      // chords over a short syllable can even touch ("Re4" "Re").
      const gap = p.x - end;
      const chords = asChord(p.str.trim()) && asChord(text.split(/\s/).at(-1));
      if (text && !/\s$/.test(text) && !/^\s/.test(p.str) && (gap > p.size * 0.1 || (chords && gap > -1))) {
        text += ' ';
        xs.push(end);
      }
      text += p.str;
      xs.push(...charStarts(p.str, p.x, p.w));
      end = Math.max(end, p.x + p.w);
    }
    ({ text } = splitGlued(text, xs));
    const lead = text.length - text.trimStart().length;
    return {
      y: row.y,
      size: Math.max(...row.pieces.map((p) => p.size)),
      text: text.trim(),
      xs: xs.slice(lead, lead + text.trim().length),
    };
  });
}

// A row of chords where some are written together ("DoRe7"): split them,
// if that makes the whole row chords. xs gets the matching entry.
function splitGlued(text, xs) {
  if (chordLine(text)) return { text };
  let out = text;
  const nxs = [...xs];
  for (const m of [...text.matchAll(/\S+/g)].reverse()) {
    if (asChord(m[0]) || FILLER_RE.test(m[0])) continue;
    const k = [...m[0]].findIndex((_, i) => i > 0 && asChord(m[0].slice(0, i)) && asChord(m[0].slice(i)));
    if (k === -1) return { text };
    const at = m.index + k;
    out = out.slice(0, at) + ' ' + out.slice(at);
    nxs.splice(at, 0, nxs[at]);
  }
  if (!chordLine(out)) return { text };
  xs.splice(0, xs.length, ...nxs);
  return { text: out };
}

// Where the page splits into two columns, or null: the widest strip down the
// middle of the page that no text crosses.
function columnSplit(pieces, pageWidth) {
  const step = pageWidth / 200;
  const used = new Array(200).fill(0);
  for (const p of pieces) {
    if (!p.str.trim()) continue;
    for (let b = Math.floor(p.x / step); b <= Math.min(199, Math.floor((p.x + p.w) / step)); b++) used[b]++;
  }
  let best = null;
  for (let b = 60; b < 140; b++) {
    if (used[b]) continue;
    let e = b;
    while (e < 140 && !used[e]) e++;
    if (!best || e - b > best.len) best = { start: b, len: e - b };
    b = e;
  }
  if (!best || best.len < 3) return null;
  const split = (best.start + best.len / 2) * step;
  const left = pieces.filter((p) => p.x + p.w <= split).length;
  const right = pieces.filter((p) => p.x >= split).length;
  return left > 3 && right > 3 ? split : null;
}

// Rows -> text with each chord row laid out over the character it sits on in
// the lyric row below, so convertText can drop the chords in, as it does
// with text pasted from a chord site.
function rowsToText(rows) {
  // Units: a chord row with the lyric right under it, or a single row.
  const units = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (/^\d{1,3}$/.test(row.text)) continue; // page numbers
    const below = rows[i + 1];
    if (chordLine(row.text) && below && !chordLine(below.text) && row.y - below.y < below.size * 2) {
      units.push({ top: row.y, bottom: below.y, size: below.size, lines: [alignChords(row, below), below.text] });
      i++;
    } else {
      units.push({ top: row.y, bottom: row.y, size: row.size, lines: [row.text] });
    }
  }
  // A blank line where the space above a unit is clearly wider than usual.
  const gaps = units.slice(1).map((u, i) => units[i].bottom - u.top);
  const usual = median(gaps);
  const out = [];
  units.forEach((u, i) => {
    if (i && gaps[i - 1] > usual * 1.5 && gaps[i - 1] - usual > u.size * 0.4) out.push('');
    out.push(...u.lines);
  });
  return out.join('\n');
}

// A chord row rewritten with each chord at the column of the lyric letter
// under its left edge.
function alignChords(chords, lyric) {
  let line = '';
  for (const m of chords.text.matchAll(/\S+/g)) {
    const x = chords.xs[m.index];
    let col = 0;
    while (col + 1 < lyric.xs.length && lyric.xs[col + 1] <= x + lyric.size * 0.15) col++;
    if (x > (lyric.xs.at(-1) ?? 0) + lyric.size * 0.6) {
      col = lyric.text.length + 1 + Math.round((x - (lyric.xs.at(-1) ?? 0)) / (lyric.size * 0.5));
    }
    if (line.length && col <= line.length) col = line.length + 1;
    line += ' '.repeat(col - line.length) + m[0];
  }
  return line;
}

// Open a PDF file; returns { pages: n, page(i, columns) -> {text, title, first} }
// with i from 1 and columns 'auto' | '1' | '2'.
export async function openPdf(file) {
  const lib = await loadPdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const cache = new Map();
  async function page(i, columns = 'auto') {
    const key = `${i}:${columns}`;
    if (cache.has(key)) return cache.get(key);
    const pg = await doc.getPage(i);
    const { width } = pg.getViewport({ scale: 1 });
    const content = await pg.getTextContent();
    const pieces = content.items
      .filter((it) => it.str)
      .map((it) => ({
        str: tidy(it.str),
        x: it.transform[4],
        y: it.transform[5],
        w: it.width,
        size: Math.hypot(it.transform[2], it.transform[3]) || it.height || 10,
      }));
    const split = columns === '1' ? null
      : columns === '2' ? width / 2
        : columnSplit(pieces, width);
    const parts = split === null ? [pieces]
      : [pieces.filter((p) => p.x < split), pieces.filter((p) => p.x >= split)];
    const rows = parts.map(rowsOf);
    const text = rows.map(rowsToText).filter((t) => t.trim()).join('\n\n');
    // The title is most likely the biggest text near the top.
    const all = rows.flat().filter((r) => /\p{L}/u.test(r.text) && !chordLine(r.text));
    const body = median(all.map((r) => r.size));
    const big = all.find((r) => r.size > body * 1.12);
    const result = { text, title: big ? big.text : '', first: all[0] ? all[0].text : '' };
    cache.set(key, result);
    return result;
  }
  return { pages: doc.numPages, page };
}
