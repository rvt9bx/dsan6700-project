/* Eenie Meenie Movies: front end for the group movie recommender.
 * Plain JavaScript, no framework. FastAPI serves this file at /static/app.js
 * and the page (index.html) at GET /.
 *
 * Sections:
 *   1. Config + state
 *   2. Screen switching + top bar
 *   3. Setup (mode, group size, names)
 *   4. Turns (hand-off, input, live pin, seal)
 *   5. API calls (async job pattern) + mock mode
 *   6. Results
 *   7. Event wiring
 */

// ---------- 1. CONFIG + STATE ----------

// true = fake the API inside this file (no backend needed).
// false = send real requests to the FastAPI server.
const USE_MOCK = false;
const POLL_MS = 1000;          // how often to check job status
const POLL_TIMEOUT_MS = 60000; // give up after a minute
const BUSY_TRIES = 4;          // when the server is busy, wait and try this many times before showing an error

// The mood map (Cozy/Intense, Light/Dark) is paused until the team decides on it.
// true = show the map; false = show idea suggestions and a plain poster instead.
const SHOW_MOOD_MAP = false;

// Raw cosine similarity is not a percentage (issue #52): with our model a random movie already scores about
// 0.50 and strong matches about 0.74. The match % shown is where a score falls between these two, measured
// by scripts/measure_score_range.py over 446 eval queries and all 30,854 movies (BAAI/bge-small-en-v1.5).
// Measure them again after changing EMBED_MODEL.
const MATCH_FLOOR = 0.500;   // the typical score of a random movie: shown as 0%
const MATCH_CEILING = 0.742; // what strong matches reach (90th percentile of each query's best): shown as 100%

// One color per person, in order (person 1 = first color, and so on).
const COLORS = ['#E2553A', '#2C7DA0', '#C48A0E', '#8E4D9E', '#2F8F6B', '#C2457A'];
// Example text shown in the empty text box, a different one for each turn.
const PLACEHOLDERS = [
  "Something cozy with a twist I won't see coming",
  "A heist that's funny, nothing too long",
  "Dark and tense, keep me on the edge of my seat",
  "Feel-good, like a warm blanket",
  "Big loud action, pure fun",
  "Smart sci-fi we'll argue about after",
];
// Colors for placeholder posters: [top of gradient, bottom of gradient, title color].
// Each movie always gets the same one (picked from its title).
const POSTER_TONES = [
  ['#44624D', '#121D16', '#F2D27A'],
  ['#7BA3C9', '#1B2C46', '#FFFFFF'],
  ['#E0A060', '#5C2A10', '#FFF1DC'],
  ['#D7695A', '#6E1F22', '#FFE3DA'],
  ['#9C6BB0', '#3A1D4A', '#F6E7FF'],
  ['#4D9C9A', '#143A3C', '#E3FFF9'],
];

/**
 * Builds a brand-new, empty app state. Used when the page first loads and
 * when someone taps "New movie night".
 * @returns {object} everything the app needs to remember between screens
 */
function freshState() {
  return {
    mode: 'group',            // 'solo' | 'group'
    size: 3,                  // number of people (2-6) in group mode
    names: ['', '', '', '', '', ''],
    texts: [],                // texts[i] = person i's description (kept as they type)
    sealed: [],               // sealed[i] = true once person i has sealed their pick
    noPref: [],               // noPref[i] = true when person i sealed "No preference" (no text)
    oldTexts: [],             // oldTexts[i] = person i's pick before they chose to change it (hidden until they ask)
    filters: [],              // filters[i] = {genres, yearMin, yearMax} for person i
    current: 0,               // who is writing now (any order, see nextUnsealed)
    jobId: null,              // the job the API is running for this group
    results: null,            // {movies, members}, built by toResults()
    shown: 0,                 // which of results.movies is in front (0 = top pick)
    watchedId: null,          // the movie the group said they're watching
    revealed: -1,             // which person's pick is open on results
  };
}
let state = freshState();

const MAX_NAME = 20;          // characters allowed in a name
const MAX_PICK = 300;         // characters allowed in a description
const LAST_NIGHT_KEY = 'eenie:lastNight';  // where this device remembers the last group and picks
// Phones get the Share menu (Messages, WhatsApp, ...); laptops copy the text instead.
const CAN_SHARE = !!navigator.share && window.matchMedia('(pointer: coarse)').matches;

// Shortcuts: $('#id') finds one element on the page, $$('.class') finds all matches.
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

/**
 * Lists the people taking part, with a display name, avatar letter, color and
 * what they wrote. A blank name becomes "You" (solo) or "Person N" (group),
 * and their avatar shows "Y" or the number N.
 * @returns {{i: number, name: string, initial: string, color: string, text: string, noPref: boolean}[]}
 */
function people() {
  const n = state.mode === 'solo' ? 1 : state.size;
  return Array.from({ length: n }, (_, i) => {
    const typed = state.names[i].trim();
    const fallback = state.mode === 'solo' ? 'You' : `Person ${i + 1}`;
    return {
      i,
      name: typed || fallback,
      initial: typed ? typed[0].toUpperCase() : (state.mode === 'solo' ? 'Y' : String(i + 1)),
      color: COLORS[i],
      text: state.texts[i] || '',
      noPref: Boolean(state.noPref[i]),
      filters: filterOf(i),
    };
  });
}

/** How many people (in the current group) have sealed their pick. */
function sealedCount() {
  return people().filter((p) => state.sealed[p.i]).length;
}

/**
 * Finds who should write next: the first person after `from` (wrapping around)
 * who hasn't sealed yet, never `from` itself.
 * @param {number} [from] start after this person; -1 starts from person 1
 * @returns {number} their index, or -1 when everyone has sealed
 */
function nextUnsealed(from = -1) {
  const n = people().length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (i !== from && !state.sealed[i]) return i;
  }
  return -1;
}

// ---------- 2. SCREEN SWITCHING + TOP BAR ----------

/**
 * Shows one screen and hides all the others, updates the top bar, then
 * scrolls to the top. The banner and the moods band only show on the intro.
 * @param {string} screen name of the screen, e.g. 'intro' shows #screen-intro
 */
function show(screen) {
  $$('.screen').forEach((el) => { el.hidden = el.id !== `screen-${screen}`; });
  $('#announce').hidden = screen !== 'intro';
  $('#band').hidden = screen !== 'intro';
  document.body.classList.toggle('is-intro', screen === 'intro');
  if (screen === 'intro') renderLastNight();
  renderNav(screen);
  window.scrollTo(0, 0);
}

/**
 * Fills the right side of the top bar. On the intro it shows a "How it works"
 * link and a short note;
 * everywhere else it shows Setup / Picks / Results with the current step
 * highlighted (on phones only the current step shows).
 * @param {string} screen the screen being shown
 */
