import { parseSong, renderSong, plainLyrics, songToText, escapeHtml, transposeChord } from './chordpro.js';
import { mountTuner } from './tuner.js';
import {
  CATEGORIES, convertText, slugify, buildCho, songEntry, lint, openPdf,
} from './importer.js';

// ---- Category display config -------------------------------------------------
const CATEGORY_LABELS = {
  preghiera: 'Canzoni per la preghiera',
  italiane: 'Canzoni italiane',
  internazionali: 'Canzoni internazionali',
  scout: 'Canzoni scout',
  popolari: 'Canzoni popolari',
};
const CATEGORY_ORDER = ['preghiera', 'italiane', 'internazionali', 'scout', 'popolari'];

// Soft gate for explicit songs. NOTE: this is cosmetic — the songs are in the
// source, so it only stops casual access. Change this to your own word.
const EXPLICIT_PASSWORD = 'gemboy';

function categoryLabel(cat) { return CATEGORY_LABELS[cat] || cat; }
function categoryRank(cat) {
  const i = CATEGORY_ORDER.indexOf(cat);
  return i === -1 ? CATEGORY_ORDER.length : i;
}

// ---- State -------------------------------------------------------------------
const state = {
  songs: [],
  bySlug: new Map(),
  showChords: loadPref('showChords', false),
  metronome: loadPref('metronome', false),
  explicitUnlocked: loadPref('explicitUnlocked', false),
  groupBy: loadPref('groupBy', 'category'),
  scrollSpeed: Math.min(5, Math.max(1, Math.round(Number(loadPref('scrollSpeed', 2))) || 2)),
};

// Auto-scroll speeds 1..5, in pixels per second.
const SCROLL_SPEEDS = [8, 14, 22, 32, 45];
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z"/></svg>';

const app = document.getElementById('app');
const searchInput = document.getElementById('search');
const menuBtn = document.getElementById('menu-btn');
const drawer = document.getElementById('drawer');
const backdrop = document.getElementById('drawer-backdrop');

// ---- Utils -------------------------------------------------------------------
// Accent- and case-insensitive normalisation for search (gesù -> gesu).
// Typographic apostrophes fold into ', so "l’amore" (as iPhones type it)
// and "l'amore" find the same songs.
function normalize(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘ʼ´`]/g, "'").toLowerCase();
}

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}
function savePref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

const clampBpm = (v) => Math.max(30, Math.min(300, Math.round(Number(v) || 90)));

// ---- Theme -------------------------------------------------------------------
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(theme) {
  const dark = theme === 'dark' || (theme === 'auto' && darkQuery.matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}

function applyStyle(style) {
  document.documentElement.setAttribute('data-style', style || 'default');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', style === 'medievale' ? '#3b2a17' : '#16181b');
}

// ---- Drawer menu -------------------------------------------------------------
function openMenu() {
  drawer.classList.add('open');
  backdrop.classList.add('open');
  menuBtn.setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  drawer.classList.remove('open');
  backdrop.classList.remove('open');
  menuBtn.setAttribute('aria-expanded', 'false');
}

// ---- Data load ---------------------------------------------------------------
async function loadSongs() {
  const res = await fetch('./songs.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Impossibile caricare songs.json (${res.status})`);
  const raw = await res.json();
  state.songs = raw.map((s) => ({
    ...s,
    search: normalize(`${s.title} ${s.subtitle || ''} ${plainLyrics(s.body)}`),
  }));
  state.bySlug = new Map(state.songs.map((s) => [s.slug, s]));
}

// ---- Views -------------------------------------------------------------------
function renderHome(query = '') {
  const q = normalize(query.trim());
  const pool = state.explicitUnlocked ? state.songs : state.songs.filter((s) => !s.explicit);
  const matches = q ? pool.filter((s) => s.search.includes(q)) : pool;
  const byArtist = state.groupBy === 'artist';
  const NOART = 'Senza artista';

  const toggle = `<div class="view-toggle">
    <button class="vt${byArtist ? '' : ' active'}" data-view="category">Categorie</button>
    <button class="vt${byArtist ? ' active' : ''}" data-view="artist">Artisti</button>
  </div>`;
  const attachToggle = () => {
    app.querySelectorAll('.vt').forEach((b) => b.addEventListener('click', () => {
      state.groupBy = b.dataset.view;
      savePref('groupBy', state.groupBy);
      renderHome(searchInput.value);
    }));
  };

  if (matches.length === 0) {
    app.innerHTML = `${toggle}<p class="empty">Nessuna canzone trovata${q ? ` per “${escapeHtml(query)}”` : ''}.</p>`;
    attachToggle();
    return;
  }

  // Group by category (default) or by artist (subtitle).
  const groups = new Map();
  for (const song of matches) {
    const keys = byArtist
      ? [song.subtitle && song.subtitle.trim() ? song.subtitle.trim() : NOART]
      : (song.categories.length ? song.categories : ['(senza categoria)']);
    for (const k of keys) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(song);
    }
  }
  const sortedKeys = [...groups.keys()].sort((a, b) => {
    if (byArtist) {
      if (a === NOART) return 1;
      if (b === NOART) return -1;
      return a.localeCompare(b, 'it');
    }
    return categoryRank(a) - categoryRank(b) || a.localeCompare(b, 'it');
  });

  const openKey = `open:${state.groupBy}`;
  const openSet = new Set(loadPref(openKey, []));
  const searching = q.length > 0;

  const parts = [toggle];
  if (q) parts.push(`<p class="result-count">${matches.length} risultat${matches.length === 1 ? 'o' : 'i'}</p>`);
  for (const key of sortedKeys) {
    const list = groups.get(key).slice().sort((a, b) => a.title.localeCompare(b.title, 'it'));
    const label = byArtist ? key : categoryLabel(key);
    const open = searching || openSet.has(key);
    parts.push(`<details class="category" data-group="${escapeHtml(key)}"${open ? ' open' : ''}>
      <summary class="category-title">
        <span class="chevron">▸</span>
        <span class="cat-name">${escapeHtml(label)}</span>
        <span class="count">${list.length}</span>
      </summary>
      <ul class="song-list">
        ${list.map((s) => `<li><a href="#/song/${encodeURIComponent(s.slug)}">
          <span class="song-title">${escapeHtml(s.title)}</span>
          ${!byArtist && s.subtitle ? `<span class="song-sub">${escapeHtml(s.subtitle)}</span>` : ''}
          ${s.explicit ? '<span class="explicit-badge">E</span>' : ''}
        </a></li>`).join('')}
      </ul>
    </details>`);
  }
  app.innerHTML = parts.join('\n');
  attachToggle();

  // Remember collapsed/expanded state per view (skip while searching).
  if (!searching) {
    app.querySelectorAll('details.category').forEach((d) => {
      d.addEventListener('toggle', () => {
        const set = new Set(loadPref(openKey, []));
        if (d.open) set.add(d.dataset.group); else set.delete(d.dataset.group);
        savePref(openKey, [...set]);
      });
    });
  }
}

