// A track change has a 1-3 second hole between "the player says a new song
// started" and "its words arrived". 2.3.6 filled that hole by holding the
// previous lines frozen, which stopped the flash - and silently removed the only
// feedback the panel had, so a normal lookup looked like a hung window.
//
// These assertions pin the three parts of the fix: the held lines are visibly
// demoted, the placeholder says the lookup is running, and the status dot keeps
// breathing while a reason of `loading` is pending.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const overlaySrc = fs.readFileSync(path.join(root, 'src/renderer/overlay/overlay.js'), 'utf8');
const overlayCss = fs.readFileSync(path.join(root, 'src/renderer/overlay/overlay.css'), 'utf8');

// The branch that holds the previous song's lines through the lookup.
const holdBranch = () => {
  const m = overlaySrc.match(
    /if \(mode !== 'demo' && !instrumental && prevHadLines && !demoForced\) \{([\s\S]*?)\n {6}\} else \{/,
  );
  assert.ok(m, 'the hold branch is gone from the track-change handler');
  return m[1];
};

test('a held track change still says the lookup is running', () => {
  const body = holdBranch();
  assert.match(body, /setPlaceholder\(REASON_TEXT\.loading\)/,
    'holding the old lines must not blank the placeholder - that is the "nothing is happening" look');
  assert.match(body, /markStaleLook\(\)/,
    'the held lines must be demoted so the placeholder reads as an answer about the new song');
  assert.match(body, /setLooking\(true\)/,
    'the status dot must start breathing on the same tick, not one sample later');
});

test('the held lines are demoted, not just frozen', () => {
  assert.match(overlayCss, /#viewport\.stale #track \{[^}]*opacity:\.\d+/,
    'held lines need a dimmed state; freezing at full strength reads as the current lyric');
  assert.match(overlayCss, /#viewport\.stale #track \{[^}]*filter:blur/,
    'held lines need the blur that puts them behind the placeholder');
  assert.match(overlayCss, /#track \{[^}]*transition:opacity/,
    'the demotion has to fade, or the switch is its own flash');
});

test('every exit from the hold clears the demoted look', () => {
  for (const fn of ['armStaleRelease', 'releaseHeld']) {
    const m = overlaySrc.match(new RegExp(`function ${fn}\\(\\) \\{([\\s\\S]*?)\\n\\}`));
    assert.ok(m, `${fn} is gone`);
    assert.match(m[1], /clearStaleLook\(\)/,
      `${fn} leaves the lines dimmed; a late answer would then paint the new lyric at 13% opacity`);
  }
});

test('a pending lookup keeps the dot alive for the whole hold', () => {
  const m = overlaySrc.match(/const waiting = ([^;]+);/);
  assert.ok(m, 'the waiting condition is gone from the sample handler');
  assert.match(m[1], /reason === 'loading'/,
    "without `loading` in the condition the dot goes dark exactly when the panel has nothing to show");
});