function renderNav(screen) {
  if (screen === 'intro') {
    $('#nav').innerHTML = '<button class="link" data-action="how">How it works</button><span class="pill">No sign-up</span>';
    return;
  }
  const step = screen === 'start' ? 0 : (screen === 'loading' || screen === 'results') ? 2 : 1;
  const picks = state.mode === 'solo' ? 'Your pick' : `Picks · ${Math.min(sealedCount() + 1, state.size)} of ${state.size}`;
  const labels = ['Setup', step === 1 ? picks : 'Picks', 'Results'];
  $('#nav').innerHTML = `<div class="steps-nav">${labels.map((label, k) => {
    const cls = k < step ? 'done' : k === step ? 'on' : '';
    return `<span class="${cls}"${k === step ? ' aria-current="step"' : ''}>${k < step ? '✓ ' : ''}${label}</span>`;
  }).join('')}</div>`;
}

// ---------- 3. SETUP ----------

/**
 * Draws the "Who's watching?" screen: highlights the chosen mode, hides the
 * group options in solo mode, and updates the people count and name boxes.
 */
function renderSetup() {
  $$('.mode').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === state.mode));
  $('#group-setup').hidden = state.mode === 'solo';
  $('#size-label').textContent = state.size;
  $('#name-error').hidden = true;
  // Coming back to setup mid-picks keeps everyone's sealed picks.
  $('#begin-btn').firstChild.textContent = sealedCount() > 0 ? 'Continue ' : 'Start ';
  renderNames();
}

/**
 * Draws one name box (with a numbered colored dot) per person. Typing in a box
 * saves the name into state right away. Each row has a remove button (while
 * there are more than two people), and people who already sealed are marked.
 */
function renderNames() {
  const list = $('#name-list');
  list.innerHTML = '';
  const canRemove = state.size > 2;
  people().forEach((p) => {
    const row = document.createElement('div');
    row.className = 'name-row';
    row.innerHTML = `
      <span class="dot" style="background:${p.color}" aria-hidden="true">${p.i + 1}</span>
      <input aria-label="Person ${p.i + 1}" placeholder="Person ${p.i + 1}" maxlength="${MAX_NAME}">
      ${state.sealed[p.i] ? '<span class="status st-sealed">Sealed</span>' : ''}
      ${canRemove ? `<button class="remove" data-remove="${p.i}" aria-label="Remove ${escapeHtml(p.name)}">&times;</button>` : ''}`;
    const input = row.querySelector('input');
    input.value = state.names[p.i];
    input.addEventListener('input', (e) => {
      state.names[p.i] = e.target.value;
      $('#name-error').hidden = true;
    });
    list.appendChild(row);
  });
}

/**
 * Removes one person from the group, with their name and any pick they wrote.
 * Everyone after them moves up one place (and takes the next color).
 * @param {number} i the person to remove
 */
function removePerson(i) {
  state.names.splice(i, 1);
  state.names.push('');
  state.texts.splice(i, 1);
  state.oldTexts.splice(i, 1);
  state.sealed.splice(i, 1);
  state.noPref.splice(i, 1);
  state.filters.splice(i, 1);
  state.size -= 1;
  renderSetup();
}

/**
 * Checks that no two people typed the same name, so the results can tell them
 * apart. Blank names are fine: they become "Person N".
 * @returns {boolean} true when the names are OK; otherwise shows an error
 */
function namesOk() {
  if (state.mode === 'solo') return true;
  const seen = new Set();
  for (const p of people()) {
    const key = state.names[p.i].trim().toLowerCase();
    if (!key) continue;
    if (seen.has(key)) {
      $('#name-error').textContent = "Two people can't have the same name.";
      $('#name-error').hidden = false;
      return false;
    }
    seen.add(key);
  }
  return true;
}

/**
 * Runs when someone taps Start (or Continue) on the setup screen. Starts with
 * the first person who hasn't sealed; if everyone already has, goes straight
 * to the results.
 */
function beginPicks() {
  if (!namesOk()) return;
  if (state.mode === 'solo') { state.current = 0; return startTurn(); }
  const next = nextUnsealed();
  if (next === -1) return submitPicks();
  state.current = next;
  startTurn();
}

// ---------- 4. TURNS ----------

/**
 * Draws everyone's progress in two places:
 *   - the row of envelopes (filled = sealed, outlined = writing now, dashed = waiting)
 *   - the "Picks so far" list on wide screens (avatar, name, envelope, status)
 */
function renderEnvelopes() {
  const all = people();
  const statusOf = (p) => (state.sealed[p.i] ? 'sealed' : p.i === state.current ? 'current' : 'waiting');
  const envHtml = all.map((p) => `<div class="env-wrap">
      <div class="env ${statusOf(p)}" style="--c:${p.color}"></div>
      <span>${escapeHtml(p.name)}</span></div>`).join('');
  $$('.envelopes').forEach((el) => { el.innerHTML = envHtml; });

  const label = { sealed: 'Sealed', current: 'Writing', waiting: 'Waiting' };
  const listHtml = all.map((p) => {
    const s = statusOf(p);
    return `<div class="who-row">${avatar(p)}<span class="grow">${escapeHtml(p.name)}</span>
      <span class="env ${s}" style="--c:${p.color}"></span><span class="status st-${s}">${label[s]}</span></div>`;
  }).join('');
  $$('.who-list').forEach((el) => { el.innerHTML = listHtml; });
}

/**
 * Starts the current person's turn. In group mode it shows the "Pass it to ..."
 * screen first; in solo mode it goes straight to the input screen.
 * The hand-off screen also lists everyone else still waiting, so whoever is
 * actually holding the device can take the turn instead.
 */
function startTurn() {
  if (state.mode === 'solo') return showInput();
  renderEnvelopes();
  const cur = people()[state.current];
  const done = sealedCount();
  $('#handoff-av').innerHTML = avatar(cur, 'xl');
  $$('.js-cur-name').forEach((el) => { el.textContent = cur.name; });
  $('#handoff-sub').textContent = done === 0
    ? 'Everyone else, look away. Picks stay sealed until the end.'
    : `${done} sealed so far. Nobody sees a pick until everyone has written one.`;
  const others = people().filter((p) => p.i !== state.current && !state.sealed[p.i]);
  $('#handoff-swap').hidden = others.length === 0;
  $('#handoff-swap').innerHTML = `<p class="muted small">Not ${escapeHtml(cur.name)}? Tap whoever has the device.</p>
    <div class="swap-list">${others.map((p) => `<button class="swap" data-current="${p.i}">${avatar(p)}${escapeHtml(p.name)}</button>`).join('')}</div>`;
  show('handoff');
}