function renderSongView(slug) {
  const song = state.bySlug.get(slug);
  if (!song) {
    app.innerHTML = `<p class="empty">Canzone non trovata. <a href="#/">Torna alle canzoni</a></p>`;
    return;
  }
  if (song.explicit && !state.explicitUnlocked) {
    app.innerHTML = `<section class="page">
      <a class="back" href="#/">‹ Canzoni</a>
      <h1>Contenuto riservato</h1>
      <p class="empty">Questa canzone è bloccata.<br>
      Inserisci la password in <a href="#/settings">Impostazioni</a> per sbloccare i contenuti riservati.</p>
    </section>`;
    return;
  }
  let parsed;
  try {
    parsed = parseSong(song.body);
  } catch {
    app.innerHTML = `<section class="page">
      <a class="back" href="#/">‹ Canzoni</a>
      <h1>${escapeHtml(song.title)}</h1>
      <p class="empty">Impossibile leggere questa canzone.</p>
    </section>`;
    return;
  }
  // Per-view transpose, reset on each open.
  let transpose = 0;

  // Metronome (visual only): tempo seeded from the song's {tempo}, adjustable
  // and remembered per song.
  const metroOn = state.metronome;
  let bpm = clampBpm(loadPref(`tempo:${slug}`, parsed.meta.tempo || 90));
  let running = false;
  let beat = 0;
  let nextBeat = 0;
  let metroRAF = null;
  const stopLoop = () => { if (metroRAF) { cancelAnimationFrame(metroRAF); metroRAF = null; } };

  // Auto-scroll: glides the page down at the chosen speed, keeping the screen
  // awake. Scrolling by hand meanwhile just moves where it carries on from.
  let scrolling = false;
  let scrollRAF = null;
  let wakeLock = null;
  let showScroll = () => {};
  const stopScroll = () => {
    scrolling = false;
    if (scrollRAF) { cancelAnimationFrame(scrollRAF); scrollRAF = null; }
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  };
  async function keepAwake() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!scrolling) { lock.release().catch(() => {}); return; }
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    } catch { /* not allowed: the screen may dim as usual */ }
  }
  // The browser drops the wake lock when the tab is hidden; take it back.
  const onVisible = () => { if (scrolling && document.visibilityState === 'visible') keepAwake(); };
  document.addEventListener('visibilitychange', onVisible);
  function startScroll() {
    scrolling = true;
    keepAwake();
    let pos = window.scrollY;
    let last = performance.now();
    const step = (now) => {
      if (!scrolling) return;
      const dt = Math.min(now - last, 100); // no jump after the tab was in the background
      last = now;
      if (Math.abs(window.scrollY - pos) > 2) pos = window.scrollY;
      pos += SCROLL_SPEEDS[state.scrollSpeed - 1] * dt / 1000;
      window.scrollTo(0, pos);
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1) {
        stopScroll();
        showScroll();
        return;
      }
      scrollRAF = requestAnimationFrame(step);
    };
    scrollRAF = requestAnimationFrame(step);
  }

  // Release the animation loops (and the wake lock) when leaving the page.
  pageCleanup = () => {
    running = false;
    stopLoop();
    stopScroll();
    document.removeEventListener('visibilitychange', onVisible);
  };

  function bindMetro() {
    const toggleBtn = document.getElementById('m-toggle');
    const dotL = document.getElementById('m-l');
    const dotR = document.getElementById('m-r');
    const valEl = document.getElementById('m-val');

    const clearDots = () => { dotL.classList.remove('on'); dotR.classList.remove('on'); };
    const flash = (b) => {
      const left = b % 2 === 0;
      dotL.classList.toggle('on', left);
      dotR.classList.toggle('on', !left);
    };
    const startLoop = () => {
      beat = 0;
      nextBeat = performance.now();
      const tick = (now) => {
        if (!running) return;
        // If we fell far behind (e.g. the tab was backgrounded and rAF paused),
        // resync instead of flashing a burst of catch-up beats.
        if (now - nextBeat > 1000) nextBeat = now;
        while (now >= nextBeat) {
          flash(beat);
          beat += 1;
          nextBeat += 60000 / bpm;
        }
        metroRAF = requestAnimationFrame(tick);
      };
      metroRAF = requestAnimationFrame(tick);
    };

    toggleBtn.onclick = () => {
      running = !running;
      toggleBtn.textContent = running ? 'Ferma' : 'Avvia';
      if (running) startLoop(); else { stopLoop(); clearDots(); }
    };
    const setBpm = (v) => { bpm = clampBpm(v); valEl.textContent = bpm; savePref(`tempo:${slug}`, bpm); };
    document.getElementById('m-minus').onclick = () => setBpm(bpm - 2);
    document.getElementById('m-plus').onclick = () => setBpm(bpm + 2);

    let taps = [];
    document.getElementById('m-tap').onclick = () => {
      const now = performance.now();
      taps = taps.filter((t) => now - t < 3000).concat(now);
      if (taps.length >= 2) {
        const gaps = taps.slice(1).map((t, i) => t - taps[i]);
        setBpm(60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
      }
    };

    if (running) startLoop();
  }

  function bindScroll() {
    const toggle = document.getElementById('as-toggle');
    const speeds = app.querySelectorAll('.as-speed');
    showScroll = () => {
      toggle.innerHTML = scrolling ? PAUSE_ICON : PLAY_ICON;
      toggle.setAttribute('aria-pressed', String(scrolling));
      toggle.setAttribute('aria-label', scrolling ? 'Ferma lo scorrimento' : 'Scorrimento automatico');
      speeds.forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === state.scrollSpeed));
    };
    toggle.onclick = () => {
      if (scrolling) stopScroll(); else startScroll();
      showScroll();
    };
    // Picking a speed also starts the scroll.
    speeds.forEach((b) => {
      b.onclick = () => {
        state.scrollSpeed = Number(b.dataset.speed);
        savePref('scrollSpeed', state.scrollSpeed);
        if (!scrolling) startScroll();
        showScroll();
      };
    });
    showScroll();
  }

  // Redraws (chords toggle, transpose) keep the reader's place: remember the
  // line at the top of the reading area, just under the sticky controls, and
  // put it back at the same height afterwards.
  let drawn = false;
  function readingAnchor() {
    const top = app.querySelector('.song-controls').getBoundingClientRect().bottom;
    for (const el of app.querySelectorAll('.song-body [data-i]')) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top) return { i: Number(el.dataset.i), y: r.top };
    }
    return null;
  }
  function restoreAnchor({ i, y }) {
    // Same block, or the next one drawn (chord-only lines vanish without chords).
    const el = [...app.querySelectorAll('.song-body [data-i]')].find((e) => Number(e.dataset.i) >= i);
    if (el) window.scrollBy(0, el.getBoundingClientRect().top - y);
  }

  function draw() {
    stopLoop();
    const anchor = drawn ? readingAnchor() : null;
    const offset = transpose ? `${transpose > 0 ? '+' : '−'}${Math.abs(transpose)}` : '';
    const keyText = parsed.meta.key
      ? `Tono: ${escapeHtml(transposeChord(parsed.meta.key, transpose))}${offset ? ` (${offset})` : ''}`
      : offset || 'Trasporta';
    const keyTitle = offset ? `Trasposto di ${offset} semiton${Math.abs(transpose) === 1 ? 'o' : 'i'}` : 'Tono originale';
    const keyLabel = `<span class="song-key${offset ? ' shifted' : ''}" title="${keyTitle}">${keyText}</span>`;
    const metroBar = metroOn ? `
        <div class="metronome">
          <button id="m-toggle" class="ctl">${running ? 'Ferma' : 'Avvia'}</button>
          <div class="metro-lights"><span class="dot" id="m-l"></span><span class="dot" id="m-r"></span></div>
          <div class="metro-bpm">
            <button id="m-minus" class="ctl small" title="Rallenta">−</button>
            <span class="metro-val"><b id="m-val">${bpm}</b> BPM</span>
            <button id="m-plus" class="ctl small" title="Accelera">+</button>
            <button id="m-tap" class="ctl small">Tap</button>
          </div>
        </div>` : '';
    app.innerHTML = `
      <article class="song ${state.showChords ? '' : 'hide-chords'}">
        <div class="song-head">
          <a class="back" href="#/">‹ Canzoni</a>
          <h1 class="song-name">${escapeHtml(parsed.meta.title || song.title)}</h1>
          ${parsed.meta.subtitle ? `<p class="song-subtitle">${escapeHtml(parsed.meta.subtitle)}</p>` : ''}
        </div>
        <div class="song-controls">
          <button id="toggle-chords" class="ctl" aria-pressed="${state.showChords}">
            ${state.showChords ? 'Accordi: ON' : 'Accordi: OFF'}
          </button>
          <div class="transpose ${state.showChords ? '' : 'disabled'}">
            <button id="tr-down" class="ctl" title="Abbassa">−</button>
            ${keyLabel}
            <button id="tr-up" class="ctl" title="Alza">+</button>
            <button id="tr-reset" class="ctl" title="Ripristina">↺</button>
          </div>
        </div>
        ${metroBar}
        <div class="song-body">${renderSong(parsed, { transpose, showChords: state.showChords })}</div>
        <div class="autoscroll" role="group" aria-label="Scorrimento automatico">
          <button id="as-toggle" class="as-play"></button>
          ${[1, 2, 3, 4, 5].map((n) => `<button class="as-speed" data-speed="${n}" aria-label="Velocità ${n}">${n}</button>`).join('')}
        </div>
      </article>`;

    document.getElementById('toggle-chords').onclick = () => {
      state.showChords = !state.showChords;
      savePref('showChords', state.showChords);
      draw();
    };
    // Twelve semitones is the same set of chords, so wrap back to the original.
    const shift = (d) => { transpose = (transpose + d) % 12; draw(); };
    document.getElementById('tr-down').onclick = () => shift(-1);
    document.getElementById('tr-up').onclick = () => shift(1);
    document.getElementById('tr-reset').onclick = () => { transpose = 0; draw(); };
    if (metroOn) bindMetro();
    bindScroll();
    if (anchor) restoreAnchor(anchor);
    else if (!drawn) window.scrollTo(0, 0);
    drawn = true;
  }
  draw();
}

