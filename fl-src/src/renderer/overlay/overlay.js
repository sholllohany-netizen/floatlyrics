import { LyricView } from './lines.js';
import { applySettings } from './settings-apply.js';
import { DemoClock, InterpolatedClock } from './clock.js';
import { SampleRouter, KIND_NO_PLAYBACK, KIND_TRACK_CHANGE } from './sample-router.js';
import { shouldRequestLyrics, RETRY_INTERVAL_MS } from './reconcile-policy.js';
// The overlay draws its own status text ("纯音乐", "暂无歌词", …) and its own demo
// poster, none of which the settings panel can reach. Same origin as the panel,
// so the language hint it cached in localStorage is readable here too.
//
// KEEP THIS IMPORT VISIBLE. An earlier edit folded these names out of the import
// list while rewiring the comment above them; every one of them is used at
// module top level (the first-paint block below), so the missing binding threw
// a ReferenceError before the first render and the overlay opened as an empty
// pill with only the status dot. `node --check` passes on an unbound identifier
// and the test suite never evaluates this module — only a real page load
// catches it, which is what scripts/ui-smoke.mjs now does.
import { t as tr, applyLocale, resolveLocale, readCachedLocale, normalizeLocale, observeDom } from '../shared/i18n.js';
import { DEMO_LINES, DEMO_LOOP_SEC as DEMO_LOOP } from '../shared/demo-lines.js';
/* ------------------------------------------------------------ language */

// The overlay's own language. Resolved from the saved choice plus the OS locale,
// exactly like the settings panel, and applied on every settings push so the
// two windows can never disagree.
function applyOverlayLanguage(next) {
  const choice = (next && next.behavior && next.behavior.language) || 'auto';
  const system = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return applyLocale(resolveLocale(choice, system), document.body);
}

// First paint, before the config has been fetched over IPC. The hint is written
// by the settings panel (same origin), so a user who picked a language sees the
// overlay open in it immediately; the real value lands with the first
// settings push and overrides this if it differs.
{
  const hint = readCachedLocale();
  const initial = hint || normalizeLocale((typeof navigator !== 'undefined' && navigator.language) || 'en');
  if (initial) applyLocale(initial, document.body);
}


// Mirrors src/renderer/shared/defaults.cjs. Needed because the renderer is an
// ES module and cannot require() the CJS defaults, and so this page still works
// when opened directly in a browser for CSS iteration.
const FALLBACK = {
  appearance: {
    fontSizePx: 22,
    fontFamily: 'Segoe UI',
    fontWeight: '600',
    visibleLines: 2,
    lineSpacingPx: 2,
    colorCurrent: '#E2E7F2',
    colorNext: '#8A919C',
    colorFill: '#7C86FF',
    fillColorFromArt: true,
    strokeEnabled: true,
    strokeColor: '#000000',
    strokeWidthPx: 0.5,
    glowEnabled: false,
    glowColor: '#22D3EE',
    glowRadiusPx: 18,
    textOpacity: 0.95,
    pillEnabled: false,
    pillColor: '#0D131E',
    pillOpacity: 0.24,
    pillRadiusPx: 14,
    pillPaddingX: 14,
    alignH: 'center',
    alignV: 'bottom',
    maxWidthPct: 1,
    transitionMs: 220,
    showTranslation: false,
    translationScale: 0.72,
  },
  karaoke: {
    enabled: true,
    fillFeatherPx: 6,
    lineProgress: false,
  },
  behavior: { showMetaCard: true, showMetaOnTrackChange: true, demoMode: false },
};

// main reports why a track has no lyrics as a machine token; the meta card is
// user-facing, so the token is translated here and anything unknown is shown
// verbatim rather than silently dropped.
const INSTRUMENTAL_RE = /\b(?:instrumental|karaoke|backing[ -]?track|piano[ -]?(?:version|only))\b|纯音乐|伴奏|卡拉[ -]?OK|演奏版|无歌词版/iu;

const REASON_TEXT = {
  'no-match': '未找到匹配的歌词',
  network: '网络不可用，稍后重试',
  empty: '暂无歌词',
  'no-playback': '暂无播放音乐',
  instrumental: '纯音乐，请欣赏',
  loading: '加载歌词中',
};

const viewport = document.getElementById('viewport');
const placeholderEl = document.getElementById('placeholder');
const track = document.getElementById('track');
const metaEl = document.getElementById('meta');
const cardEl = document.getElementById('card');
const statusDotEl = document.getElementById('status-dot');
// A slow breath on the status dot while a lyric is being looked up. Not a
// promise, not a word: the alternative was a blank panel that reads as frozen.
let looking = false;
function setLooking(on) {
  if (on === looking) return;
  looking = on;
  statusDotEl.classList.toggle('looking', on);
}
const settingsButton = document.getElementById('open-settings');
const lockButton = document.getElementById('toggle-lock');
const cmdPrev = document.getElementById('cmd-prev');
const cmdToggle = document.getElementById('cmd-toggle');
const cmdNext = document.getElementById('cmd-next');
const osdEl = document.getElementById('osd');
let artThemeToken = 0;
let lastArtDataUrl = '';
let lastArtColor = null;
let artThemeActive = false;