// ---------- FILTERS (each person's own genre and year filters) ----------
// A filter narrows only that person's own search. Everyone's candidates are then
// pooled and scored on how well they match each person's description.
const GENRES = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
  'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance',
  'Science Fiction', 'Thriller', 'War', 'Western'];   // keep in sync with ALLOWED_GENRES in schemas.py
/** @returns {{genres: string[], yearMin: number|null, yearMax: number|null}} person i's filters (empty if never set) */
function filterOf(i) { return state.filters[i] || { genres: [], yearMin: null, yearMax: null }; }
/** Merges changes into the current person's filters and refreshes the summary line. */
function setFilter(patch) {
  state.filters[state.current] = { ...filterOf(state.current), ...patch };
  renderFilterSummary();
}
/** @returns {string|null} what is wrong with a year range, or null if it is fine */
function yearProblem(f) {
  const bad = (y) => y != null && (y < 1888 || y > 2100);
  if (bad(f.yearMin) || bad(f.yearMax)) return 'Use years between 1888 and 2100.';
  if (f.yearMin != null && f.yearMax != null && f.yearMin > f.yearMax) return '"From" can\'t be later than "To".';
  return null;
}
/** Updates "Any genre, any year" (or the chosen genres and years) next to the Filters heading. */
function renderFilterSummary() {
  const f = filterOf(state.current);
  const parts = [];
  if (f.genres.length) parts.push(f.genres.join(', '));
  if (f.yearMin != null || f.yearMax != null) parts.push(`${f.yearMin ?? '…'}–${f.yearMax ?? '…'}`);
  $('#filter-summary').textContent = parts.join(' · ') || 'Any genre, any year';
}
/** Draws the current person's filters, so nobody sees the previous person's. */
function renderFilters() {
  const f = filterOf(state.current);
  $('#genre-chips').innerHTML = GENRES.map((g) =>
    `<button type="button" class="chip" data-genre="${g}" aria-pressed="${f.genres.includes(g)}">${g}</button>`).join('');
  $('#year-min').value = f.yearMin ?? '';
  $('#year-max').value = f.yearMax ?? '';
  $('#year-error').hidden = true;
  $('#filters').open = f.genres.length > 0 || f.yearMin != null || f.yearMax != null;
  renderFilterSummary();
}
/** @returns {object} one person's filters in the shape the API expects */
function toApiFilter(p) {
  return { genres: p.filters.genres, year_min: p.filters.yearMin, year_max: p.filters.yearMax };
}

/**
 * Shows the input screen for the current person: their avatar and title
 * ("Person 2's turn"), the text box, idea suggestions (or the mood map pin),
 * everyone's progress, and a hint about who goes next.
 */
function showInput() {
  const all = people();
  const cur = all[state.current];
  const solo = state.mode === 'solo';
  const next = solo ? -1 : nextUnsealed(state.current);
  $('#screen-input').style.setProperty('--c', cur.color);
  $('#input-av').innerHTML = avatar(cur, 'lg');
  $('#input-title').textContent = solo ? 'Your pick' : `${cur.name}'s turn`;
  $('#input-sub').textContent = solo ? 'Describe the movie you want tonight.' : 'Everyone else, look away.';
  $('#pick-text').value = cur.text;
  $('#old-pick').hidden = !state.oldTexts[state.current];
  $('#pick-text').placeholder = PLACEHOLDERS[state.current % PLACEHOLDERS.length];
  $('#pick-error').hidden = true;
  renderCount();
  renderFilters();
  $('#seal-btn').textContent = solo ? 'Find my movie' : 'Seal my pick';
  // Someone has to describe a movie, so the last person can't also pass.
  $('#nopref-btn').hidden = solo || all.every((p) => p.i === state.current || (state.sealed[p.i] && p.noPref));
  $('#next-hint').textContent = solo ? ''
    : next === -1 ? 'Last pick. Then everyone opens them together.'
    : `Then pass it to ${all[next].name}`;
  $('#input-side').hidden = solo;
  $('#input-envs').hidden = solo;
  renderEnvelopes();
  $('#input-map').hidden = !SHOW_MOOD_MAP;
  $('#ideas').hidden = SHOW_MOOD_MAP;
  if (SHOW_MOOD_MAP) movePin(cur.text, cur.color);
  else renderIdeas();
  show('input');
  $('#pick-text').focus();
}

/**
 * Shows three example descriptions near the text box. Tapping one adds it to
 * the box. Each turn gets a different three (and not the one already shown as
 * the text box's placeholder). Used while the mood map is paused.
 */
function renderIdeas() {
  const ideas = [1, 2, 3].map((k) => (state.current + k) % PLACEHOLDERS.length);
  $('#ideas').innerHTML = `<span class="muted">Need an idea?</span>
    ${ideas.map((n) => `<button class="idea" data-idea="${n}"><b aria-hidden="true">+</b>${escapeHtml(PLACEHOLDERS[n])}</button>`).join('')}`;
}

/**
 * Adds an idea to whatever the person already wrote, instead of replacing it:
 * "A mystery" + "A heist that's funny" -> "A mystery, a heist that's funny".
 * @param {string} idea the suggestion they tapped
 */
function addIdea(idea) {
  const box = $('#pick-text');
  const typed = box.value.trimEnd();
  const joined = !typed ? idea
    : /[.!?]$/.test(typed) ? `${typed} ${idea}`
    : `${typed.replace(/,$/, '')}, ${idea[0].toLowerCase()}${idea.slice(1)}`;
  box.value = joined.slice(0, MAX_PICK);
  state.texts[state.current] = box.value;
  $('#pick-error').hidden = true;
  renderCount();
  box.focus();
}

/** Shows the character count in the corner of the text box, in red near the limit. */
function renderCount() {
  const used = $('#pick-text').value.length;
  $('#pick-count').textContent = used >= MAX_PICK ? `${MAX_PICK}/${MAX_PICK} · limit reached` : `${used}/${MAX_PICK}`;
  $('#pick-count').classList.toggle('near', MAX_PICK - used <= 30);
}

// Live pin. Placeholder logic: keyword counts.
// TODO: replace with x, y from the backend (similarity to anchor phrases).
const WORDS = {
  cozy: ['cozy', 'cosy', 'warm', 'sweet', 'calm', 'comfort', 'feel-good', 'feel good', 'romance', 'family', 'chill'],
  intense: ['intense', 'tense', 'edge', 'action', 'thriller', 'scary', 'horror', 'loud', 'heist', 'twist', 'suspense'],
  light: ['funny', 'comedy', 'light', 'happy', 'fun', 'silly', 'laugh', 'upbeat', 'musical'],
  dark: ['dark', 'sad', 'grim', 'crime', 'murder', 'serious', 'bleak', 'mystery', 'gritty'],
};