// ---- Settings / static pages -------------------------------------------------
function renderSettings() {
  const current = loadPref('theme', 'auto');
  const opt = (val, label) => `<label class="radio">
    <input type="radio" name="theme" value="${val}"${current === val ? ' checked' : ''} />
    <span>${label}</span>
  </label>`;
  const currentStyle = loadPref('style', 'default');
  const styleOpt = (val, label) => `<label class="radio">
    <input type="radio" name="style" value="${val}"${currentStyle === val ? ' checked' : ''} />
    <span>${label}</span>
  </label>`;
  app.innerHTML = `<section class="page">
    <a class="back" href="#/">‹ Canzoni</a>
    <h1>Impostazioni</h1>
    <div class="setting">
      <h2>Tema</h2>
      <div class="radio-group">
        ${opt('light', 'Chiaro')}
        ${opt('dark', 'Scuro')}
        ${opt('auto', 'Automatico (sistema)')}
      </div>
    </div>
    <div class="setting">
      <h2>Stile</h2>
      <div class="radio-group">
        ${styleOpt('default', 'Default')}
        ${styleOpt('medievale', 'Medievale')}
      </div>
    </div>
    <div class="setting">
      <h2>Accordi</h2>
      <label class="radio">
        <input type="checkbox" id="chords-pref"${state.showChords ? ' checked' : ''} />
        <span>Mostra accordi (per chi suona)</span>
      </label>
      <p class="hint">Impostazione salvata: le canzoni si apriranno con gli accordi ${state.showChords ? 'visibili' : 'nascosti'}.</p>
    </div>
    <div class="setting">
      <h2>Metronomo</h2>
      <label class="radio">
        <input type="checkbox" id="metro-pref"${state.metronome ? ' checked' : ''} />
        <span>Mostra il metronomo nelle canzoni</span>
      </label>
      <p class="hint">Un pulsare luminoso a tempo (senza suono) sopra il testo di ogni canzone.</p>
    </div>
    <div class="setting">
      <h2>Contenuti riservati</h2>
      ${state.explicitUnlocked
        ? `<p class="hint">Contenuti riservati <strong>sbloccati</strong>.</p>
           <button id="lock-btn" class="ctl">Blocca di nuovo</button>`
        : `<div class="pass-row">
             <input type="password" id="explicit-pass" class="pass-input" placeholder="Password" autocomplete="off" />
             <button id="unlock-btn" class="ctl">Sblocca</button>
           </div>
           <p class="hint" id="explicit-status">Alcune canzoni sono nascoste finché non inserisci la password.</p>`}
    </div>
  </section>`;
  app.querySelectorAll('input[name="theme"]').forEach((r) => {
    r.addEventListener('change', () => {
      savePref('theme', r.value);
      applyTheme(r.value);
    });
  });
  app.querySelectorAll('input[name="style"]').forEach((r) => {
    r.addEventListener('change', () => {
      savePref('style', r.value);
      applyStyle(r.value);
    });
  });
  const chordsPref = document.getElementById('chords-pref');
  chordsPref.addEventListener('change', () => {
    state.showChords = chordsPref.checked;
    savePref('showChords', state.showChords);
    renderSettings(); // refresh the hint text
  });
  document.getElementById('metro-pref').addEventListener('change', (e) => {
    state.metronome = e.target.checked;
    savePref('metronome', state.metronome);
  });
  const unlockBtn = document.getElementById('unlock-btn');
  if (unlockBtn) {
    const tryUnlock = () => {
      const val = document.getElementById('explicit-pass').value;
      if (val === EXPLICIT_PASSWORD) {
        state.explicitUnlocked = true;
        savePref('explicitUnlocked', true);
        renderSettings();
      } else {
        document.getElementById('explicit-status').textContent = 'Password errata.';
      }
    };
    unlockBtn.addEventListener('click', tryUnlock);
    document.getElementById('explicit-pass').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') tryUnlock();
    });
  }
  const lockBtn = document.getElementById('lock-btn');
  if (lockBtn) {
    lockBtn.addEventListener('click', () => {
      state.explicitUnlocked = false;
      savePref('explicitUnlocked', false);
      renderSettings();
    });
  }
  window.scrollTo(0, 0);
}