import { MONO_ART_PALETTE, hasOpaquePixels, lyricPalette, pickArtColor } from '../shared/art-color.js';
// Tint from a palette the main process resolved. `fill` and `base` are already
// clamped to the readable band there, so this only writes custom properties.
// Compared against the inline values first: the sample loop runs ~4 times a
// second and an unchanged custom property still costs a repaint of the masked
// text layer.
function applyArtColor(artColor) {
  const root = document.documentElement.style;
  const fill = `rgb(${artColor.fill.join(', ')})`;
  const base = `rgb(${artColor.base.join(', ')})`;
  const next = Array.isArray(artColor.next) ? `rgb(${artColor.next.join(', ')})` : '';
  lastArtColor = artColor;
  artThemeActive = true;
  lastArtDataUrl = '';
  if (root.getPropertyValue('--c-fill') === fill && root.getPropertyValue('--c-cur') === base
    && (!next || root.getPropertyValue('--c-next') === next)) return;
  root.setProperty('--c-fill', fill);
  root.setProperty('--c-cur', base);
  if (next) {
    root.setProperty('--c-next', next);
    root.setProperty('--c-trans', next);
  }
  window.Overlay?.note?.('art', { fill });
}

function clearArtTheme() {
  artThemeToken += 1;
  if (!artThemeActive && !lastArtColor && !lastArtDataUrl) return;
  artThemeActive = false;
  lastArtColor = null;
  lastArtDataUrl = '';
  applySettings(settings);
}

function applyArtTheme(dataUrl) {
  // Art-derived fill is opt-in: by default the user's chosen fill colour is the
  // one shown, and a cover would otherwise override it on every sample.
  if (!dataUrl || !(settings.appearance && settings.appearance.fillColorFromArt)) return;
  if (dataUrl === lastArtDataUrl) return;
  lastArtDataUrl = dataUrl;
  const token = ++artThemeToken;
  const img = new Image();
  img.onload = () => {
    if (token !== artThemeToken) return;
    if (!(settings.appearance && settings.appearance.fillColorFromArt)) return;
    try {
      const canvas = document.createElement('canvas');
      // 64x64 matches main's decodeCoverImage so vivid accents survive resize.
      const GRID = 64;
      canvas.width = canvas.height = GRID;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, GRID, GRID);
      const { data } = ctx.getImageData(0, 0, GRID, GRID);
      const picked = pickArtColor(data);
      const palette = picked ? lyricPalette(picked) : (hasOpaquePixels(data) ? MONO_ART_PALETTE : null);
      if (!palette) return;
      applyArtColor(palette);
      lastArtDataUrl = dataUrl;
    } catch { /* malformed artwork must not affect lyric rendering */ }
  };
  img.src = dataUrl;
}

const view = new LyricView(track, viewport);

let settings = FALLBACK;
let clock = new DemoClock(DEMO_LOOP);
let mode = 'demo';
let demoForced = false;
let shownIdx = -2;
let rafId = 0;
let running = false;
let overlayApi = null;
// Between "the player says a new song started" and "its words arrived" there is
// a 1-3 second hole. Blanking the window in that hole is what the flash on every
// track change was: the lyric vanished, then reappeared somewhere else. The old
// lines are held instead, frozen (the clock already points at the new song, so
// continuing to render would scroll them to a line that means nothing), and the
// answer replaces them when it lands. STALE_RELEASE_MS is the safety net for an
// answer that never comes.
const STALE_RELEASE_MS = 6000;
let staleFrozen = false;
let staleTimer = 0;
let staleHeld = false;

function armStaleRelease() {
  clearTimeout(staleTimer);
  staleTimer = setTimeout(() => {
    if (!staleFrozen) return;
    staleFrozen = false;
    staleHeld = false;
    clearStaleLook();
    setLooking(false);
    view.setLines([]);
    shownIdx = -2;
    setPlaceholder(REASON_TEXT['no-match'] || '暂无歌词');
  }, STALE_RELEASE_MS);
}

function releaseHeld() {
  if (!staleHeld && !staleFrozen) return;
  staleFrozen = false;
  staleHeld = false;
  clearStaleLook();
  clearTimeout(staleTimer);
  staleTimer = 0;
  ensureFrame();
}

// Holding the previous song's lines killed the only feedback the panel had: the
// words froze mid-sentence and nothing said "I am looking". The freeze stays -
// it is what stopped the flash - but the held lines recede (dimmed and blurred
// behind the placeholder) so the "加载歌词中" text reads as an answer to the new
// song instead of a line of the old one.
function markStaleLook() {
  viewport.classList.add('stale');
}

function clearStaleLook() {
  viewport.classList.remove('stale');
}
let locked = true;
let sampleCount = 0;

// Everything the live pipeline has told us so far. Kept so that leaving forced
// demo mode restores the real state instead of waiting for the next track.
// `id` is the recording main resolved these words for: the payload carries it
// because only main can compute it (see Orchestrator._emit).
let lastSample = null;
let live = { id: '', lines: [], title: '', artist: '', offsetMs: 0, reason: '' };
// Signature of the lyric edition currently on screen: source, line count and
// word-timed count. Main can re-send the same recording several times (cache
// variants, an upgrade landing twice); rebuilding the track for an identical
// edition resets the karaoke sweep for nothing.
let liveSig = '';
// When the on-screen verdict and when the current track were last set. The
// newer of the two is when the current (possibly mismatched) state began.
let liveAt = 0;
let routerChangedAt = 0;