/**
 * Guesses where a description sits on the mood map by counting mood words.
 * More "intense" words push the pin right, more "cozy" words push it left;
 * "dark" pushes it down and "light" pushes it up.
 * @param {string} text what the person typed
 * @returns {{x: number, y: number}} position in percent (kept between 14 and 86
 *   so the pin never touches the edge)
 */
function placeFromText(text) {
  const t = text.toLowerCase();
  const count = (list) => list.filter((w) => t.includes(w)).length;
  const clamp = (v) => Math.max(14, Math.min(86, v));
  return {
    x: clamp(50 + 13 * (count(WORDS.intense) - count(WORDS.cozy))),
    y: clamp(50 + 13 * (count(WORDS.dark) - count(WORDS.light))),
  };
}

/**
 * Moves the person's pin (and the soft circle around it) on the input map to
 * match what they have typed so far.
 * @param {string} text what the person typed
 * @param {string} color the person's color
 */
function movePin(text, color) {
  const { x, y } = placeFromText(text);
  for (const el of [$('#my-pin'), $('#my-halo')]) {
    el.style.left = `${x}%`;
    el.style.top = `${y}%`;
    el.style.setProperty('--c', color);
  }
}

/**
 * Runs when someone taps "Seal my pick" (or "No preference"). Saves their text
 * (or shows an error if it is empty), shows the "Sealed" screen for a moment,
 * then moves on to the next person who hasn't sealed, or sends everyone's
 * picks to the API once everyone has.
 * @param {boolean} [noPref] true = they have no preference: seal with no text,
 *   and the movie is chosen from everyone else's picks
 */
function seal(noPref = false) {
  const text = noPref ? '' : $('#pick-text').value.trim();
  if (!noPref && !text) { $('#pick-error').hidden = false; return; }
  if (!noPref) {
    const problem = yearProblem(filterOf(state.current));
    if (problem) {
      $('#year-error').textContent = problem;
      $('#year-error').hidden = false;
      $('#filters').open = true;
      return;
    }
  }
  state.texts[state.current] = text;
  state.noPref[state.current] = noPref;
  state.oldTexts[state.current] = '';

  if (state.mode === 'solo') return submitPicks();

  // Sealed screen, then on to the next person (or submit if everyone is done).
  const cur = people()[state.current];
  state.sealed[state.current] = true;
  $('#big-envelope').style.setProperty('--c', cur.color);
  $('#sealed-sub').textContent = `${noPref ? `${cur.name} has no preference.` : `${cur.name}'s pick is in.`} ${sealedCount()} of ${state.size} sealed.`;
  const next = nextUnsealed(state.current);
  renderEnvelopes();
  show('sealed');
  setTimeout(() => {
    if (next === -1) return showAllSealed();
    state.current = next;
    startTurn();
  }, 1300);
}

/**
 * Shows "Everyone's sealed!" once the last pick is in: one last chance for
 * anyone to change theirs before the search starts (a button per person),
 * and "Find our movie" to start it.
 */
function showAllSealed() {
  renderEnvelopes();
  $('#change-list').innerHTML = people().map((p) =>
    `<button class="swap" data-change="${p.i}">${avatar(p)}${escapeHtml(p.name)}</button>`).join('');
  show('allsealed');
}

/**
 * Opens a person's turn again so they can change their pick. The box starts
 * empty, so nobody nearby sees what they wrote before; "Show what I wrote"
 * and "Keep my old pick" bring it back.
 * @param {number} i the person's index
 */
function changePick(i) {
  if (state.texts[i]) state.oldTexts[i] = state.texts[i];
  state.texts[i] = '';
  state.sealed[i] = false;
  state.current = i;
  showInput();
}

// ---------- 4b. LAST NIGHT (saved on this device only) ----------

/**
 * Remembers who took part and what they wrote, on this device only (the
 * browser's localStorage; nothing is sent anywhere), so next time "Use last
 * group" fills them in. Called once the results are in.
 */
function saveLastNight() {
  const saved = { mode: state.mode, size: state.size, names: state.names, texts: people().map((p) => p.text) };
  try { localStorage.setItem(LAST_NIGHT_KEY, JSON.stringify(saved)); } catch { /* private window: skip */ }
}

/** @returns {object|null} what saveLastNight() saved, or null if nothing (or storage is blocked) */
function loadLastNight() {
  try { return JSON.parse(localStorage.getItem(LAST_NIGHT_KEY)) || null; } catch { return null; }
}

/**
 * Shows "Use last group: Ana, Ben, Cy" (or "Use my last pick") on the intro,
 * when this device has a saved night.
 */
function renderLastNight() {
  const last = loadLastNight();
  $('#last-night').hidden = !last;
  if (!last) return;
  const names = last.names.slice(0, last.size).map((n, i) => n.trim() || `Person ${i + 1}`);
  $('#last-night').textContent = last.mode === 'solo' ? 'Use my last pick' : `Use last group: ${names.join(', ')}`;
}

/**
 * Starts a new night with the saved group: same names, and everyone's old pick
 * waiting behind "Show what I wrote" / "Keep my old pick" (their box still
 * starts empty, so nobody sees anyone else's).
 */
function useLastNight() {
  const last = loadLastNight();
  if (!last) return;
  state = freshState();
  state.mode = last.mode;
  state.size = last.size;
  state.names = last.names;
  state.oldTexts = last.texts;
  if (state.mode === 'solo') return startTurn();
  renderSetup();
  show('start');
}

/**
 * The text that Share / Copy sends: the movie in front and the next two.
 * @returns {string}
 */
function shareText() {
  const { movies } = state.results;
  const pick = movies[state.shown];
  const name = (m) => (m.year ? `${m.title} (${m.year})` : m.title);
  const others = movies.filter((m) => m !== pick).slice(0, 2).map(name);
  return [
    `🍿 Tonight: ${name(pick)}`,
    others.length ? `Also close: ${others.join(', ')}` : '',
    `Picked with Eenie Meenie Movies: ${location.origin}`,
  ].filter(Boolean).join('\n');
}

/**
 * Opens the phone's Share menu with shareText(), or copies it on a laptop
 * (the button says "Copied!" for 2 seconds). If copying is blocked, shows the
 * text in a box to copy by hand.
 */
