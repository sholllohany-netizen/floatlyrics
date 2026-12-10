// Interface language, applied before the first paint.
//
// Was an inline <script type="module">; see boot-presets.js for why it is a
// file now. Deferred, runs after boot-presets.js and before the classic
// settings.js below, which is the ordering the panel depends on.
    import * as i18n from '../shared/i18n.js';
    const system = navigator.language || 'en';
    const hint = i18n.readCachedLocale();
    const locale = hint || i18n.normalizeLocale(system) || 'en';
    i18n.applyLocale(locale, document.body);
    i18n.observeDom();
    // <title> lives in <head>, which the body walk never reaches. Electron draws
    // the OS window title from the document title, so it has to be set here too.
    document.title = i18n.t('FloatLyrics 设置');
    window.FLOATLYRICS_I18N = i18n;