// The calibration the main process pushed last. Deliberately *not* part of
// `live`: a track change used to zero it, which dropped the user's per-song
// offset until the next push arrived.
let offsetMs = 0;
// The global part of the offset, split out so a wheel nudge (which only moves
// the global part) can report the TOTAL offset (global + per-song) on its OSD.
let offsetGlobalMs = 0;
// Wheel-calibration coalescing: bursts accumulate into one nudge every ~150ms.
const WHEEL_STEP_MS = 50;
const WHEEL_FLUSH_MS = 150;
let wheelAccum = 0;
let wheelTimer = 0;
let osdTimer = 0;

// Owns "did the song change?". Sources differ in position quality, not in
// identity, so this is what keeps a browser/SMTC alternation from being read as
// a new track - see sample-router.js for what that used to break.
const router = new SampleRouter();

// A song is playing but the words on screen are not its words. Main re-answers
// for whatever is playing now, which recovers from a message lost in flight, a
// change the debounce never let through, or a source that went quiet in the
// middle of a switch. Without it a single missed message left the wrong lyric on
// screen until the next real track change - see reconcile-policy.js.
let lastAskAt = 0;

// How long the last lyric survives a "nothing playing" stretch. The end of a
// song (an instrumental tail, an ad break, a playlist ending) reports "nothing
// playing" for a few seconds before the same recording or the next one starts;
// clearing on the first such tick threw the lyric away, and the resume then
// re-anchored the fresh lyric at the clock's near-zero position - the karaoke
// visibly jumped back to the top of the song. The lyric now rides out the gap.
const NO_PLAYBACK_CLEAR_DELAY_MS = 4000;
let noPlaybackTimer = 0;

function armNoPlaybackClear() {
  if (noPlaybackTimer) return;
  noPlaybackTimer = setTimeout(() => {
    noPlaybackTimer = 0;
    // A real sample cancels this timer; if it still fired, nothing is playing.
    if (router.hasTrack) return;
    live = { lines: [], title: '', artist: '', offsetMs, reason: 'no-playback' };
    liveSig = '';
    clearArtTheme();
    if (!demoForced) {
      if (mode === 'demo') enterLive();
      else { view.setLines([]); shownIdx = -2; setPlaceholder('暂无播放音乐'); refreshLiveMeta(); }
    }
  }, NO_PLAYBACK_CLEAR_DELAY_MS);
}

function cancelNoPlaybackClear() {
  if (noPlaybackTimer) {
    clearTimeout(noPlaybackTimer);
    noPlaybackTimer = 0;
  }
}

function requestLyricsIfDiverged() {
  if (!overlayApi || demoForced || mode !== 'live') return;
  const needed = shouldRequestLyrics({
    playing: !!lastSample && lastSample.status === 'Playing',
    routerId: router.id,
    liveId: live.id || '',
    hasLines: live.lines.length > 0,
    reason: live.reason,
    stableForMs: performance.now() - Math.max(liveAt, routerChangedAt),
  });
  if (!needed) return;
  const now = performance.now();
  if (now - lastAskAt < RETRY_INTERVAL_MS) return;
  lastAskAt = now;
  try {
    Promise.resolve(overlayApi.requestLyrics()).catch(() => {});
  } catch { /* the preload surface is optional in a plain browser */ }
}

function setPlaceholder(text) {
  // Single writer for every status line, so translating here covers them all.
  placeholderEl.textContent = text ? tr(text) : '';
}

// `setMeta` is the only writer of the meta text. When the meta card is off it
// normally shows nothing, but a brief "peek" after a track change lets the user
// see what started without keeping the line occupied during playback.
let metaPeekUntil = 0;
let metaPeekTimer = 0;
let lastMetaText = '';

function setMeta(text) {
  lastMetaText = text || '';
  const cardOn = !settings.behavior || settings.behavior.showMetaCard !== false;
  const peeking = performance.now() < metaPeekUntil;
  // Hidden whenever the card is off AND no peek is active - the single rule
  // that decides visibility, so the line never lingers past its allowance.
  // Translated on write, not on storage: lastMetaText stays the source string
  // so a later language switch re-translates the line that is already showing.
  document.body.classList.toggle('meta-peeking', !cardOn && peeking && !!lastMetaText);
  metaEl.textContent = (cardOn || peeking) ? tr(lastMetaText) : '';
}

// Shows the meta line for ~2.6s after a real track change / new lyrics when the
// card is normally hidden. No-op when the card is always on or the user turned
// the peek off.
function peekMeta() {
  const b = settings.behavior || {};
  const cardOn = b.showMetaCard !== false;
  const peekEnabled = b.showMetaOnTrackChange !== false;
  if (cardOn || !peekEnabled) return;
  metaPeekUntil = performance.now() + 2600;
  if (metaPeekTimer) clearTimeout(metaPeekTimer);
  metaPeekTimer = setTimeout(() => {
    metaPeekTimer = 0;
    metaPeekUntil = 0;
    setMeta(lastMetaText); // re-evaluate: hides if the card is still off
  }, 2600);
  setMeta(lastMetaText); // show now
}

function isInstrumentalText(text) {
  return INSTRUMENTAL_RE.test(String(text || ''));
}

