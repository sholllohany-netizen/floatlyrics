// Re-export of the shared implementation.
//
// The normalisation lives in src/renderer/shared so the overlay can import it
// too (the app:// handler only serves src/renderer). Keeping one implementation
// matters: the main process matches lyric candidates with these functions while
// the overlay decides "is this the same recording?" with them, and the two must
// agree or the overlay will clear lyrics the main process considers current.
export {
  stripDiacritics,
  normBase,
  normTitle,
  normArtist,
  artistSimilarity,
  diceSimilarity,
  isCjkScript,
  editionsOf,
  sameEdition,
  foldQuery,
} from '../../renderer/shared/textnorm.js';

// Strips the decoration a catalogue does not index by: "(Sped Up)", "（DJ版）",
// "[Remix]", "【伴奏】". The reported title keeps its brackets on purpose (an
// edition the provider really indexes by must still be searched verbatim), this
// is only for the fallback round.
const SEARCH_TITLE_PARENS = /\s*[（(【\[]([^（()）【\]\]]*)[）)】\]]/g;
export function bareTitle(title) {
  const raw = String(title == null ? '' : title).trim();
  const bare = raw.replace(SEARCH_TITLE_PARENS, ' ').replace(/\s+/g, ' ').trim();
  return bare || raw;
}