async function sharePick() {
  const text = shareText();
  if (CAN_SHARE) {
    try { await navigator.share({ text }); } catch { /* they closed the menu */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    $('#share-btn').textContent = 'Copied!';
    setTimeout(() => { $('#share-btn').textContent = 'Copy to share'; }, 2000);
  } catch {
    window.prompt('Copy this:', text);
  }
}

// ---------- 5. API (async job pattern) ----------
// Matches the FastAPI endpoints in src/movierec/api/main.py (schemas in schemas.py):
//   POST /recommend              body {query_texts: [...], top_k}  -> {job_id, status}
//   GET  /recommend/{id}/status  -> {job_id, status: "pending"|"running"|"completed"|"failed", error}
//   GET  /recommend/{id}/results -> {top_pick, alternates}
//     each movie: {id, title, overview, year, genres, poster_path, group_score,
//                  individual_scores: [{participant_index, score}]}
//
// The whole group goes in ONE job. The backend combines everyone's picks
// and sends back the group's top pick plus a few runners-up. People with
// "No preference" are left out of the job.

// Movies to ask for: the top pick plus runners-up to browse with "Show another pick".
const TOP_K = 8;

/**
 * Sends everyone's picks to the API and shows the results. Steps:
 *   1. POST /recommend once with every person's text, in person order
 *      (skipping anyone with no preference)
 *   2. wait until the job reports "completed"
 *   3. GET the results (the backend has already combined them)
 * The loading screen's checklist advances at each step. If anything fails,
 * it shows an error with a "Try again" button.
 */
async function submitPicks() {
  setLoadStep(0);
  $('#load-error').hidden = true;
  $('#load-busy').hidden = true;
  show('loading');
  try {
    const members = people();
    const mine = state;
    const writers = members.filter((p) => !p.noPref);
    const { job_id } = await startJob({
      query_texts: writers.map((p) => p.text),
      filters: writers.map(toApiFilter),
      top_k: TOP_K,
    });
    if (state !== mine) return;   // they started a new movie night while waiting
    state.jobId = job_id;
    setLoadStep(1);
    await waitForJob(job_id);
    setLoadStep(2);
    const res = await api('GET', `/recommend/${job_id}/results`);
    state.results = toResults(res, members);
    state.shown = 0;
    state.watchedId = null;
    renderResults();
    show('results');
    saveLastNight();
  } catch (err) {
    console.error(err);
    $('#load-busy').hidden = true;
    $('#load-error').hidden = false;
  }
}

/**
 * Starts the job with POST /recommend. If the server is busy (429: too many
 * requests from this device, 503: too many jobs running), it shows
 * "Lots of people are picking right now" with a countdown of the seconds the
 * server asks for (Retry-After), then tries again, up to BUSY_TRIES times.
 * Everyone's picks are kept the whole time.
 * @param {object} body {query_texts, top_k}
 * @returns {Promise<object>} {job_id, status}
 * @throws if it is still busy after BUSY_TRIES, or for any other error
 */
async function startJob(body) {
  for (let tries = 1; ; tries++) {
    try {
      return await api('POST', '/recommend', body);
    } catch (err) {
      if (!err.busy || tries >= BUSY_TRIES) throw err;
      await busyCountdown(err.retryAfter);
    }
  }
}

/**
 * Shows the busy message and counts down, one second at a time.
 * @param {number} seconds from Retry-After; 5 if the server didn't say, at most 60
 */
async function busyCountdown(seconds) {
  const busy = $('#load-busy');
  busy.hidden = false;
  for (let s = Math.min(Math.max(Math.ceil(seconds) || 5, 1), 60); s > 0; s--) {
    $('#busy-sub').textContent = `Trying again in ${s}s…`;
    await sleep(1000);
  }
  $('#busy-sub').textContent = 'Trying again…';
}

/**
 * Asks the API "is this job done yet?" every POLL_MS until it is.
 * @param {string} id the job ID returned by POST /recommend
 * @throws if the job fails or takes longer than POLL_TIMEOUT_MS
 */
async function waitForJob(id) {
  const started = Date.now();
  while (Date.now() - started < POLL_TIMEOUT_MS) {
    const { status, error } = await api('GET', `/recommend/${id}/status`);
    if (status === 'completed') return;
    if (status === 'failed') throw new Error(error || 'Job failed');
    await sleep(POLL_MS);
  }
  throw new Error('Timed out waiting for results');
}

/**
 * Turns the API's {top_pick, alternates} reply into what the results screen draws:
 * every movie in ranked order (top pick first), each with a fit per person.
 * individual_scores is matched to people by participant_index (0 = first text
 * sent, so people with no preference are skipped when counting).
 * Anyone with no score for a movie, or no preference, gets null.
 * Scores become matches from 0 to 1 here (see matchFraction), so the screen never shows raw cosine.
 * @param {object} res the /results reply
 * @param {object[]} members the people, from people()
 * @returns {object} {movies, members} for the results screen
 */
function toResults(res, members) {
  const scoreFor = (m, i) => (m.individual_scores || []).find((s) => s.participant_index === i)?.score ?? null;
  const writers = members.filter((p) => !p.noPref);
  return {
    movies: [res.top_pick, ...(res.alternates || [])].map((m) => ({
      ...m,
      match: matchFraction(m.group_score),
      fits: members.map((p) => (p.noPref ? null : matchFraction(scoreFor(m, writers.indexOf(p))))),
    })),
    // x, y still come from the front end until the API sends them
    members: members.map((p) => ({ name: p.name, noPref: p.noPref, ...placeFromText(p.text) })),
  };
}

/**
 * The one place the front end talks to the FastAPI server. Every request goes
 * through here. When USE_MOCK is true it answers with fake data instead.
 * @param {string} method 'GET' or 'POST'
 * @param {string} path the endpoint, e.g. '/recommend'
 * @param {object} [body] data to send as JSON (POST only)
 * @returns {Promise<object>} the server's JSON reply
 * @throws if the server replies with an error code (404, 500, ...). The error
 *   has busy = true for 429 and 503, and retryAfter = the seconds to wait
 */
async function api(method, path, body) {
  if (USE_MOCK) return mockApi(method, path, body);
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}`);
    err.busy = res.status === 429 || res.status === 503;
    err.retryAfter = Number(res.headers.get('Retry-After'));
    throw err;
  }
  return res.json();
}

// Mock backend that returns exactly what the FastAPI endpoints return,
// so flipping USE_MOCK to false needs no other change.
const mockJobs = {};
const MOCK_MOVIES = [
  { id: '546554', title: 'Knives Out', overview: "A detective untangles a wealthy family's alibis after the patriarch's 85th birthday ends in his death." },
  { id: '661374', title: 'Glass Onion', overview: 'A detective joins a tech billionaire and his friends for a murder-mystery weekend on a private Greek island.' },
  { id: '290250', title: 'The Nice Guys', overview: 'A mismatched pair of private eyes investigate a missing girl in 1970s Los Angeles.' },
  { id: '346648', title: 'Paddington 2', overview: 'Paddington takes on odd jobs to buy a gift for his aunt, until the gift is stolen.' },
  { id: '146233', title: 'Prisoners', overview: 'When two girls go missing, a desperate father takes matters into his own hands.' },
];

/**
 * Pretends to be the FastAPI server so the app works with no backend.
 * Waits 0.3 s like a real network trip, then:
 *   POST /recommend        -> makes a fake job and returns its ID
 *   GET  .../status        -> "running" the first time, "completed" after that
 *   GET  .../results       -> {top_pick, alternates} built from MOCK_MOVIES,
 *                             with a made-up score per person and their average
 * @param {string} method 'GET' or 'POST'
 * @param {string} path the endpoint
 * @param {object} [body] data sent with a POST
 * @returns {Promise<object>} the same shape of reply the real server sends
 */
async function mockApi(method, path, body) {
  await sleep(300);
  if (method === 'POST') {
    const id = `mock-${Object.keys(mockJobs).length + 1}`;
    mockJobs[id] = { polls: 0, queries: body.query_texts, topK: body.top_k };
    return { job_id: id, status: 'pending' };
  }
  const id = path.split('/')[2];
  const job = mockJobs[id];
  if (path.endsWith('/status')) {
    job.polls += 1;
    return { job_id: id, status: job.polls >= 2 ? 'completed' : 'running', error: null };
  }
  // Each person's text gives slightly different scores so the fit bars differ.
  const ranked = MOCK_MOVIES.map((m, i) => {
    const individual_scores = job.queries.map((q, p) => ({
      participant_index: p,
      // 0.74 down to 0.58: the cosine range real top results fall in (scripts/measure_score_range.py)
      score: 0.74 - ((i + q.length) % 5) * 0.04,
    }));
    return { ...m, group_score: avg(individual_scores.map((s) => s.score)), individual_scores };
  }).sort((a, b) => b.group_score - a.group_score).slice(0, job.topK);
  const [top_pick, ...alternates] = ranked;
  return { top_pick, alternates };
}

/**
 * Updates the loading screen checklist: steps before k get a check mark
 * (done), step k spins (working on it), steps after k stay dashed (waiting).
 * @param {number} k 0 = picks received, 1 = searching, 2 = balancing
 */
function setLoadStep(k) {
  $$('#load-steps li').forEach((li) => {
    const n = Number(li.dataset.step);
    li.className = n < k ? 'done' : n === k ? 'active' : 'waiting';
  });
}

// ---------- 6. RESULTS ----------

/**
 * Draws the results screen from state.results for the movie in front
 * (state.shown): the poster stack (that movie in front, the next ones behind
 * it) or the mood map, its title, details and summary, the group-fit ring,
 * everyone's fit bars, and the "also close" movies. Tapping any other movie
 * (in the list or behind the poster) brings it to the front.
 */
function renderResults() {
  const { movies } = state.results;
  const movie = movies[state.shown];
  const group = movie.match;
  const members = state.results.members.map((m, i) => ({ ...m, fit: movie.fits[i] }));
  // Every other pick, best ranked first, so the poster pile and the list below always agree:
  // with #3 in front, #1 and #2 are behind it and listed first
  const ranked = movies.map((m, idx) => ({ ...m, idx }));
  const others = ranked.filter((m) => m.idx !== state.shown).slice(0, 4);
  const alternates = others.slice(0, 2);
  const all = people();
  const solo = state.mode === 'solo';
  const isTop = state.shown === 0;

  // Map: one area + pin per person, poster at the average position.
  const cx = avg(members.map((m) => m.x));
  const cy = avg(members.map((m) => m.y));
  $('#results-map').innerHTML = `
    <span class="axis x-left">Cozy</span><span class="axis x-right">Intense</span>
    <span class="axis y-top">Light</span><span class="axis y-bottom">Dark</span>
    ${members.map((m, i) => `<div class="area" style="left:${m.x}%;top:${m.y}%;--c:${COLORS[i]}"></div>`).join('')}
    ${members.map((m, i) => `<div class="pin" style="left:${m.x}%;top:${m.y}%;--c:${COLORS[i]}"></div>`).join('')}
    <div style="position:absolute;left:${cx}%;top:${cy}%">${posterHtml(movie)}</div>`;
  $('#results-map').hidden = !SHOW_MOOD_MAP;

  // While the map is paused: the pick in front, up to two runners-up fanned out behind.
  $('#results-poster').hidden = SHOW_MOOD_MAP;
  // The posters behind are for mouse and touch; the "Also close" buttons below do the same for keyboards.
  $('#results-poster').innerHTML = `
    ${alternates.map((a, k) => posterHtml(a, `back b${k + 1}`, `data-show="${a.idx}" aria-hidden="true"`)).join('')}
    <span class="ribbon">${!isTop ? `Pick ${state.shown + 1} of ${movies.length}` : solo ? 'Your pick' : "Tonight's pick"}</span>
    ${posterHtml(movie, 'front')}`;

  $('#results-title').textContent = !isTop ? 'Also close' : solo ? 'Your match' : 'Your overlap';
  $('#movie-title').textContent = movie.title;
  // The API only sends id, title, score, overview today; the rest shows up when it's added.
  const meta = [
    movie.year,
    movie.runtime_min && formatRuntime(movie.runtime_min),
    ...(movie.genres || []),
    movie.providers && `on ${movie.providers.join(', ')}`,
  ].filter(Boolean);
  $('#movie-meta').innerHTML = meta.map((m) => `<span class="tag">${escapeHtml(m)}</span>`).join('');
  $('#movie-meta').hidden = meta.length === 0;
  $('#movie-overview').textContent = movie.overview || '';
  $('#movie-overview').hidden = !movie.overview;
  renderWatch(movie);
  $('#another-btn').hidden = movies.length < 2;

  // The circle shows where this movie ranks; how well it matches is in the text and the bars
  $('#score-ring').innerHTML = ringSvg(state.shown + 1, pickName(state.shown + 1));
  $('#score-label').textContent = pickName(state.shown + 1);
  const lowest = members.filter((m) => !m.noPref).reduce((a, b) => ((b.fit ?? 0) < (a.fit ?? 0) ? b : a));
  $('#fair-line').textContent = solo
    ? `A ${pct(group)} match for what you asked for.`
    : lowest.fit == null
      ? `This wasn't in ${lowest.name}'s top picks. Tap a name to open their sealed pick.`
      : `Everyone is at ${pct(lowest.fit)} or higher. Tap a name to open their sealed pick.`;

  // Solo: the one bar would repeat the circle, so only the circle shows
  $('#fit-bars').hidden = solo;
  $('#fit-divider').hidden = solo;
  renderFitBars(members, all, true);

  $('#alternates').innerHTML = others.length
    ? `<p class="eyebrow quiet">${isTop ? 'Also close' : 'More picks'} <span class="hint">· tap one to see it</span></p><div class="also">${others.map((a) => `
        <button class="alt" data-show="${a.idx}">${posterHtml(a, 'mini')}<span>${escapeHtml(a.title)}<small>#${a.idx + 1}${a.idx === 0 ? ` · ${solo ? 'Your' : "Tonight's"} pick` : ''}</small></span></button>`).join('')}</div>`
    : '';
}

/**
 * Brings one of the results to the front and redraws the screen for it.
 * @param {number} idx its place in state.results.movies (0 = top pick)
 */
function showMovie(idx) {
  state.shown = idx;
  renderResults();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * Sets up the "We're watching ..." button for this movie. Once the group has
 * tapped it, the button says so and a link shows where to stream the movie.
 * @param {object} movie the movie in front
 */
function renderWatch(movie) {
  const watched = state.watchedId === movie.id;
  $('#watch-btn').textContent = watched ? `Enjoy ${movie.title}!` : `We're watching ${movie.title}`;
  $('#watch-btn').disabled = watched;
  $('#watch-done').hidden = !watched;
  $('#watch-link').href = `https://www.themoviedb.org/movie/${encodeURIComponent(movie.id)}/watch`;
}