function sampleText(s) {
  if (!s.title) return '';
  const artist = s.artist ? ` — ${s.artist}` : '';
  const pos = Number(s.positionSec) || 0;
  const end = Number(s.endTimeSec) || 0;
  const mark = s.status === 'Playing' ? '▶' : '⏸';
  return `${s.title}${artist} ${mark} ${pos.toFixed(1)}/${end.toFixed(1)}s`;
}

function refreshLiveMeta() {
  if (live.title) setMeta(live.artist ? `${live.title} — ${live.artist}` : live.title);
  else if (live.reason) setMeta(REASON_TEXT[live.reason] || live.reason);
  else if (lastSample) setMeta(sampleText(lastSample));
  else setMeta('');
}

function applyAll(next) {
  settings = next;
  // Language first: everything below may (re)write status text, and setMeta /
  // setPlaceholder translate on write, so the locale has to be current before
  // they run or the line would keep the previous language until the next update.
  applyOverlayLanguage(next);
  const keepArt = !!(next.appearance && next.appearance.fillColorFromArt);
  const prevArtColor = keepArt ? lastArtColor : null;
  const prevArtData = keepArt ? lastArtDataUrl : '';
  const applied = applySettings(next);
  artThemeActive = false;
  lastArtDataUrl = '';
  lastArtColor = null;
  if (prevArtColor && prevArtColor.fill) {
    applyArtColor(prevArtColor);
  } else if (prevArtData) {
    applyArtTheme(prevArtData);
  }
  view.setSettings(
    next.appearance, applied.karaokeEnabled, applied.fillFeatherPx, applied.lineProgress);
  shownIdx = view.idx;
  const forced = !!(next.behavior && next.behavior.demoMode);
  if (forced !== demoForced) setDemoForced(forced);
  else if (mode === 'demo') setMeta('FloatLyrics · 演示模式');
  else refreshLiveMeta();
  ensureFrame();
}

function enterDemo() {
  mode = 'demo';
  releaseHeld();
  setLooking(false);
  setPlaceholder('');
  clock = new DemoClock(DEMO_LOOP);
  view.setLines(DEMO_LINES);
  shownIdx = -2;
  setMeta('FloatLyrics · 演示模式');
  ensureFrame();
}

function enterLive() {
  mode = 'live';
  clock = new InterpolatedClock();
  clock.setOffset(offsetMs);
  view.setLines(live.lines);
  shownIdx = -2;
  refreshLiveMeta();
  ensureFrame();
}

function setDemoForced(forced) {
  demoForced = forced;
  if (forced) enterDemo();
  else if (mode === 'demo') {
    enterLive();
    if (lastSample) feedSample(lastSample);
  }
}

// `exact` means the position came from the page's own video clock, which is the
// real HTMLMediaElement.currentTime and therefore authoritative; Windows' SMTC
// timeline is coarse and must be smoothed towards instead.
//
// The sample's own stamp travels with it. Both capture paths forward a position
// that was measured at some earlier instant - Windows by up to tens of seconds,
// and a re-forwarded browser sample by up to one extension tick - and the clock
// reprojects it against that stamp instead of reading it as "now".
function feedClock(s) {
  const sample = {
    positionSec: s.positionSec,
    status: s.status,
    wallMs: performance.now(),
    capturedAtMs: s.capturedAtMs,
    playbackRate: s.playbackRate,
    endTimeSec: s.endTimeSec,
  };
  const exact = s.source === 'browser-extension' || s.exact === true;
  if (exact && typeof clock.syncExact === 'function') clock.syncExact(sample);
  else clock.onSample(sample);
}

// Re-feeds the last real sample without re-running track detection: used when
// the overlay comes back out of forced demo mode and the clock was rebuilt.
function feedSample(s) {
  feedClock(s);
}

// Seeded from settings at boot as well as from OVERLAY_LOCK: main sends the lock
// state while creating the window, before this renderer exists to receive it.
function applyLockClass(nextLocked) {
  locked = !!nextLocked;
  // The icon is two stacked SVGs selected by CSS on this attribute; writing
  // textContent here (as the emoji build did) would replace the SVG with a
  // character and leave the button icon-less after the first lock toggle.
  lockButton.dataset.locked = String(locked);
  // Through tr(): the tooltip is the only text this control has, and it used to
  // be hard-coded Chinese, so an English UI showed 已锁定 the moment the lock
  // was toggled. Both keys already exist in shared/i18n.js.
  lockButton.title = locked ? tr('已锁定（点击穿透）') : tr('锁定歌词');
  lockButton.setAttribute('aria-label', lockButton.title);
  document.body.classList.toggle('locked', locked);
  document.body.classList.toggle('unlocked', !locked);
}

function shouldAnimate() {
  if (!running || staleFrozen) return false;
  if (mode === 'demo') return true;
  if (!view.lines.length) return false;
  return !!(clock.playing || view._takeover || (lastSample && lastSample.status === 'Playing'));
}

function ensureFrame() {
  if (!running || rafId || staleFrozen) return;
  rafId = requestAnimationFrame(frame);
}

function frame() {
  rafId = 0;
  if (!running || staleFrozen) return;
  const pos = clock.pos();
  const idx = view.indexAt(pos);
  if (idx !== shownIdx) {
    shownIdx = idx;
    if (idx >= 0) view.show(idx);
  }
  // The one DOM write per frame.
  view.setFill(idx >= 0 ? pos : 0);
  if (shouldAnimate()) rafId = requestAnimationFrame(frame);
}

