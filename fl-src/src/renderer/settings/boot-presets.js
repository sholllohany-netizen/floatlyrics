// Shipped presets, exposed to the classic settings.js (which is not a module)
// as window globals.
//
// This was an inline <script type="module"> in settings.html. It is a file so
// the panel can serve under a strict script-src 'self' CSP - an inline module
// is blocked outright by it. Module scripts with src are deferred and run in
// document order exactly like the inline ones did, so the ordering guarantee
// the comment in settings.html describes still holds.
    import { PRESETS, PRESET_IDS, PRESET_BY_ID } from '../shared/presets.js';
    window.FLOATLYRICS_PRESETS = PRESETS;
    window.FLOATLYRICS_PRESET_IDS = PRESET_IDS;
    window.FLOATLYRICS_PRESET_BY_ID = PRESET_BY_ID;