/**
 * Draws one bar per person showing how well the movie fits them (best fit at
 * the top). Tapping a bar opens that person's sealed pick underneath it.
 * A dash means the movie wasn't in that person's own results; people with no
 * preference are listed last.
 * @param {object[]} members name, fit and position for each person
 * @param {object[]} all the people, from people() (for avatars and what they wrote)
 * @param {boolean} [animate] grow the bars in from zero (only on first draw)
 */
function renderFitBars(members, all, animate = false) {
  const rows = members
    .map((m, i) => ({ ...m, i, color: COLORS[i], text: all[i] ? all[i].text : '' }))
    .sort((a, b) => (a.noPref - b.noPref) || (b.fit ?? 0) - (a.fit ?? 0));
  $('#fit-bars').innerHTML = rows.map((r) => `
    <button class="fit-row" data-person="${r.i}" aria-expanded="${state.revealed === r.i}">
      ${avatar(all[r.i])}
      <span class="fit-name">${escapeHtml(r.name)}</span>
      ${r.noPref ? '<span class="fit-any">No preference</span><span></span>' : `
      <span class="bar"><span class="${animate ? 'grow' : ''}" style="width:${pct(r.fit ?? 0)};background:${r.color}"></span></span>
      <span class="fit-pct" title="${r.fit == null ? 'Not in their top picks' : ''}">${r.fit == null ? '—' : pct(r.fit)}</span>`}
    </button>
    ${state.revealed === r.i ? `<p class="note" style="--c:${r.color}">${r.noPref ? 'No preference, happy with anything.' : `"${escapeHtml(r.text)}"`}</p>` : ''}`).join('');
}