function start() {
  if (running) return;
  running = true;
  ensureFrame();
}

function stop() {
  if (!running) return;
  running = false;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function wireApi(api) {
  overlayApi = api;
  api.onSample((s) => {
    if (!s) return;
    sampleCount += 1;

    const d = router.route(s);
    lastSample = s;
    // A real sample means playback is back: the pending no-playback clear must
    // not fire under it.
    if (d.kind !== KIND_NO_PLAYBACK) cancelNoPlaybackClear();
    // Artwork first when the OS/extension supplied it; otherwise the colour the
    // main process looked up from the catalogue's own sleeve palette - 汽水's
    // media-session thumbnail is a 0-byte stream, so `artData` is empty on that
    // path and this is the only cover signal there is.
    const followArt = !!(settings.appearance && settings.appearance.fillColorFromArt);
    if (!followArt) {
      clearArtTheme();
    } else if (s.artColor && s.artColor.fill) {
      applyArtColor(s.artColor);
    } else if (s.artData) {
      applyArtTheme(s.artData);
    } else if (s.artColor === null) {
      // Main explicitly finished lookup with no colour for this recording:
      // revert to the user's static colour instead of keeping the prior song's.
      clearArtTheme();
    }
    // Playing state now drives CSS classes instead of inline colours: the dot's
    // halo is a 20% wash of the fill colour, which cannot be expressed as an
    // inline box-shadow without duplicating the blur/spread maths here, and the
    // transport button swaps its play/pause icon off the same fact.
    const playing = d.status === 'Playing';
    statusDotEl.classList.toggle('playing', playing);
    // "No words yet" is two cases that used to read as one: nothing is known
    // about this song, and the lookup is still in flight. Both are waiting, so
    // both get the breathing dot - a track change reports `loading` here, and
    // without this the dot went quiet exactly when the panel needed to say
    // something.
    const waiting = !live.reason || live.reason === 'loading';
    setLooking(mode === 'live' && playing && live.lines.length === 0 && waiting);
    cmdToggle.dataset.state = playing ? 'playing' : 'paused';

    if (d.kind === KIND_NO_PLAYBACK) {
      // Grace, not an instant clear: the same song very often resumes within a
      // few seconds (end-of-track tail), and keeping the lyric + signature is
      // what lets that resume be a no-op instead of a rewind to line one.
      armNoPlaybackClear();
      return;
    }

    // A real track change is the only thing that may drop what is on screen and
    // rebuild the time base. Everything else - a switch between the browser
    // extension and Windows SMTC, a jittering duration, a coarse position - must
    // leave the current lyric and clock untouched, or the overlay fights itself.
    if (d.kind === KIND_TRACK_CHANGE) {
      const instrumental = isInstrumentalText(`${d.title} ${d.artist}`);
      // Whether there is anything on screen worth holding. Read before `live` is
      // replaced below, because that is the only place it still knows.
      const prevHadLines = live.lines.length > 0;
      // Nothing is known about the new recording's words yet, so the identity is
      // cleared rather than left pointing at the previous song's lyric.
      live = { id: '', lines: [], title: d.title, artist: d.artist, offsetMs, reason: instrumental ? 'instrumental' : 'loading' };
      liveSig = '';
      liveAt = performance.now();
      routerChangedAt = liveAt;
      // Hold the previous lines through the lookup hole instead of blanking the
      // window (see staleFrozen). A track known to be instrumental, or one that
      // follows an empty screen, has nothing to hold.
      window.Overlay?.note?.('switch', { held: mode !== 'demo' && !instrumental && prevHadLines && !demoForced, prev: prevHadLines });
      if (mode !== 'demo' && !instrumental && prevHadLines && !demoForced) {
        staleFrozen = true;
        staleHeld = true;
        markStaleLook();
        // The lines are still on screen, but they belong to the previous song.
        // Saying nothing made the panel look hung for the whole lookup; the
        // placeholder and the breathing dot are the answer to "is it doing
        // anything?".
        setPlaceholder(REASON_TEXT.loading);
        setLooking(true);
        armStaleRelease();
      } else {
        if (!demoForced) {
          setPlaceholder(instrumental ? '纯音乐' : REASON_TEXT.loading);
          setLooking(!instrumental && playing);
        }
      }
      if (!demoForced) {
        if (mode === 'demo') enterLive();
        else {
          // A new video can carry the previous playhead for a moment; a fresh
          // clock means InterpolatedClock cannot read that as a stale backward
          // seek from the old anchor.
          clock = new InterpolatedClock();
          clock.setOffset(offsetMs);
          if (!staleHeld) {
            view.setLines([]);
            shownIdx = -2;
          }
          refreshLiveMeta();
          // A real track change: peek the meta line even when the card is off,
          // so the user sees what just started.
          peekMeta();
        }
      }
    }

    if (demoForced) return;
    if (mode === 'demo') enterLive();
    // A stale position is still authoritative about *what* is playing, so the
    // identity was updated above; only the playhead is left free-running until
    // a believable sample arrives.
    if (!d.holdPosition) feedClock(d);
    ensureFrame();
    refreshLiveMeta();
    requestLyricsIfDiverged();
  });

  api.onLyrics((p) => {
    if (!p || !Array.isArray(p.lines) || !p.lines.length) return;
    // The words have arrived: stop freezing and let the new timeline paint.
    releaseHeld();
    // A source's canned "此歌曲为没有填词的纯音乐，请您欣赏" is a claim about the
    // recording, not a line of it. Drawn as a lyric it read like a song whose
    // only line is that sentence; the panel says 纯音乐 and the meta card says
    // 纯音乐，请欣赏 - the same words the player itself puts on screen.
    if (p.placeholder) {
      cancelNoPlaybackClear();
      live = {
        id: p.id || '',
        lines: [],
        title: p.title || '',
        artist: p.artist || '',
        offsetMs,
        reason: 'instrumental',
      };
      liveSig = '';
      liveAt = performance.now();
      setLooking(false);
      if (demoForced) return;
      setPlaceholder('纯音乐');
      if (mode === 'demo') enterLive();
      else {
        view.setLines([]);
        shownIdx = -2;
        refreshLiveMeta();
      }
      return;
    }
    // Words arrived, so playback is back: a pending no-playback clear must not
    // wipe them a second later.
    cancelNoPlaybackClear();
    const editionSig = `${p.source || ''}|${p.lines.length}|${p.lines.filter((l) => l.parts && l.parts.length).length}`;
    const sameEdition = (p.id || '') === live.id && editionSig === liveSig && live.lines.length > 0;
    // The same recording, published again with word timings this time. That is
    // an upgrade, not a new song: the current line must keep running in the mode
    // it started in and word sync takes over from the next one.
    const hadWords = live.lines.some((l) => l.parts && l.parts.length);
    const hasWords = p.lines.some((l) => l.parts && l.parts.length);
    const upgrade = !sameEdition && (p.id || '') === live.id && live.lines.length > 0
      && !hadWords && hasWords;
    live = {
      id: p.id || '',
      lines: p.lines,
      title: p.title || '',
      artist: p.artist || '',
      offsetMs,
      reason: '',
    };
    liveSig = editionSig;
    liveAt = performance.now();
    if (demoForced) return;
    setLooking(false);
    setPlaceholder('');
    // The same recording, same edition: only the live bookkeeping needed
    // refreshing. Rebuilding here would restart the karaoke sweep from the top
    // of the line - visible as the fill jamming at one character.
    if (sameEdition && mode === 'live') {
      refreshLiveMeta();
      return;
    }
    if (mode === 'demo') {
      enterLive();
      refreshLiveMeta();
      return;
    }
    view.setLines(live.lines, { preserve: upgrade && mode === 'live' });
    // Re-anchor inside the same task, before the browser can paint. A single
    // recording can now be published twice - the line-level lyric first, then
    // the same lines again with real word timings - and setLines() starts a
    // fresh list at index 0. Without this the word-level upgrade would be
    // visible as the overlay rewinding to the top of the song for a frame.
    clock.setOffset(offsetMs);
    const resumed = view.indexAt(clock.pos());
    // Before the first line the view keeps the line-one preview on purpose:
    // the user wants the lyric visible through the intro, not a blank panel.
    // Only re-show when the index actually moved. Showing the same line again
    // reloads the karaoke table, which after a word-chart takeover would reset
    // the sweep to the left edge and undo the point of preserving it.
    if (resumed >= 0 && resumed !== view.idx) view.show(resumed, { immediate: true });
    shownIdx = resumed;
    ensureFrame();
    refreshLiveMeta();
    // New lyrics for a recording just arrived: peek the meta line for a moment.
    peekMeta();
  });

  api.onNoLyrics((p) => {
    // An answer, even a negative one: the held lines are no longer the truth.
    releaseHeld();
    setLooking(false);
    const reason = (p && p.reason) || 'no-match';
    if (reason === 'no-playback') {
      // Same grace as the sample path: playback stopped, the lyric stays for a
      // few seconds in case the same recording resumes, and the armed timer
      // owns the eventual clear (with the right "nothing playing" placeholder -
      // this used to show 「暂无歌词」 and blank the screen instantly).
      armNoPlaybackClear();
      return;
    }
    cancelNoPlaybackClear();
    const title = p?.title || '';
    const artist = p?.artist || '';
    const shownReason = reason === 'no-match' && isInstrumentalText(`${title} ${artist}`) ? 'instrumental' : reason;
    live = { id: (p && p.id) || '', lines: [], title, artist, offsetMs, reason: shownReason };
    liveSig = '';
    liveAt = performance.now();
    // Single source of truth for the empty state: the placeholder text mirrors
    // the meta card's REASON_TEXT, so "no lyrics" and "no network" read the same
    // in both places. The instrumental case keeps its own shorter label.
    if (demoForced) return;
    setPlaceholder(shownReason === 'instrumental' ? '纯音乐' : REASON_TEXT[shownReason] || '暂无歌词');
    if (mode === 'demo') enterLive();
    else {
      view.setLines([]);
      shownIdx = -2;
      refreshLiveMeta();
    }
  });

  api.onSettings((s) => {
    if (s && s.appearance) applyAll(s);
  });

  api.onDemo((forced) => {
    setDemoForced(!!forced);
  });

  api.onOffset((p) => {
    offsetMs = Number(p && p.totalMs) || 0;
    offsetGlobalMs = Number(p && p.globalMs) || 0;
    live.offsetMs = offsetMs;
    clock.setOffset(offsetMs);
    ensureFrame();
  });

  // Main pushes one-shot user-facing messages (e.g. a hotkey another program
  // already owns). Surface them on the OSD instead of letting them vanish.
  if (api.onNotice) {
    api.onNotice((payload) => {
      const text = payload && payload.text;
      if (text) showOsd(text, Number(payload && payload.ms) || 5000);
    });
  }

  api.onLock((locked) => {
    applyLockClass(!!locked);
  });

  // Hidden means no frames: backgroundThrottling is off, so rAF would otherwise
  // keep burning a compositor tick on a window nobody can see.
  api.onVisible((visible) => {
    if (visible) start();
    else stop();
  });

  api.onGeometry(() => {
    // Only the viewport width/bounds changed: re-fit and re-measure spans
    // in place without resetting karaoke sweep state via applyAll().
    view.remeasure();
    ensureFrame();
  });
}

async function boot() {
  const api = window.Overlay;
  if (api) {
    try {
      const s = await api.getSettings();
      if (s && s.appearance) settings = s;
    } catch {
      settings = FALLBACK;
    }
    wireApi(api);
  }
  demoForced = !!(settings.behavior && settings.behavior.demoMode);
  offsetMs = Number(settings.offsets && settings.offsets.globalMs) || 0;
  offsetGlobalMs = offsetMs;
  live.offsetMs = offsetMs;
  observeDom();
  applyAll(settings);
  applyLockClass(!!(settings.behavior && settings.behavior.locked));
  // Demo is opt-in. Normal sessions start quietly instead of showing fake lyrics.
  if (demoForced) enterDemo();
  else {
    enterLive();
    setPlaceholder('暂无播放音乐');
    setMeta('等待播放音乐');
  }
  start();
  // Claim keyboard focus so the overlay's own shortcuts fire. focusable:true is
  // set on the BrowserWindow, but the window is shown with showInactive() and
  // acceptFirstMouse:true, so it never grabs focus on its own - and a click on
  // the locked (click-through) overlay is forwarded, not received. Without this
  // call the keydown listener below is inert, so the attempt is made here.
  window.focus();

  // The first measure can happen before the lyric font is actually available, in
  // which case every span width is wrong and the fill runs ahead or behind the
  // text. Re-measure once the fonts settle; the guard in setFill keeps the fill
  // on screen while that happens.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => view.remeasure()).catch(() => {});
  }
}