function renderInfo() {
  const repo = 'https://github.com/therealolds/Canzoniere';
  app.innerHTML = `<section class="page info">
    <a class="back" href="#/">‹ Canzoni</a>
    <h1>Info</h1>

    <p>Canzoniere del gruppo scout: testi e accordi, con ricerca, accordi
    attivabili/disattivabili, trasposizione per chi suona e accordatore.
    Funziona anche offline.</p>

    <h2>Codice sorgente</h2>
    <p>Il progetto è open source. Puoi vedere il codice, segnalare problemi
    o proporre nuovi canti qui:</p>
    <p><a href="${repo}" target="_blank" rel="noopener">github.com/therealolds/Canzoniere ↗</a></p>

    <h2>Privacy e cookie</h2>
    <ul>
      <li><strong>Nessun cookie</strong> e nessun tracciamento pubblicitario.</li>
      <li>Le tue <strong>preferenze</strong> (tema, accordi on/off, categorie aperte/chiuse)
      sono salvate solo sul tuo dispositivo (<em>localStorage</em>) e non vengono inviate a nessuno.</li>
      <li>L'<strong>accordatore</strong> usa il microfono solo sul momento, dentro il browser:
      l'audio non viene registrato né inviato da nessuna parte.</li>
      <li>Il sito è ospitato su <strong>GitHub Pages</strong>, che può conservare log di accesso
      tecnici standard (come qualsiasi sito web).</li>
    </ul>

    <h2>Uso offline</h2>
    <p>Puoi installare il Canzoniere sul telefono (dal menu del browser,
    “Aggiungi a schermata Home”) e usarlo <strong>senza connessione</strong>,
    utile ai campi e nei bivacchi.</p>

    <h2>Aggiungere o correggere un canto</h2>
    <p>Ogni canto è un file di testo in formato ChordPro nella cartella
    <code>songs/</code>. Le istruzioni complete sono nel
    <a href="${repo}#readme" target="_blank" rel="noopener">README</a>.</p>

    <p class="hint">Per il gruppo scout · in cammino.</p>
  </section>`;
  window.scrollTo(0, 0);
}

function renderUtilities() {
  app.innerHTML = `<section class="page">
    <a class="back" href="#/">‹ Canzoni</a>
    <h1>Strumenti</h1>
    <div class="tool-list">
      <a class="tool-card" href="#/tuner">
        <span class="tool-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h3l2.5-7 4 14 2.5-7H21" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <span class="tool-text"><strong>Accordatore</strong>
        <small>Accorda la chitarra col microfono o con le note di riferimento.</small></span>
      </a>
      <a class="tool-card" href="#/export">
        <span class="tool-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h4" stroke-linecap="round"/></svg></span>
        <span class="tool-text"><strong>Esporta canzoni</strong>
        <small>Seleziona dei canti ed esporta i testi, con o senza accordi.</small></span>
      </a>
      <a class="tool-card" href="#/import">
        <span class="tool-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 10v7M9 14l3 3 3-3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <span class="tool-text"><strong>Importa canzone</strong>
        <small>Incolla un testo con accordi o apri un PDF, correggi e scarica il file da aggiungere.</small></span>
      </a>
    </div>
  </section>`;
  window.scrollTo(0, 0);
}

function renderTuner() {
  pageCleanup = mountTuner(app);
  window.scrollTo(0, 0);
}