/**
 * Draws a movie poster. Uses the real TMDB poster when the API sends one;
 * otherwise draws a colored placeholder with the title (and year, if known).
 * @param {{title: string, year?: number, poster_path?: string}} movie
 * @param {string} [cls] extra classes, e.g. 'front', 'back b1', 'mini'
 * @param {string} [attrs] extra attributes, e.g. 'data-show="2"'
 * @returns {string} HTML for the poster
 */
function posterHtml(movie, cls = '', attrs = '') {
  const title = escapeHtml(movie.title);
  if (movie.poster_path) {
    return `<img class="poster ${cls}" ${attrs} src="https://image.tmdb.org/t/p/w342${movie.poster_path}" alt="${title} poster">`;
  }
  const [top, bottom, ink] = POSTER_TONES[hashText(movie.title) % POSTER_TONES.length];
  // Shrink the title for long words so a word like "PADDINGTON" never breaks in half.
  const longest = Math.max(...String(movie.title).split(/\s+/).map((w) => w.length));
  const fit = Math.min(1, 7.5 / longest).toFixed(2);
  return `<div class="poster ${cls}" ${attrs} style="--p1:${top};--p2:${bottom};--pt:${ink};--fit:${fit}" role="img" aria-label="${title}">
    ${movie.year ? `<span class="yr">${movie.year}</span>` : ''}<span class="t">${title}</span></div>`;
}

/**
 * Draws the circle with the movie's rank in it, e.g. "#2". The ring is always full: a rank isn't a
 * share of anything, so a part-filled ring would suggest a meaning it doesn't have.
 * @param {number} rank the movie's place in the results, 1 for the top pick
 * @param {string} label read out by screen readers, e.g. 'Second pick'
 * @returns {string} SVG markup
 */
function ringSvg(rank, label) {
  return `<svg viewBox="0 0 74 74" role="img" aria-label="${label}">
    <circle cx="37" cy="37" r="31" class="ring-fill"/>
    <text x="37" y="43" text-anchor="middle">#${rank}</text></svg>`;
}

/**
 * Names a place in the results for the label next to the circle.
 * @param {number} rank 1 for the top pick
 * @returns {string} e.g. 'Top pick', 'Second pick', or 'Pick 7' past the fifth
 */
function pickName(rank) {
  const names = ['Top pick', 'Second pick', 'Third pick', 'Fourth pick', 'Fifth pick'];
  return names[rank - 1] || `Pick ${rank}`;
}

// ---------- 7. EVENT WIRING ----------