let dragState = null;
let dragRaf = 0;
let pendingMove = null;

if (cardEl) {
  cardEl.addEventListener('pointerdown', async (event) => {
    if (locked || event.button !== 0 || !overlayApi) return;
    if (event.target && event.target.closest('.no-drag, button')) return;
    let bounds = null;
    try { bounds = await overlayApi.getBounds(); } catch { bounds = null; }
    if (!bounds) return;
    dragState = {
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      origX: bounds.x,
      origY: bounds.y,
      moved: false,
    };
    document.body.classList.add('dragging');
    try { cardEl.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  });

  cardEl.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId || !overlayApi) return;
    const dx = event.screenX - dragState.startScreenX;
    const dy = event.screenY - dragState.startScreenY;
    if (!dragState.moved && Math.hypot(dx, dy) < 2) return;
    dragState.moved = true;
    pendingMove = { x: dragState.origX + dx, y: dragState.origY + dy };
    if (dragRaf) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (!pendingMove || !overlayApi) return;
      const { x, y } = pendingMove;
      pendingMove = null;
      overlayApi.setBounds(x, y).catch(() => {});
    });
  });

  const finishDrag = (event) => {
    if (!dragState || (event && event.pointerId !== dragState.pointerId)) return;
    const st = dragState;
    dragState = null;
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    pendingMove = null;
    document.body.classList.remove('dragging');
    try { if (event) cardEl.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (st.moved && overlayApi && event) {
      const nx = st.origX + (event.screenX - st.startScreenX);
      const ny = st.origY + (event.screenY - st.startScreenY);
      overlayApi.savePosition(nx, ny).catch(() => {});
    }
  };

  cardEl.addEventListener('pointerup', finishDrag);
  cardEl.addEventListener('pointercancel', finishDrag);
}

