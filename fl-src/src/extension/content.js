let lastKey = '';
let lastSentAt = 0;

// A node with no layout box is not on screen. YouTube Music is a single-page
// player: while a track change is being rendered, the previous title can still
// be in the document, and `querySelector` would happily return it.
function isRendered(node) {
  const rects = node.getClientRects();
  return rects.length > 0 && [...rects].some((r) => r.width > 0 || r.height > 0);
}

// The newest match that is actually on screen wins. Reading only the first
// match is how the previous track's title can be what the app is told about the
// current one - which reaches the overlay as "the name changed but the words
// did not", because the old title kept the old lyric alive.
function text(selectors) {
  for (const selector of selectors) {
    const nodes = [...document.querySelectorAll(selector)];
    const shown = nodes.filter(isRendered);
    const pool = shown.length ? shown : nodes;
    const value = pool
      .map((node) => node.textContent?.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .pop();
    if (value) return value;
  }
  return '';
}

// Windows' SMTC reports whatever the page's Media Session holds, so reading the
// same object is what keeps the two capture paths from disagreeing about *which*
// song is playing. They still disagree about the position, which is what the
// position-quality rules downstream are for - identity, though, has to be one
// answer, or the app follows the track the user has already left.
function sessionMetadata() {
  try {
    const metadata = navigator.mediaSession && navigator.mediaSession.metadata;
    const title = metadata && metadata.title ? String(metadata.title).trim() : '';
    if (!title) return null;
    return {
      title,
      artist: String(metadata.artist || '').trim(),
      album: String(metadata.album || '').trim(),
    };
  } catch {
    return null;
  }
}

const GENERIC_PATH_SEGMENTS = new Set(['tracks', 'home', 'listen-now', 'browse', 'library', 'playlist', 'playlists', 'album', 'artist', 'search', 'player']);

function mediaId() {
  try {
    const url = new URL(location.href);
    const v = url.searchParams.get('v') || url.searchParams.get('id');
    if (v) return v;
    const segs = url.pathname.split('/').filter(Boolean);
    const last = segs[segs.length - 1] || '';
    if (!last || GENERIC_PATH_SEGMENTS.has(last.toLowerCase())) return '';
    return last;
  } catch { return ''; }
}

// A music page carries more than one media element. Spotify plays the song
// through a hidden <video> AND decorates it with "canvas" artwork loops -
// separate <video> elements of 6-8s that follow their own clock. Reading a
// canvas reported an 8s "duration" for a 4-minute song (which poisoned every
// duration-aware match in the app) and a playhead that ignores the seek bar
// (the reported "moving the progress bar desyncs the lyrics"). The song is
// the longest thing on the page: when any element declares a full-length
// duration, only those elements may answer, playing or not. Below 30s a
// media element is artwork, a preview or an ad interstitial - no music
// recording is that short; pages without any such element (short clips,
// streams whose duration is Infinity) fall back to the whole pool.
const MAIN_MEDIA_MIN_SEC = 30;

function collectMediaElements(root, out, depth = 0) {
  if (!root || depth > 4) return;
  for (const el of root.querySelectorAll('video, audio')) out.push(el);
  // Walk open Shadow DOM roots (e.g. Apple Music Web) without unbounded traversal.
  for (const host of root.querySelectorAll('*')) {
    if (host.shadowRoot) collectMediaElements(host.shadowRoot, out, depth + 1);
  }
}

function activeVideo() {
  const all = [];
  collectMediaElements(document, all);
  const media = all.filter(
    (el) => Number.isFinite(el.duration) || el.readyState > 0,
  );
  if (!media.length) return null;
  const fullLength = media.filter((el) => Number.isFinite(el.duration) && el.duration >= MAIN_MEDIA_MIN_SEC);
  const pool = fullLength.length ? fullLength : media;
  // Longest first, so among equal shapes (a paused song element and a
  // looping preview, say) the main content wins deterministically.
  const byDuration = (a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0);
  // The playing element is the source of truth; only use a paused element
  // when no active element exists.
  const playing = pool.filter((el) => !el.paused && !el.ended).sort(byDuration);
  if (playing.length) return playing[0];
  // Nothing is playing: an element that has already ended belongs to the
  // track that just finished, and reading its position, duration and paused
  // state would describe the previous song while the new title is already
  // showing.
  const unfinished = pool.filter((el) => !el.ended);
  const rest = unfinished.length ? unfinished : pool;
  return rest.sort(byDuration)[0];
}

function readSample() {
  const video = activeVideo();
  if (!video) return null;
  const session = sessionMetadata();
  // `titleSource` is reported so a diagnostic log can say which reading was in
  // use when a lyric failed to follow the music.
  let title = '';
  let artist = '';
  let album = '';
  let titleSource = 'mediaSession';
  if (session) {
    ({ title, artist, album } = session);
  } else if (/youtube\.com$/i.test(location.hostname)) {
    titleSource = 'dom';
    title = text(['ytmusic-player-bar .title', 'ytmusic-player-bar yt-formatted-string.title'])
      || document.title.replace(/\s*-\s*YouTube Music\s*$/i, '').trim();
    const byline = text(['ytmusic-player-bar .byline', 'ytmusic-player-bar .byline-wrapper']);
    const parts = byline.split(/\s*[•·|]\s*/).filter(Boolean);
    artist = parts[0] || '';
    album = parts[1] || '';
  } else {
    // On non-YouTube sites without MediaSession metadata, document.title is
    // usually a generic site name or playlist page title rather than a track.
    return null;
  }
  if (!title) return null;
  return {
    title,
    artist,
    album,
    mediaId: mediaId(),
    // The running content script's own version. Chrome snapshots an unpacked
    // extension's code at load time, so a stale copy can keep reporting a
    // canvas loop's 8s duration long after the files on disk were updated -
    // the app compares this against the installed manifest and says "reload"
    // instead of both sides guessing.
    extVersion,
    positionSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
    endTimeSec: Number.isFinite(video.duration) ? video.duration : 0,
    status: video.paused ? 'Paused' : 'Playing',
    titleSource,
    // When this reading was taken. The overlay reprojects the position against
    // it, which is what keeps a sample that is re-forwarded by the other
    // capture source from dragging the lyric backwards.
    sentAtMs: Date.now(),
    // Without this a 1.25x video advanced the playhead 25% faster than the
    // position we were reconstructing from.
    playbackRate: Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1,
  };
}

// Reloading or updating the extension orphans every copy of this script that is
// still running in an already-open tab: `chrome.runtime` is gone, so the loop
// below can never reach the app again. Left alone it throws
// "Extension context invalidated" once every tick, forever, into the page
// console - which buries the errors that do matter. Notice it once and stand
// down; a tab reload is what actually brings the bridge back.
const listeners = [];
let stopped = false;
let timer = null;
// Read once: the manifest cannot change under a running copy of the script.
const extVersion = (() => {
  try { return String(chrome.runtime.getManifest().version || ''); } catch { return ''; }
})();

function alive() {
  try { return Boolean(chrome.runtime && chrome.runtime.id); } catch { return false; }
}

function listen(target, type, capture, once = false) {
  target.addEventListener(type, send, once ? { capture, once: true } : capture);
  listeners.push([target, type, capture]);
}

function stop() {
  if (stopped) return;
  stopped = true;
  if (timer !== null) { clearInterval(timer); timer = null; }
  for (const [target, type, capture] of listeners) target.removeEventListener(type, send, capture);
  listeners.length = 0;
}

function send() {
  if (stopped) return;
  if (!alive()) return stop();
  const sample = readSample();
  if (!sample) return;
  const key = `${sample.mediaId}|${sample.title}|${sample.artist}|${sample.status}`;
  const now = Date.now();
  // Only send periodic heartbeats while Playing; a Paused tab emits once on
  // transition so it does not keep refreshing browserAgeMs and hijacking desktop players.
  const shouldHeartbeat = sample.status === 'Playing' && (now - lastSentAt >= 450);
  if (key !== lastKey || shouldHeartbeat) {
    lastKey = key;
    lastSentAt = now;
    try {
      const pending = chrome.runtime.sendMessage({ type: 'state', payload: sample });
      // MV3 returns a promise; a dead context rejects it instead of throwing.
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => { if (!alive()) stop(); });
      }
    } catch {
      stop();
    }
  }
}

timer = setInterval(send, 250);
listen(document, 'yt-navigate-finish', true);
listen(window, 'load', false, true);
listen(document, 'visibilitychange', true);
for (const event of ['play', 'pause', 'seeking', 'seeked', 'loadedmetadata', 'emptied']) {
  listen(document, event, true);
}