// One click handler for the whole page. Each button says what it does with a
// data-action="..." attribute in index.html, and this switch runs the match.
document.addEventListener('click', (e) => {
  const modeBtn = e.target.closest('[data-mode]');
  if (modeBtn) { state.mode = modeBtn.dataset.mode; renderSetup(); return; }

  // A mood in the bottom band starts "Just me" with that mood already written.
  const moodBtn = e.target.closest('[data-mood]');
  if (moodBtn) {
    state = freshState(); state.mode = 'solo'; state.texts = [moodBtn.dataset.mood]; startTurn(); return;
  }

  const ideaBtn = e.target.closest('[data-idea]');
  if (ideaBtn) { addIdea(PLACEHOLDERS[Number(ideaBtn.dataset.idea)]); return; }

  const removeBtn = e.target.closest('[data-remove]');
  if (removeBtn) { removePerson(Number(removeBtn.dataset.remove)); return; }

  const changeBtn = e.target.closest('[data-change]');
  if (changeBtn) { changePick(Number(changeBtn.dataset.change)); return; }

  const swapBtn = e.target.closest('[data-current]');
  if (swapBtn) { state.current = Number(swapBtn.dataset.current); startTurn(); return; }

  const showBtn = e.target.closest('[data-show]');
  if (showBtn) { showMovie(Number(showBtn.dataset.show)); return; }

  const fitRow = e.target.closest('.fit-row');
  if (fitRow) {
    const i = Number(fitRow.dataset.person);
    const { fits } = state.results.movies[state.shown];
    state.revealed = state.revealed === i ? -1 : i;
    renderFitBars(state.results.members.map((m, k) => ({ ...m, fit: fits[k] })), people());
    return;
  }

  const genreBtn = e.target.closest('[data-genre]');
  if (genreBtn) {
    const g = genreBtn.dataset.genre;
    const cur = filterOf(state.current).genres;
    const next = cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g];
    setFilter({ genres: next });
    genreBtn.setAttribute('aria-pressed', next.includes(g));
    return;
  }

  const action = e.target.closest('[data-action]')?.dataset.action;
  switch (action) {
    case 'go-intro': show('intro'); break;
    case 'how':
      $('#howto').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#howto').classList.remove('flash'); void $('#howto').offsetWidth; $('#howto').classList.add('flash');
      break;
    case 'start-group': state.mode = 'group'; state.texts = []; state.oldTexts = []; state.sealed = []; state.noPref = []; state.filters = []; renderSetup(); show('start'); break;
    case 'start-solo': state.mode = 'solo'; state.texts = []; state.oldTexts = []; state.sealed = []; state.noPref = []; state.filters = []; state.current = 0; startTurn(); break;
    case 'last-night': useLastNight(); break;
    case 'share': sharePick(); break;
    case 'setup': renderSetup(); show('start'); break;
    case 'size-down':
      // The person dropped off the end takes their pick with them.
      if (state.size > 2) { state.texts[state.size - 1] = ''; state.sealed[state.size - 1] = false; state.noPref[state.size - 1] = false; state.filters[state.size - 1] = undefined; }
      state.size = Math.max(2, state.size - 1); renderSetup(); break;
    case 'size-up': state.size = Math.min(6, state.size + 1); renderSetup(); break;
    case 'begin': beginPicks(); break;
    case 'ready': showInput(); break;
    case 'seal': seal(); break;
    case 'no-pref': seal(true); break;
    case 'retry': submitPicks(); break;
    case 'edit':
      // Everyone writes again, each starting from an empty box (#36)
      if (state.mode === 'group') people().forEach((p) => { if (p.text) state.oldTexts[p.i] = p.text; state.texts[p.i] = ''; });
      state.sealed = []; state.current = 0; state.revealed = -1; startTurn(); break;
    case 'find': submitPicks(); break;
    case 'show-old':
      $('#pick-text').value = state.texts[state.current] = state.oldTexts[state.current];
      $('#old-pick').hidden = true; renderCount(); $('#pick-text').focus(); break;
    case 'keep-old': $('#pick-text').value = state.oldTexts[state.current]; seal(); break;
    case 'another': showMovie((state.shown + 1) % state.results.movies.length); break;
    case 'watch': logWatch(); break;
    case 'restart':
      if ((state.texts.some(Boolean) || state.sealed.some(Boolean)) && !window.confirm("Start a new movie night? Everyone's picks will be cleared.")) break;
      state = freshState(); show('intro'); break;
  }
});

// Every keystroke in the text box saves the draft, clears the "write
// something" error and updates the character count (and moves the pin,
// when the mood map is on).
$('#pick-text').addEventListener('input', (e) => {
  const cur = people()[state.current];
  state.texts[state.current] = e.target.value;
  if (SHOW_MOOD_MAP) movePin(e.target.value, cur.color);
  $('#pick-error').hidden = true;
  renderCount();
});

// Typing a year saves it to the current person's filters and clears the error.
['#year-min', '#year-max'].forEach((sel) => $(sel).addEventListener('input', () => {
  const read = (s) => { const v = parseInt($(s).value, 10); return Number.isFinite(v) ? v : null; };
  setFilter({ yearMin: read('#year-min'), yearMax: read('#year-max') });
  $('#year-error').hidden = true;
}));

/**
 * Records which movie the group chose when they tap "We're watching ...", then
 * thanks them and shows where to stream it. In mock mode it only prints to the
 * browser console. The server appends each click to its events log; see
 * "Usage logs" in the README.
 */
function logWatch() {
  const movie = state.results.movies[state.shown];
  state.watchedId = movie.id;
  renderWatch(movie);
  if (USE_MOCK) { console.log('watch clicked', movie.title); return; }
  fetch('/events/watch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job_id: state.jobId, movie_id: movie.id }),
  }).catch(() => {});
}

// ---------- helpers ----------

/** Waits ms milliseconds (use with await). */
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
/** Average of a list of numbers. */
function avg(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
/** Turns 0.92 into "92%". */
function pct(f) { return `${Math.round(f * 100)}%`; }
/**
 * Turns a cosine similarity into a match from 0 to 1: 0 is no closer than a random movie (MATCH_FLOOR),
 * 1 is as close as strong matches get (MATCH_CEILING). Scores outside that range are kept at 0 or 1.
 * @param {number|null} score the cosine similarity from the API, or null for no score
 * @returns {number|null} the match from 0 to 1, or null
 */
function matchFraction(score) {
  if (score == null) return null;
  return Math.min(1, Math.max(0, (score - MATCH_FLOOR) / (MATCH_CEILING - MATCH_FLOOR)));
}
/** Turns 130 into "2 hr 10 min". */
function formatRuntime(min) { return `${Math.floor(min / 60)} hr ${min % 60} min`; }
/** Turns any text into a stable number (the same text always gives the same number). */
function hashText(s) { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; }
/** A person's avatar: their initial (or number) on a circle in their color. */
function avatar(p, cls = '') {
  return `<span class="av ${cls}" style="background:${p.color}" aria-hidden="true">${escapeHtml(p.initial)}</span>`;
}
/** Makes text safe to put inside HTML, so a name like "<b>" shows as text instead of breaking the page. */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Works out how much to scale the screens after the intro so they fill a big
 * window the way the intro does (the intro scales itself in CSS). Never
 * shrinks them, and phones are left alone.
 */
function fitZoom() {
  const z = innerWidth >= 900 ? Math.max(1, Math.min(innerWidth / 1440, innerHeight / 902)) : 1;
  document.documentElement.style.setProperty('--zoom', z.toFixed(3));
}
addEventListener('resize', fitZoom);
fitZoom();

if (CAN_SHARE) $('#share-btn').textContent = 'Share';
show('intro');