lockButton.addEventListener('click', async (event) => {
  event.stopPropagation();
  if (!overlayApi) return;
  if (overlayApi.overlayCommand) await overlayApi.overlayCommand('toggleLock');
  else await overlayApi.setSettings({ behavior: { locked: !locked } });
});

settingsButton.addEventListener('click', (event) => {
  event.stopPropagation();
  if (overlayApi) overlayApi.openSettings();
});

// Transient on-screen confirmation. The chip fades itself out; a new call resets
// the timer so stacked messages each get their full duration.
function showOsd(text, ms = 2000) {
  if (!osdEl) return;
  osdEl.textContent = text ? tr(text) : '';
  osdEl.classList.add('show');
  // The chip lands on top of the metadata row; the row steps aside for as long
  // as the chip is up instead of showing through it.
  document.body.classList.add('osd-on');
  if (osdTimer) clearTimeout(osdTimer);
  osdTimer = setTimeout(() => {
    osdTimer = 0;
    osdEl.classList.remove('show');
    document.body.classList.remove('osd-on');
  }, ms);
}

function wireCommand(btn, command, echo) {
  if (!btn) return;
  btn.addEventListener('click', async (event) => {
    event.stopPropagation();
    if (!overlayApi) return;
    try {
      await overlayApi.mediaCommand(command);
      showOsd(echo); // echo the action on screen
    } catch { /* transport may be unavailable in a plain browser */ }
  });
}

