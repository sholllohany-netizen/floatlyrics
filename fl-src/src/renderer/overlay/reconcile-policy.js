// When the overlay should ask main for a verdict again.
//
// The overlay used to be purely push-driven: it rendered whatever the last
// `lyrics:load` / `lyrics:none` message said and nothing else. That is fine
// until one of those messages does not arrive - lost in flight, swallowed by
// the debounce, or overtaken by a source that went quiet mid-switch - and then
// the wrong words stay on screen until the *next* real track change. That is
// the reported "the song name changed but the lyrics didn't, I had to switch
// tracks by hand to get it back".
//
// The repair is possible because both sides stamp the same identity on the same
// recording (canonicalTrackId): `routerId` is what the overlay's sample router
// says is playing, `liveId` is the recording main resolved the current on-screen
// words for. A mismatch is a fact about the app's own state, not a guess about
// the music, so it can safely trigger a request.
//
// Kept pure and separate from the DOM so the rules can be tested directly.

// A change has just been applied and main is already resolving it: asking
// immediately would race the answer that is on its way.
export const SETTLE_MS = 1600;

// The rate limit for asks. Long enough that a broken pipeline costs a request
// every 2.5s, short enough that a repair lands before the user notices.
export const RETRY_INTERVAL_MS = 2500;

// Verdicts that mean "still working on it". A settled answer - no match, pure
// instrumental - is not re-asked: main would only repeat it.
export const PENDING_REASONS = new Set(['', 'loading']);

// `stableForMs` is how long the current mismatch has existed. The newer of the
// two facts (the on-screen verdict and the track change) starts the clock, so a
// fresh change gets its settling time and a long-standing divergence does not
// have to wait again.
export function shouldRequestLyrics({ playing, routerId, liveId, hasLines, reason, stableForMs }) {
  if (!playing || !routerId) return false;
  // The words belong to the recording being played.
  if (liveId === routerId) return false;
  if (!(Number(stableForMs) >= SETTLE_MS)) return false;
  // Blank because main has not answered yet - the case a lost message leaves
  // behind. Blank with a settled reason means "there are no words for this", and
  // that is an answer, not a gap.
  if (!hasLines) return PENDING_REASONS.has(reason);
  // A different recording's words are on screen. Always worth correcting.
  return true;
}