function renderExport() {
  const selected = new Set();
  let withChords = false;
  let filter = '';

  app.innerHTML = `<section class="page export">
    <a class="back" href="#/utilities">‹ Strumenti</a>
    <h1>Esporta canzoni</h1>

    <input id="ex-search" class="ex-search" type="search" placeholder="Cerca per titolo o testo…" autocomplete="off" />
    <div class="ex-toolbar">
      <span id="ex-count" class="ex-count">0 selezionate</span>
      <button id="ex-clear" class="ctl small">Deseleziona</button>
      <label class="ex-chords"><input type="checkbox" id="ex-chords" /> Con accordi</label>
    </div>

    <div id="ex-list" class="ex-list"></div>

    <h2 class="tuner-sub">Anteprima</h2>
    <textarea id="ex-out" class="ex-out" readonly placeholder="Seleziona uno o più canti…"></textarea>
    <div class="ex-actions">
      <button id="ex-copy" class="ctl">Copia</button>
      <button id="ex-download" class="ctl">Scarica .txt</button>
      <span id="ex-status" class="hint"></span>
    </div>
  </section>`;

  const searchEl = app.querySelector('#ex-search');
  const listEl = app.querySelector('#ex-list');
  const countEl = app.querySelector('#ex-count');
  const outEl = app.querySelector('#ex-out');
  const statusEl = app.querySelector('#ex-status');

  const isVisible = (s) => state.explicitUnlocked || !s.explicit;

  function buildOutput() {
    const chosen = state.songs
      .filter((s) => selected.has(s.slug) && isVisible(s))
      .sort((a, b) => a.title.localeCompare(b.title, 'it'));
    return chosen.map((s) => {
      try {
        return songToText(parseSong(s.body), { chords: withChords });
      } catch {
        return `${s.title.toUpperCase()}\n(impossibile leggere questo canto)`;
      }
    }).join('\n\n\n');
  }

  function updateOutput() {
    outEl.value = buildOutput();
    const n = [...selected].filter((slug) => {
      const s = state.bySlug.get(slug);
      return s && isVisible(s);
    }).length;
    countEl.textContent = `${n} selezionat${n === 1 ? 'a' : 'e'}`;
    statusEl.textContent = '';
  }

  function renderList() {
    const q = normalize(filter.trim());
    const list = state.songs
      .filter((s) => (!q || s.search.includes(q)) && isVisible(s))
      .sort((a, b) => a.title.localeCompare(b.title, 'it'));
    if (list.length === 0) {
      listEl.innerHTML = `<p class="empty">Nessun canto trovato.</p>`;
      return;
    }
    listEl.innerHTML = list.map((s) => `<label class="ex-item">
      <input type="checkbox" data-slug="${escapeHtml(s.slug)}"${selected.has(s.slug) ? ' checked' : ''} />
      <span class="song-title">${escapeHtml(s.title)}</span>
      ${s.subtitle ? `<span class="song-sub">${escapeHtml(s.subtitle)}</span>` : ''}
    </label>`).join('');
    listEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(cb.dataset.slug); else selected.delete(cb.dataset.slug);
        updateOutput();
      });
    });
  }

  searchEl.addEventListener('input', () => { filter = searchEl.value; renderList(); });
  app.querySelector('#ex-chords').addEventListener('change', (e) => {
    withChords = e.target.checked;
    updateOutput();
  });
  app.querySelector('#ex-clear').addEventListener('click', () => {
    selected.clear();
    renderList();
    updateOutput();
  });
  app.querySelector('#ex-copy').addEventListener('click', async () => {
    if (!outEl.value) { statusEl.textContent = 'Niente da copiare.'; return; }
    try {
      await navigator.clipboard.writeText(outEl.value);
      statusEl.textContent = 'Copiato negli appunti ✓';
    } catch {
      outEl.select();
      document.execCommand('copy');
      statusEl.textContent = 'Copiato ✓';
    }
  });
  app.querySelector('#ex-download').addEventListener('click', () => {
    if (!outEl.value) { statusEl.textContent = 'Niente da scaricare.'; return; }
    const blob = new Blob([outEl.value], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = selected.size === 1 ? `${[...selected][0]}.txt` : 'canzoni.txt';
    a.click();
    URL.revokeObjectURL(url);
    statusEl.textContent = 'File scaricato ✓';
  });

  renderList();
  updateOutput();
  window.scrollTo(0, 0);
}

function downloadFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// Paste a song from a chord site or pick it out of a PDF, fix it by hand,
// then download it as songs.json entries (or a .cho) to add to the repo.
// The work in progress is kept in localStorage, so a reload loses nothing.
function renderImport() {
  const emptyFields = () => ({ title: '', subtitle: '', categories: [], key: '', explicit: false, slug: '' });
  const saved = loadPref('importDraft', null) || {};
  const draft = {
    source: '', body: '', dirty: false, touched: {}, list: [],
    ...saved,
    fields: { ...emptyFields(), ...saved.fields },
  };
  const save = () => savePref('importDraft', draft);
  let pdf = null;
  let pdfPages = [];

  const catBoxes = CATEGORIES.map((c) => `<label class="im-cat">
    <input type="checkbox" value="${c}" /> ${escapeHtml(c)}</label>`).join('');

  app.innerHTML = `<section class="page import">
    <a class="back" href="#/utilities">‹ Strumenti</a>
    <h1>Importa canzone</h1>

    <h2 class="tuner-sub">1 · Testo</h2>
    <div class="im-tabs" role="tablist">
      <button class="im-tab active" data-tab="paste" role="tab">Incolla testo</button>
      <button class="im-tab" data-tab="pdf" role="tab">Da PDF</button>
    </div>
    <div class="im-panel" data-panel="paste">
      <textarea id="im-source" class="ex-out im-source" spellcheck="false" placeholder="Incolla qui il testo con gli accordi sopra le parole, come lo copi dai siti di accordi (italiani o inglesi: Do, La-, Sol7 oppure C, Am, G7). Va bene anche un testo già in ChordPro ([DO]parole)."></textarea>
      <p class="hint">Righe come «Rit.», «[Chorus]», «Strofa 2» vengono riconosciute: il ritornello è segnato una volta sola e poi richiamato.</p>
    </div>
    <div class="im-panel" data-panel="pdf" hidden>
      <div class="im-row">
        <label class="ctl im-file">Scegli file…<input type="file" id="im-file" accept=".pdf,.txt,.cho,application/pdf,text/plain" hidden /></label>
        <label class="im-inline">Colonne
          <select id="im-cols" class="im-input small">
            <option value="auto">automatico</option><option value="1">una</option><option value="2">due</option>
          </select>
        </label>
      </div>
      <p id="im-pdf-status" class="hint">Ogni PDF è impaginato a modo suo: il testo estratto va controllato, ma accordi e parole restano allineati. Serve la connessione la prima volta.</p>
      <div id="im-pdf-box" hidden>
        <input id="im-pdf-search" class="ex-search" type="search" placeholder="Cerca nel PDF (titolo o testo)…" autocomplete="off" />
        <div id="im-pages" class="ex-list"></div>
        <div class="ex-actions">
          <button id="im-pdf-use" class="ctl primary">Usa le pagine scelte</button>
          <span class="hint">Il testo finisce in «Incolla testo», dove puoi togliere quello che non serve.</span>
        </div>
      </div>
    </div>

    <h2 class="tuner-sub">2 · Dati</h2>
    <div class="im-grid">
      <label>Titolo <input id="im-title" class="im-input" data-field="title" autocomplete="off" /></label>
      <label>Autore <input id="im-subtitle" class="im-input" data-field="subtitle" autocomplete="off" placeholder="facoltativo" /></label>
      <label>Tono <input id="im-key" class="im-input" data-field="key" autocomplete="off" placeholder="es. LA (facoltativo)" /></label>
      <label>Nome file <input id="im-slug" class="im-input" data-field="slug" autocomplete="off" spellcheck="false" /></label>
    </div>
    <div class="im-cats" id="im-cats">${catBoxes}
      <label class="im-cat im-explicit"><input type="checkbox" id="im-explicit" /> riservata</label>
    </div>
    <p id="im-meta-hint" class="hint"></p>

    <h2 class="tuner-sub">3 · Correggi</h2>
    <div class="im-tools">
      <button class="ctl small" data-act="chorus" title="Seleziona le righe del ritornello">Segna ritornello</button>
      <button class="ctl small" data-act="rit" title="Ripete qui il ritornello">+ Rit.</button>
      <button class="ctl small" data-act="comment">+ Nota</button>
      <button class="ctl small" id="im-reconvert">Riconverti dal testo</button>
    </div>
    <textarea id="im-body" class="ex-out im-body" spellcheck="false" placeholder="Qui compare la canzone in ChordPro: [DO]accordo prima della sillaba. Puoi correggerla a mano."></textarea>
    <ul id="im-warn" class="im-warn"></ul>
    <div class="im-preview">
      <div class="im-preview-head">Anteprima</div>
      <div id="im-preview" class="song-body"></div>
    </div>

    <h2 class="tuner-sub">4 · Scarica</h2>
    <div class="ex-actions">
      <button id="im-add" class="ctl primary">Aggiungi alla lista</button>
      <button id="im-new" class="ctl">Nuova canzone</button>
    </div>
    <div id="im-list" class="im-list"></div>
    <div class="ex-actions">
      <button id="im-json" class="ctl">Scarica JSON</button>
      <button id="im-cho" class="ctl">Scarica .cho</button>
      <button id="im-copy" class="ctl">Copia JSON</button>
      <span id="im-status" class="hint"></span>
    </div>
    <p class="hint">Il JSON contiene le canzoni della lista (o quella aperta, se la lista è vuota) nel formato di
    <code>songs.json</code>. Per aggiungerle al canzoniere mettilo nella cartella del progetto e lancia
    <code>py scripts/add_songs.py canzoni-nuove.json</code>: crea i file in <code>songs/</code> e rigenera l'indice.</p>
  </section>`;

  const $ = (sel) => app.querySelector(sel);
  const sourceEl = $('#im-source');
  const bodyEl = $('#im-body');
  const statusEl = $('#im-status');
  const fieldEls = [...app.querySelectorAll('[data-field]')];
  const catEls = [...app.querySelectorAll('#im-cats input[value]')];
  const explicitEl = $('#im-explicit');

  const currentEntry = () => songEntry(draft.fields, draft.body);
  const hasSong = () => draft.fields.title.trim() && draft.body.trim();

  function showFields() {
    for (const el of fieldEls) el.value = draft.fields[el.dataset.field];
    if (!draft.touched.slug) $('#im-slug').value = slugify(draft.fields.title);
    for (const el of catEls) el.checked = draft.fields.categories.includes(el.value);
    explicitEl.checked = draft.fields.explicit;
  }

  function updateMetaHint() {
    const slug = draft.fields.slug || slugify(draft.fields.title);
    const msgs = [];
    if (!draft.fields.title.trim()) msgs.push('Manca il titolo.');
    if (!draft.fields.categories.length) msgs.push('Scegli almeno una categoria.');
    if (slug && state.bySlug.has(slug)) {
      msgs.push(`C'è già «${state.bySlug.get(slug).title}» con questo nome file: cambialo, o la sostituiresti.`);
    }
    $('#im-meta-hint').textContent = msgs.join(' ');
  }

  function updatePreview() {
    let html;
    try {
      html = renderSong(parseSong(draft.body), { showChords: true });
    } catch {
      html = '<p class="empty">Impossibile leggere il ChordPro.</p>';
    }
    $('#im-preview').innerHTML = html || '<p class="hint">Niente da mostrare.</p>';
    const warnings = lint(draft.body);
    $('#im-warn').innerHTML = warnings.map((w) => `<li><button class="im-warn-line" data-line="${w.line}">riga ${w.line}</button> ${escapeHtml(w.msg)}</li>`).join('');
    $('#im-reconvert').hidden = !draft.dirty;
  }

  // Fill the fields the text itself names, unless typed by hand already.
  function applyMeta(meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (draft.touched[k] || v === undefined) continue;
      if (k === 'categories') draft.fields.categories = v.filter((c) => CATEGORIES.includes(c));
      else draft.fields[k] = v;
    }
    showFields();
  }

  function convert() {
    const { meta, body } = convertText(draft.source);
    draft.body = body;
    draft.dirty = false;
    bodyEl.value = body;
    applyMeta(meta);
    updateMetaHint();
    updatePreview();
    save();
  }

  let timer = null;
  sourceEl.addEventListener('input', () => {
    draft.source = sourceEl.value;
    clearTimeout(timer);
    // Never overwrite corrections made by hand: then it takes the button.
    timer = setTimeout(() => (draft.dirty ? (updatePreview(), save()) : convert()), 250);
  });
  $('#im-reconvert').addEventListener('click', () => {
    if (confirm('Rigenerare il ChordPro dal testo? Le correzioni fatte a mano si perdono.')) convert();
  });
  bodyEl.addEventListener('input', () => {
    draft.body = bodyEl.value;
    draft.dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => { updatePreview(); save(); }, 200);
  });

  for (const el of fieldEls) {
    el.addEventListener('input', () => {
      draft.fields[el.dataset.field] = el.dataset.field === 'slug' ? slugify(el.value) : el.value;
      draft.touched[el.dataset.field] = el.value !== '';
      if (el.dataset.field === 'title' && !draft.touched.slug) $('#im-slug').value = slugify(el.value);
      updateMetaHint();
      save();
    });
  }
  $('#im-slug').addEventListener('change', (e) => { e.target.value = draft.fields.slug || slugify(draft.fields.title); });
  for (const el of catEls) {
    el.addEventListener('change', () => {
      draft.fields.categories = catEls.filter((c) => c.checked).map((c) => c.value);
      draft.touched.categories = true;
      updateMetaHint();
      save();
    });
  }
  explicitEl.addEventListener('change', () => {
    draft.fields.explicit = explicitEl.checked;
    draft.touched.explicit = true;
    save();
  });

  // ---- Editor helpers
  // Replace bodyEl[start, end) keeping the browser's undo (Ctrl+Z) working.
  function replaceRange(start, end, text) {
    bodyEl.focus();
    bodyEl.setSelectionRange(start, end);
    if (!document.execCommand('insertText', false, text)) bodyEl.setRangeText(text, start, end, 'end');
    bodyEl.dispatchEvent(new Event('input'));
  }
  function lineBounds() {
    const v = bodyEl.value;
    const start = v.lastIndexOf('\n', bodyEl.selectionStart - 1) + 1;
    let end = v.indexOf('\n', Math.max(bodyEl.selectionEnd - (bodyEl.selectionEnd > bodyEl.selectionStart ? 1 : 0), start));
    if (end === -1) end = v.length;
    return { start, end };
  }
  app.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', () => {
    const { start, end } = lineBounds();
    const v = bodyEl.value;
    if (btn.dataset.act === 'chorus') {
      if (bodyEl.selectionStart === bodyEl.selectionEnd) {
        statusEl.textContent = 'Seleziona prima le righe del ritornello.';
        return;
      }
      replaceRange(start, end, `{start_of_chorus}\n${v.slice(start, end).replace(/^\n+|\n+$/g, '')}\n{end_of_chorus}`);
    } else {
      const line = btn.dataset.act === 'rit' ? '{comment: Rit.}' : '{comment: }';
      replaceRange(start, start, `${line}\n`);
      if (btn.dataset.act === 'comment') bodyEl.setSelectionRange(start + 10, start + 10);
    }
    statusEl.textContent = '';
  }));
  $('#im-warn').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-line]');
    if (!btn) return;
    const lines = bodyEl.value.split('\n');
    const n = Number(btn.dataset.line) - 1;
    const start = lines.slice(0, n).reduce((a, l) => a + l.length + 1, 0);
    bodyEl.focus();
    bodyEl.setSelectionRange(start, start + (lines[n] || '').length);
  });

  // ---- Source tabs
  const setTab = (tab) => {
    app.querySelectorAll('.im-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    app.querySelectorAll('.im-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
  };
  app.querySelectorAll('.im-tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

  // ---- PDF
  const pdfStatus = $('#im-pdf-status');
  const pagesEl = $('#im-pages');
  function renderPages() {
    const q = normalize($('#im-pdf-search').value.trim());
    const shown = pdfPages.filter((p) => !q || p.search.includes(q));
    pagesEl.innerHTML = shown.length ? shown.map((p) => `<label class="ex-item">
      <input type="checkbox" data-page="${p.n}"${p.checked ? ' checked' : ''} />
      <span class="song-sub">p. ${p.n}</span>
      <span class="song-title">${escapeHtml(p.title || p.first || '(pagina senza testo)')}</span>
    </label>`).join('') : '<p class="empty">Nessuna pagina trovata.</p>';
  }
  async function readPages() {
    pdfPages = [];
    $('#im-pdf-box').hidden = true;
    for (let i = 1; i <= pdf.pages; i++) {
      pdfStatus.textContent = `Leggo la pagina ${i} di ${pdf.pages}…`;
      const pg = await pdf.page(i, $('#im-cols').value);
      pdfPages.push({ n: i, ...pg, search: normalize(pg.text), checked: false });
    }
    const empty = pdfPages.every((p) => !p.text.trim());
    pdfStatus.textContent = empty
      ? 'Questo PDF non contiene testo (è una scansione?): non si può importare così.'
      : `${pdf.pages} pagin${pdf.pages === 1 ? 'a' : 'e'}. Scegli quelle della canzone.`;
    if (pdf.pages === 1) pdfPages[0].checked = true;
    $('#im-pdf-box').hidden = empty;
    renderPages();
  }
  $('#im-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      sourceEl.value = draft.source = await file.text();
      setTab('paste');
      convert();
      return;
    }
    pdfStatus.textContent = 'Apro il PDF…';
    try {
      pdf = await openPdf(file);
      await readPages();
    } catch (err) {
      pdf = null;
      pdfStatus.textContent = err.message || 'Impossibile leggere il PDF.';
    }
  });
  $('#im-cols').addEventListener('change', async () => {
    if (!pdf) return;
    const checked = new Set(pdfPages.filter((p) => p.checked).map((p) => p.n));
    await readPages();
    pdfPages.forEach((p) => { p.checked = checked.has(p.n); });
    renderPages();
  });
  $('#im-pdf-search').addEventListener('input', renderPages);
  pagesEl.addEventListener('change', (e) => {
    const p = pdfPages.find((x) => x.n === Number(e.target.dataset.page));
    if (p) p.checked = e.target.checked;
  });
  $('#im-pdf-use').addEventListener('click', () => {
    const chosen = pdfPages.filter((p) => p.checked);
    if (!chosen.length) { pdfStatus.textContent = 'Scegli almeno una pagina.'; return; }
    if (draft.dirty && !confirm('Sostituire la canzone aperta? Le correzioni fatte a mano si perdono.')) return;
    sourceEl.value = draft.source = chosen.map((p) => p.text).join('\n\n');
    // The biggest text on the first page is most likely the title.
    if (!draft.touched.title && chosen[0].title) {
      draft.fields.title = chosen[0].title;
      const t = normalize(chosen[0].title);
      const lines = draft.source.split('\n');
      const at = lines.findIndex((l) => normalize(l.trim()) === t);
      if (at !== -1) sourceEl.value = draft.source = lines.filter((_, i) => i !== at).join('\n').replace(/^\n+/, '');
    }
    setTab('paste');
    convert();
    sourceEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // ---- List + downloads
  function renderList() {
    $('#im-list').innerHTML = draft.list.length
      ? `<div class="ex-list">${draft.list.map((s, i) => `<div class="ex-item">
          <span class="song-title">${escapeHtml(s.title)}</span>
          <span class="song-sub">${escapeHtml(s.slug)}.cho</span>
          <span class="im-item-actions">
            <button class="ctl small" data-edit="${i}">Modifica</button>
            <button class="ctl small" data-del="${i}" aria-label="Togli dalla lista">×</button>
          </span>
        </div>`).join('')}</div>`
      : '';
  }
  function loadEntry(s) {
    const { meta, body } = convertText(s.body);
    draft.fields = { ...emptyFields(), ...meta, slug: s.slug, categories: s.categories, explicit: s.explicit };
    draft.touched = { title: true, slug: true, categories: true, subtitle: true, key: true, explicit: true };
    draft.source = '';
    draft.body = body;
    draft.dirty = true;
    sourceEl.value = '';
    bodyEl.value = body;
    showFields();
    updateMetaHint();
    updatePreview();
  }
  function clearSong() {
    draft.fields = emptyFields();
    draft.touched = {};
    draft.source = draft.body = '';
    draft.dirty = false;
    sourceEl.value = bodyEl.value = '';
    showFields();
    updateMetaHint();
    updatePreview();
  }
  $('#im-list').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    if (edit) {
      if (hasSong() && !confirm('Aprire questa canzone? Quella aperta ora, se non l\'hai aggiunta, si perde.')) return;
      const [s] = draft.list.splice(Number(edit.dataset.edit), 1);
      loadEntry(s);
      bodyEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (del) {
      draft.list.splice(Number(del.dataset.del), 1);
    } else return;
    renderList();
    save();
  });
  function check() {
    if (!draft.fields.title.trim()) return 'Manca il titolo.';
    if (!draft.body.trim()) return 'Manca il testo.';
    if (!draft.fields.categories.length) return 'Scegli almeno una categoria.';
    return '';
  }
  $('#im-add').addEventListener('click', () => {
    const err = check();
    if (err) { statusEl.textContent = err; return; }
    const entry = currentEntry();
    const i = draft.list.findIndex((s) => s.slug === entry.slug);
    if (i !== -1) draft.list[i] = entry; else draft.list.push(entry);
    clearSong();
    renderList();
    save();
    statusEl.textContent = `Aggiunta: ${entry.title} ✓`;
    sourceEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#im-new').addEventListener('click', () => {
    if (hasSong() && !confirm('Svuotare la canzone aperta? Se non l\'hai aggiunta alla lista si perde.')) return;
    clearSong();
    save();
  });
  // The list, or else the song being edited.
  function songsToExport() {
    if (draft.list.length) return draft.list;
    const err = check();
    if (err) { statusEl.textContent = err; return null; }
    return [currentEntry()];
  }
  $('#im-json').addEventListener('click', () => {
    const songs = songsToExport();
    if (!songs) return;
    downloadFile(songs.length === 1 ? `${songs[0].slug}.json` : 'canzoni-nuove.json',
      JSON.stringify(songs, null, 1), 'application/json');
    statusEl.textContent = `Scaricat${songs.length === 1 ? 'a 1 canzone' : `e ${songs.length} canzoni`} ✓`;
  });
  $('#im-copy').addEventListener('click', async () => {
    const songs = songsToExport();
    if (!songs) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(songs, null, 1));
      statusEl.textContent = 'JSON copiato negli appunti ✓';
    } catch {
      statusEl.textContent = 'Il browser non permette di copiare: usa «Scarica JSON».';
    }
  });
  $('#im-cho').addEventListener('click', () => {
    const err = check();
    if (err) { statusEl.textContent = err; return; }
    const entry = currentEntry();
    downloadFile(`${entry.slug}.cho`, buildCho(draft.fields, draft.body), 'text/plain');
    statusEl.textContent = `Scaricato ${entry.slug}.cho ✓`;
  });

  sourceEl.value = draft.source;
  bodyEl.value = draft.body;
  showFields();
  updateMetaHint();
  updatePreview();
  renderList();
  pageCleanup = () => clearTimeout(timer);
  window.scrollTo(0, 0);
}

