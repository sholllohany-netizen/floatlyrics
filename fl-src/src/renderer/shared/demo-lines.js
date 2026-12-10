// Shared demo lyrics for both the overlay (live playback with demo clock) and the settings preview iframe.
// Mirrors src/renderer/shared/defaults.cjs so the two pages stay in sync even though one is ES module and the other may load via a preload.
//
// All but one line carry per-character parts so the karaoke fill renders the way
// it does on a word-level song. Line index LINE_LEVEL_INDEX is left WITHOUT parts
// on purpose: it stands in for the "line-level source" case (what most real songs
// actually give us), so the demo also exercises the line-progress bar. This is
// sample data, not a fallback: the overlay only fills a line whose source
// actually provided a word timeline.
function withParts(line, nextT) {
  const startMs = line.t * 1000;
  const spanMs = ((nextT ?? line.t + 3) - line.t) * 1000 * 0.82;
  const chars = Array.from(line.text);
  const durMs = Math.max(120, Math.floor(spanMs / chars.length));
  const parts = chars.map((ch, i) => ({
    startTimeMs: Math.round(startMs + (spanMs * i) / chars.length),
    durationMs: durMs,
    words: ch,
  }));
  return { ...line, parts };
}

// The one line that simulates a line-level source (no per-word timings), so the
// line-progress bar is demonstrable alongside the karaoke sweep.
const LINE_LEVEL_INDEX = 8;

export const DEMO_LINES = [
  { t: 1.0, text: '故事的小黄花' },
  { t: 3.6, text: '从出生那年就飘着' },
  { t: 6.6, text: '童年的荡秋千' },
  { t: 9.4, text: '随记忆一直晃到现在' },
  { t: 13.0, text: "Biggie, Biggie, Biggie, can't you see?" },
  { t: 16.0, text: 'Sometimes your words just hypnotize me' },
  { t: 19.2, text: '♪' },
  { t: 20.4, text: 'A deliberately long Latin line, used to exercise the per-row fit scaling path' },
  { t: 24.6, text: '光年之外 我看见你' },
  { t: 27.4, text: '夜空中最亮的星 请指引我靠近你' },
].map((line, i, all) => (i === LINE_LEVEL_INDEX ? { ...line } : withParts(line, all[i + 1]?.t)));
export const DEMO_LOOP_SEC = 32;