wireCommand(cmdPrev, 'previous', '上一首');
wireCommand(cmdToggle, 'toggle', '播放 / 暂停');
wireCommand(cmdNext, 'next', '下一首');

// Wheel over the overlay nudges the global lyric offset: up = lyrics earlier
// (-50ms), down = later (+50ms). Bursts are coalesced so a trackpad flurry
// becomes one calibration rather than dozens landing in the same frame.
function flushWheel() {
  wheelTimer = 0;
  const delta = wheelAccum;
  wheelAccum = 0;
  if (!delta || !overlayApi) return;
  Promise.resolve(overlayApi.nudgeOffset(delta))
    .then((globalMs) => {
      // The nudge only moved the global part, so preserve the per-song part
      // (total - global, as last reported) to show the real total offset.
      const song = offsetMs - offsetGlobalMs;
      const total = (Number(globalMs) || 0) + song;
      const sign = total > 0 ? '+' : '';
      showOsd(tr('歌词偏移 {offset}', { offset: `${sign}${total}ms` }));
    })
    .catch(() => {});
}

document.addEventListener('wheel', (event) => {
  event.preventDefault();
  wheelAccum += event.deltaY < 0 ? -WHEEL_STEP_MS : WHEEL_STEP_MS;
  if (wheelTimer) return;
  wheelTimer = setTimeout(flushWheel, WHEEL_FLUSH_MS);
}, { passive: false });

// A frameless window cannot draw its own menu, so main pops the native one. In
// locked (click-through) mode the window receives no mouse events by design, so
// this is strictly an unlocked-mode affordance.
document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (overlayApi && overlayApi.contextMenu) overlayApi.contextMenu();
});

// Keyboard shortcuts for the floating overlay. Bound to the document so they act
// whenever this window holds keyboard focus (see window.focus() in boot() and
// tabindex="-1" on <body>). Every action routes through window.Overlay
// .overlayCommand - the main process then runs the EXACT same action as the
// global hotkey and pushes the new state back, keeping the overlay, settings
// page and tablet in lockstep. The renderer never mutates the DOM or the
// offset itself; it only echoes a Chinese confirmation on the existing OSD.
function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  return false;
}

// Normalised lookup key: single chars collapse to lower case so Shift+h == h;
// Space reports via event.code (event.key is a literal ' '); arrows/escape pass
// through as-is.
function shortcutKeyOf(event) {
  if (event.code === 'Space') return 'Space';
  if (event.key.length === 1) return event.key.toLowerCase();
  return event.key;
}

// key -> overlayCommand. Single source of truth the test asserts against; every
// value must be in the main-process whitelist. recenter / openSettings are left
// unbound as plain single keys: they are too easy to misfire, and the global
// hotkeys already cover them.
const KEY_COMMANDS = {
  Space: 'mediaToggle',
  ArrowRight: 'mediaNext',
  ArrowLeft: 'mediaPrevious',
  ArrowUp: 'offsetPlus',
  ArrowDown: 'offsetMinus',
  Escape: 'toggleVisible',
  h: 'toggleVisible',
  l: 'toggleLock',
  d: 'toggleDemo',
};

// Chinese on-screen echo for each command, shown on the existing OSD chip.
const KEY_ECHO = {
  mediaToggle: '已暂停 / 播放',
  mediaNext: '下一首',
  mediaPrevious: '上一首',
  offsetPlus: '歌词提前',
  offsetMinus: '歌词延后',
  toggleVisible: '已隐藏',
  toggleLock: '已锁定',
  toggleDemo: '已进入演示',
};

document.addEventListener('keydown', (event) => {
  // Modifier combos are off-limits: the global hotkeys are Ctrl+Alt+*, so we
  // must not intercept or swallow them. Let them fall through untouched.
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  // Guard future in-overlay editors (search box, etc.) from firing shortcuts
  // while the user is typing.
  if (isEditableTarget(event.target)) return;
  const command = KEY_COMMANDS[shortcutKeyOf(event)];
  if (!command) return;
  event.preventDefault(); // only swallow keys we actually handle
  if (!overlayApi) return;
  const nextEcho = command === 'toggleLock'
    ? (locked ? '已解锁' : '已锁定')
    : command === 'toggleDemo'
      ? (demoForced ? '已退出演示' : '已进入演示')
      : (KEY_ECHO[command] || command);
  Promise.resolve(overlayApi.overlayCommand(command))
    .then(() => showOsd(nextEcho))
    .catch(() => {});
});

void boot();

// Read by the main-process dev probe. The overlay has no window chrome and no
// devtools surface, so this is the only way to inspect the running clock, the
// resolved line index and the karaoke lookup tables.
window.__floatlyrics = {
  view,
  get clock() {
    return clock;
  },
  get router() {
    return router;
  },
  get mode() {
    return mode;
  },
  get demoForced() {
    return demoForced;
  },
  get settings() {
    return settings;
  },
  get live() {
    return live;
  },
  get offsetMs() {
    return offsetMs;
  },
  get lastSample() {
    return lastSample;
  },
  get sampleCount() {
    return sampleCount;
  },
};