// ---- Router ------------------------------------------------------------------
// Some pages (e.g. the tuner) hold resources (mic, audio) that must be released
// when navigating away.
let pageCleanup = null;

// Where the song list was scrolled (and for which search) when we left it,
// so coming back from a song lands on the same spot instead of wherever the
// song page happened to be scrolled.
let listSpot = null;
let onList = false;

function router() {
  if (pageCleanup) { pageCleanup(); pageCleanup = null; }
  if (onList) listSpot = { y: window.scrollY, query: searchInput.value };
  onList = false;

  const hash = location.hash || '#/';
  const songMatch = hash.match(/^#\/song\/(.+)$/);
  if (songMatch) renderSongView(decodeURIComponent(songMatch[1]));
  else if (hash === '#/settings') renderSettings();
  else if (hash === '#/utilities') renderUtilities();
  else if (hash === '#/tuner') renderTuner();
  else if (hash === '#/export') renderExport();
  else if (hash === '#/import') renderImport();
  else if (hash === '#/info') renderInfo();
  else {
    renderHome(searchInput.value);
    // A different search is a different list: start that one at the top.
    window.scrollTo(0, listSpot && listSpot.query === searchInput.value ? listSpot.y : 0);
    onList = true;
  }
}

// ---- Init --------------------------------------------------------------------
async function init() {
  try {
    await loadSongs();
  } catch (err) {
    app.innerHTML = `<p class="empty">${escapeHtml(err.message)}<br>
      Hai eseguito <code>python scripts/build_index.py</code>?</p>`;
    return;
  }

  const clearBtn = document.getElementById('search-clear');
  const onSearchChange = () => {
    clearBtn.hidden = searchInput.value === '';
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    else renderHome(searchInput.value);
  };
  searchInput.addEventListener('input', onSearchChange);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchInput.value) {
      e.stopPropagation();
      searchInput.value = '';
      onSearchChange();
    }
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchInput.focus();
    onSearchChange();
  });

  // Hamburger menu
  menuBtn.addEventListener('click', () => {
    if (drawer.classList.contains('open')) closeMenu(); else openMenu();
  });
  backdrop.addEventListener('click', closeMenu);
  drawer.querySelectorAll('a[data-nav]').forEach((a) => a.addEventListener('click', closeMenu));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  // Keep "automatic" theme in sync when the OS switches light/dark.
  darkQuery.addEventListener('change', () => {
    if (loadPref('theme', 'auto') === 'auto') applyTheme('auto');
  });

  // The router decides where each page starts (see listSpot); don't let the
  // browser restore an old scroll position first on Back/Forward.
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('hashchange', router);
  router();

  // Register the service worker for offline use (ignored on file://).
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* offline optional */ });
  }
}

init();
