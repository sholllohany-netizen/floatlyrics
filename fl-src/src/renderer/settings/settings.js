'use strict';

const settingsApi = window.Settings;

// The interface-language layer, exposed by the module script in settings.html.
// Every user-facing string this file builds at runtime goes through `t()`.
// It is resolved defensively: if the module failed to load, `t` is the identity
// function and the panel shows its Chinese source strings rather than breaking.
const I18N = window.FLOATLYRICS_I18N || null;
const t = (text, params) => (I18N ? I18N.t(text, params) : text);

// FIELDS maps declarative names to [group, key] so we can batch update.
const FIELDS = {
  fontSizePx: ['appearance', 'fontSizePx'],
  fontFamily: ['appearance', 'fontFamily'],
  fontWeight: ['appearance', 'fontWeight'],
  visibleLines: ['appearance', 'visibleLines'],
  lineSpacingPx: ['appearance', 'lineSpacingPx'],
  colorCurrent: ['appearance', 'colorCurrent'],
  colorNext: ['appearance', 'colorNext'],
  colorFill: ['appearance', 'colorFill'],
  strokeEnabled: ['appearance', 'strokeEnabled'],
  strokeColor: ['appearance', 'strokeColor'],
  strokeWidthPx: ['appearance', 'strokeWidthPx'],
  glowEnabled: ['appearance', 'glowEnabled'],
  glowColor: ['appearance', 'glowColor'],
  glowRadiusPx: ['appearance', 'glowRadiusPx'],
  textOpacity: ['appearance', 'textOpacity'],
  pillEnabled: ['appearance', 'pillEnabled'],
  pillColor: ['appearance', 'pillColor'],
  pillOpacity: ['appearance', 'pillOpacity'],
  pillRadiusPx: ['appearance', 'pillRadiusPx'],
  pillPaddingX: ['appearance', 'pillPaddingX'],
  maxWidthPct: ['appearance', 'maxWidthPct'],
  alignH: ['appearance', 'alignH'],
  alignV: ['appearance', 'alignV'],
  transitionMs: ['appearance', 'transitionMs'],
  enabled: ['karaoke', 'enabled'],
  fillFeatherPx: ['karaoke', 'fillFeatherPx'],
  lrclib: ['sources', 'lrclib'],
  netease: ['sources', 'netease'],
  qq: ['sources', 'qq'],
  kugou: ['sources', 'kugou'],
  qishui: ['sources', 'qishui'],
  locked: ['behavior', 'locked'],
  startHidden: ['behavior', 'startHidden'],
  autoHideFullscreen: ['behavior', 'autoHideFullscreen'],
  rememberPerApp: ['behavior', 'rememberPerApp'],
  hideOnPause: ['behavior', 'hideOnPause'],
  showMetaCard: ['behavior', 'showMetaCard'],
  showMetaOnTrackChange: ['behavior', 'showMetaOnTrackChange'],
  showNotices: ['behavior', 'showNotices'],
  autoStart: ['behavior', 'autoStart'],
  demoMode: ['behavior', 'demoMode'],
  // Interface language. Changing it re-renders the panel in place (see the
  // change handler below) -- it is not a look that only takes effect next open.
  language: ['behavior', 'language'],
  anonymousStats: ['behavior', 'anonymousStats'],
  fillColorFromArt: ['appearance', 'fillColorFromArt'],
  showTranslation: ['appearance', 'showTranslation'],
  translationScale: ['appearance', 'translationScale'],
  lineProgress: ['karaoke', 'lineProgress'],
  // Top-level hotkey group. The names map to the six hotkey.* accelerators;
  // an empty field is omitted from the patch (see flattenToPatch) because the
  // validator rejects short strings and would snap it back to the default.
  hotkeyToggleLock: ['hotkeys', 'toggleLock'],
  hotkeyToggleVisible: ['hotkeys', 'toggleVisible'],
  hotkeyToggleDemo: ['hotkeys', 'toggleDemo'],
  hotkeyOpenSettings: ['hotkeys', 'openSettings'],
  hotkeyOffsetPlus: ['hotkeys', 'offsetPlus'],
  hotkeyOffsetMinus: ['hotkeys', 'offsetMinus'],
};

let lastSettings = null;
// Shipped defaults, fetched once at load. Single-row reset uses this instead of
// guessing from the DOM: a <select> reports its first option as defaultValue
// and a number input has no value attribute at all.
let shippedDefaults = null;
let pendingRejections = [];
// Preset tracking. pendingPresetId is folded into the next save when the user
// hand-edits an appearance control (so the active card flips to 自定义);
// suppressPresetApply blocks that flip while a preset is being applied.
let pendingPresetId = null;
let suppressPresetApply = false;
let currentSearchId = null;
let lastNowDurationSec = 0;

// The five lyric sources, as a fixed key set (the markup declares one row per
// key). The *display* order of those rows is sourcePriority, which starts as a
// copy of this array and is then replaced by whatever the user saved; the ↑/↓
// buttons mutate it, and the whole array is sent with every save (the
// main-process validator only accepts full permutations, and deepMerge replaces
// arrays wholesale).
const SOURCE_KEYS = ['lrclib', 'netease', 'qq', 'kugou', 'qishui'];
let sourcePriority = [...SOURCE_KEYS];

// Reorders the .source-list rows to match sourcePriority and arms the ↑/↓
// buttons. The checkboxes move with their rows, so toggle state is untouched.
function renderSourceOrder() {
  const list = document.querySelector('.source-list');
  if (!list) return;
  const byKey = {};
  list.querySelectorAll('.source-row').forEach((row) => {
    const cb = row.querySelector('input[type="checkbox"]');
    if (cb) byKey[cb.name] = row;
  });
  // Iterate sourcePriority (the live order), not SOURCE_KEYS (the fixed key
  // set): appendChild moves each row to the end in turn, so iterating the key
  // set would always leave the list in the default order and silently ignore
  // the order the user saved.
  sourcePriority.forEach((key) => byKey[key] && list.appendChild(byKey[key]));
  list.querySelectorAll('.order-btn').forEach((btn) => {
    const idx = sourcePriority.indexOf(btn.dataset.key);
    btn.disabled = btn.dataset.move === 'up' ? idx <= 0 : idx === -1 || idx >= sourcePriority.length - 1;
  });
}

document.querySelectorAll('.order-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const from = sourcePriority.indexOf(btn.dataset.key);
    const to = btn.dataset.move === 'up' ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= sourcePriority.length) return;
    [sourcePriority[from], sourcePriority[to]] = [sourcePriority[to], sourcePriority[from]];
    renderSourceOrder();
    handleFormChange();
  });
});

// Drag-and-drop source priority reordering.
{
  const list = document.getElementById('source-list');
  let dragKey = null;
  if (list) {
    list.querySelectorAll('.source-row').forEach((row) => {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        dragKey = row.dataset.key || null;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', dragKey || '');
        }
      });
      row.addEventListener('dragover', (e) => {
        if (!dragKey || dragKey === row.dataset.key) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        row.classList.add('dragover');
      });
      row.addEventListener('dragleave', () => row.classList.remove('dragover'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('dragover');
        const targetKey = row.dataset.key;
        if (!dragKey || !targetKey || dragKey === targetKey) return;
        const from = sourcePriority.indexOf(dragKey);
        const to = sourcePriority.indexOf(targetKey);
        if (from < 0 || to < 0) return;
        sourcePriority.splice(from, 1);
        sourcePriority.splice(to, 0, dragKey);
        renderSourceOrder();
        handleFormChange();
      });
      row.addEventListener('dragend', () => {
        dragKey = null;
        list.querySelectorAll('.source-row').forEach((r) => r.classList.remove('dragover', 'dragging'));
      });
    });
  }
}

function flattenToPatch(settings) {
  const patch = {};
  for (const [name, [group, key]] of Object.entries(FIELDS)) {
    const el = document.querySelector(`[name="${CSS.escape(name)}"]`);
    if (!el) continue;
    let value = normalizeValue(group, key, el);
    // <select> and colour inputs always hand back strings, so "1" would look
    // different from the stored 1 on every save and the panel would post seven
    // "changes" for a click on one switch. Coerce against the type we already
    // hold, which is the type the validator expects.
    const ref = settings?.[group]?.[key];
    if (typeof ref === 'number') {
      const n = Number(value);
      if (Number.isFinite(n)) value = n;
    } else if (typeof ref === 'boolean') {
      value = !!value;
    }
    // Allow '' so clearing a shortcut (Backspace / Delete) unregisters it;
    // untouched empty fields stay populated with their saved accelerator.
    if (group === 'hotkeys') value = String(value || '').trim();
    const base = patch[group] ??= {};
    base[key] = value;
  }
  // preferredApps comes from a textarea (newline-separated), converted back to an array
  const appsTxt = document.querySelector('textarea[name="preferredApps"]').value.trim();
  if (appsTxt) {
    const arr = appsTxt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    patch.behavior.preferredApps = arr.length ? arr : null;
    if (!patch.behavior.preferredApps) delete patch.behavior.preferredApps;
  } else {
    patch.behavior.preferredApps = [];
  }
  // Source priority is DOM order, not a form control: always send the full
  // permutation (a partial array would be silently dropped by the validator).
  if (sourcePriority.length === SOURCE_KEYS.length && new Set(sourcePriority).size === SOURCE_KEYS.length) {
    patch.sources = patch.sources || {};
    patch.sources.priority = [...sourcePriority];
  }
  return patch;
}

function normalizeValue(group, key, el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.tagName === 'SELECT') return el.value;
  if (el.type === 'number') {
    const n = Number(el.value);
    return Number.isFinite(n) ? n : el.defaultValue;
  }
  return el.value;
}

// --- appearance presets ------------------------------------------------------
// The preset cards are generated from window.FLOATLYRICS_PRESETS (the shared
// module, exposed as a global by the inline module script in settings.html) so
// the markup never hardcodes four cards and can never drift from PRESETS.
function presetPreviewHtml(values) {
  const fill = escapeHtml(values.colorFill || '#FFFFFF');
  const base = escapeHtml(values.colorCurrent || '#9CA3AF');
  const fw = escapeHtml(String(values.fontWeight || '600'));
  const stroke = values.strokeEnabled
    ? `-1px -1px 0 ${values.strokeColor || '#000'}, 1px -1px 0 ${values.strokeColor || '#000'}, -1px 1px 0 ${values.strokeColor || '#000'}, 1px 1px 0 ${values.strokeColor || '#000'}`
    : '';
  const glow = values.glowEnabled
    ? `0 0 8px ${values.glowColor || fill}`
    : '';
  const shadow = [stroke, glow].filter(Boolean).join(', ') || 'none';
  const pillStyle = values.pillEnabled
    ? `background:color-mix(in srgb, ${escapeHtml(values.pillColor || '#0E1118')} ${Math.round((values.pillOpacity ?? 0.35) * 100)}%, transparent);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:3px 8px;`
    : '';
  return `<span class="preset-preview" aria-hidden="true"><span class="preset-sample" style="font-weight:${fw};text-shadow:${shadow};${pillStyle}"><span style="color:${fill}">夜空中</span><span style="color:${base}">最亮</span></span></span>`;
}

function renderPresetCards() {
  const grid = document.getElementById('preset-grid');
  if (!grid) return;
  const presets = window.FLOATLYRICS_PRESETS || [];
  grid.innerHTML = '';
  for (const preset of presets) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'preset-card';
    card.dataset.presetId = preset.id;
    card.setAttribute('aria-pressed', 'false');
    const swatches = [preset.values.colorFill, preset.values.colorCurrent, preset.values.pillEnabled ? preset.values.pillColor : preset.values.strokeEnabled ? preset.values.strokeColor : null]
      .filter((v, i, arr) => typeof v === 'string' && v.startsWith('#') && arr.indexOf(v) === i)
      .map((v) => `<span class="swatch" style="background:${escapeHtml(v)}"></span>`)
      .join('');
    card.innerHTML = `${presetPreviewHtml(preset.values)}<span class="preset-foot"><strong class="preset-name">${escapeHtml(preset.name)}</strong><span class="swatches">${swatches}</span></span>`;
    card.addEventListener('click', () => applyPreset(preset));
    grid.appendChild(card);
  }
  // The 自定义 card lives in the markup but this function owns the grid.
  // Rebuild it after the presets so it is never wiped, and bind it - it used
  // to be a role=button with no handler at all.
  const custom = document.createElement('button');
  custom.type = 'button';
  custom.className = 'preset-card preset-custom';
  custom.id = 'custom';
  custom.dataset.presetId = 'custom';
  custom.setAttribute('aria-pressed', 'false');
  custom.innerHTML = '<span class="preset-preview custom-preview" aria-hidden="true"><span class="preset-sample custom-sample">Aa</span></span><span class="preset-foot"><span class="preset-name">自定义</span></span>';
  custom.addEventListener('click', async () => {
    if ((lastSettings?.appearance || {}).presetId === 'custom') { showToast('已经是自定义'); return; }
    const res = await settingsApi.set({ appearance: { presetId: 'custom' } });
    lastSettings = res.settings || lastSettings;
    highlightPreset('custom');
  });
  grid.appendChild(custom);
}

// Toggle the .active class on whichever card matches the saved presetId,
// including the static 自定义 card (data-preset-id="custom").
function highlightPreset(id) {
  document.querySelectorAll('[data-preset-id]').forEach((el) => {
    const active = el.dataset.presetId === id;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', String(active));
  });
}

async function applyPreset(preset) {
  // Block the manual-edit flip so applying a preset does not immediately mark
  // itself 自定义 (populate() below sets values without firing input anyway).
  suppressPresetApply = true;
  try {
    const patch = { appearance: { ...preset.values, presetId: preset.id } };
    const res = await settingsApi.set(patch);
    if (!res || res.error) { showToast(`套用预设失败：${res?.error || '未知错误'}`); return; }
    lastSettings = res.settings || lastSettings;
    populate(lastSettings);
    syncPreview(lastSettings);
    highlightPreset(preset.id);
    renderStats();
    showToast(`已套用「${preset.name}」`);
  } catch (e) {
    showToast(`套用预设失败：${e?.message || '未知错误'}`);
  } finally {
    suppressPresetApply = false;
  }
}

// Mark the look as hand-edited whenever an appearance form control changes.
function markAppearanceManualIfNeeded(name) {
  if (suppressPresetApply) return;
  const map = FIELDS[name];
  if (map && map[0] === 'appearance') pendingPresetId = 'custom';
}

// --- manual lyric search (换源) ---------------------------------------------
function friendlySearchSource(s) {
  if (!s) return '';
  return SOURCE_LABEL[s] || WORD_SOURCE_LABEL[s] || friendlyWordSource(s) || s;
}

function fmtDuration(sec) {
  if (sec == null || Number.isNaN(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function renderSearchResults(rows) {
  const results = document.getElementById('lyric-search-results');
  if (!results) return;
  if (!rows.length) {
    results.innerHTML = '<p class="hint">五源都没搜到这首歌，可以试试下面的本地歌词导入。</p>';
    return;
  }
  const list = document.createElement('div');
  list.className = 'search-list';
  for (const row of rows) {
    const card = document.createElement('div');
    card.className = 'search-result';
    const badges = [];
    if (row.wordOnly) badges.push('<span class="tag">纯逐字</span>');
    if (row.current) badges.push('<span class="tag using">当前在用</span>');
    if (row.adopted) badges.push('<span class="tag">已采纳</span>');
    const previewHtml = row.preview ? `<div class="sr-preview" data-i18n-ignore>${escapeHtml(row.preview)}</div>` : '';
    card.innerHTML = `
      <div class="sr-head"><strong>${escapeHtml(friendlySearchSource(row.source))}</strong> ${badges.join(' ')}</div>
      <div class="sr-meta">${escapeHtml(row.trackName || '')}${row.artistName ? ' · ' + escapeHtml(row.artistName) : ''}</div>
      <div class="sr-meta dim">时长 ${fmtDuration(row.duration)} · ${row.lineCount ?? 0} 行 · 逐字 ${row.wordCount ?? 0} 字</div>
      ${previewHtml}
      <button type="button" class="use-lyric-btn" data-index="${row.index}">使用这一条</button>
    `;
    list.appendChild(card);
  }
  results.innerHTML = '';
  results.appendChild(list);
  list.querySelectorAll('.use-lyric-btn').forEach((b) => {
    b.addEventListener('click', () => adoptLyric(b.dataset.index));
  });
}

// The two legs of a lyric search run at once in the main process, so the panel
// cannot animate them in step with reality - but it can show that both are in
// flight and then report what each one came back with, which is the part the
// results list cannot express ("no word timings anywhere" vs "no lyrics").
function setSearchLeg(leg, state) {
  const el = document.querySelector(`#search-progress i[data-leg="${CSS.escape(leg)}"]`);
  if (el) el.dataset.state = state;
}
function setSearchProgress(visible) {
  const el = document.getElementById('search-progress');
  if (el) el.hidden = !visible;
}

async function runLyricSearch() {
  const titleEl = document.getElementById('search-title');
  const artistEl = document.getElementById('search-artist');
  const btn = document.getElementById('lyric-search-btn');
  const results = document.getElementById('lyric-search-results');
  if (!titleEl || !btn || !results) return;
  const title = titleEl.value.trim();
  const artist = artistEl.value.trim();
  if (!title) { showToast('请先填写歌名'); return; }
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = '搜索中…';
  results.innerHTML = '<p class="hint">搜索中…</p>';
  setSearchProgress(true);
  setSearchLeg('line', 'run');
  setSearchLeg('word', 'run');
  let res;
  try {
    res = await settingsApi.lyricSearch({ title, artist, durationSec: lastNowDurationSec || 0 });
  } catch (e) {
    setSearchLeg('line', 'fail');
    setSearchLeg('word', 'fail');
    results.innerHTML = `<p class="hint">搜索失败：${escapeHtml(e?.message || '未知错误')}，稍后重试。</p>`;
    return;
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = '搜索';
  }
  if (res?.error) {
    setSearchLeg('line', 'fail');
    setSearchLeg('word', 'fail');
    results.innerHTML = `<p class="hint">搜索出错：${escapeHtml(res.error)}。可以试试下面的本地歌词导入。</p>`;
    return;
  }
  const rows = res.rows || [];
  setSearchLeg('line', rows.length ? 'done' : 'fail');
  setSearchLeg('word', rows.some((r) => (r.wordCount || 0) > 0) ? 'done' : 'fail');
  currentSearchId = res.searchId;
  renderSearchResults(rows);
}

async function adoptLyric(index) {
  if (!currentSearchId) { showToast('请先搜索再换源'); return; }
  try {
    const res = await settingsApi.lyricAdopt(currentSearchId, Number(index));
    if (res?.error) { showToast(`换源失败：${res.error}`); return; }
    if (!res?.ok) { showToast('换源未成功，可换一条再试'); return; }
    showToast(`已切换为 ${friendlySearchSource(res.source)} 的歌词`);
    renderSourcesStatus(); // refresh the source board / 正在使用 badge
    if (Array.isArray(res.rows)) renderSearchResults(res.rows);
    else await runLyricSearch(); // fallback when main did not return updated rows
  } catch (e) {
    showToast(`换源失败：${e?.message || '未知错误'}`);
  }
}

// --- local LRC import --------------------------------------------------------
async function refreshLocalLyricsStatus() {
  const statusEl = document.getElementById('local-lrc-status');
  if (!statusEl) return;
  let st;
  try { st = await settingsApi.localLyrics.status(); } catch { statusEl.textContent = '无法读取本地歌词状态'; return; }
  if (!st || !st.hasLocal) {
    statusEl.textContent = '当前歌曲没有本地歌词（可贴入 .lrc 后点「应用到当前歌曲」）';
    return;
  }
  const when = st.savedAt ? `（${timeStr(st.savedAt)} 保存）` : '';
  const title = st.title ? `《${st.title}》` : '当前歌曲';
  statusEl.innerHTML = `已为 ${escapeHtml(title)} 使用本地歌词：${st.lines ?? 0} 行${st.active ? ' · 正在生效' : ''}${when}`;
}

async function applyLocalLyrics() {
  const ta = document.getElementById('local-lrc-input');
  if (!ta) return;
  const lrc = ta.value.trim();
  if (!lrc) { showToast('请先粘贴或拖入 .lrc 文本'); return; }
  try {
    const res = await settingsApi.localLyrics.set({ lrc });
    if (res?.error) { showToast(`保存失败：${res.error}`); return; }
    showToast('已应用到当前歌曲（优先于五源）');
    refreshLocalLyricsStatus();
  } catch (e) {
    showToast(`保存失败：${e?.message || '未知错误'}`);
  }
}

async function clearLocalLyrics() {
  try {
    const res = await settingsApi.localLyrics.clear();
    if (res?.error) { showToast(`清除失败：${res.error}`); return; }
    showToast('已清除当前歌曲的本地歌词');
    refreshLocalLyricsStatus();
  } catch (e) {
    showToast(`清除失败：${e?.message || '未知错误'}`);
  }
}

async function prefillSearchFromNowPlaying() {
  let np;
  try { np = await settingsApi.nowPlaying(); } catch { return; }
  const sample = np?.sample;
  const titleEl = document.getElementById('search-title');
  const artistEl = document.getElementById('search-artist');
  if (!titleEl || !artistEl) return;
  if (sample?.title) titleEl.value = sample.title;
  if (sample?.artist) artistEl.value = sample.artist;
  // Duration for the search query is the recording length (sample.endTimeSec),
  // NOT the per-song lyric offset (np.songMs). Sending the offset would subtract
  // 2 * |candidateDuration - duration| from every row and bury the right one.
  lastNowDurationSec = sample?.endTimeSec || 0;
}

function wireLyricTools() {
  document.getElementById('lyric-search-btn')?.addEventListener('click', runLyricSearch);
  document.getElementById('local-lrc-apply')?.addEventListener('click', applyLocalLyrics);
  document.getElementById('local-lrc-clear')?.addEventListener('click', clearLocalLyrics);

  const drop = document.getElementById('local-lrc-drop');
  const ta = document.getElementById('local-lrc-input');
  if (drop && ta) {
    const readLrcFile = (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { ta.value = String(reader.result); showToast(`已读入 ${file.name}`); };
      reader.onerror = () => showToast('读取文件失败');
      reader.readAsText(file);
    };
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.lrc,.txt';
    picker.hidden = true;
    document.body.appendChild(picker);
    picker.addEventListener('change', () => {
      readLrcFile(picker.files?.[0]);
      picker.value = '';
    });
    drop.setAttribute('role', 'button');
    drop.setAttribute('tabindex', '0');
    drop.addEventListener('click', () => picker.click());
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); }
    });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      readLrcFile(e.dataTransfer?.files?.[0]);
    });
  }
}

// Push the current settings into the preview iframe so it renders the real
// appearance/karaoke instead of its hardcoded fallback. Same-origin app:// frame,
// so targetOrigin '*' is safe. The frame only listens on the appearance/karaoke
// tabs (see CSS), but posting here is cheap and idempotent.
function syncPreview(s) {
  const frame = document.getElementById('preview-frame');
  if (!frame || !frame.contentWindow || !s) return;
  frame.contentWindow.postMessage({ type: 'floatlyrics:settings', settings: s }, '*');
}

// Re-render the whole panel in the saved language.
//
// The panel already applied a best guess from the localStorage hint before the
// first paint (see the module script in settings.html). This is the moment the
// authoritative value arrives, so it can differ from the guess and must win.
// `applyLocale` handles either direction, so this also covers a config that
// turns out to be Chinese after an English first paint.
function syncLocale(s) {
  if (!I18N || !s) return;
  const choice = (s.behavior && s.behavior.language) || 'auto';
  const system = navigator.language || 'en';
  const locale = I18N.resolveLocale(choice, system);
  I18N.applyLocale(locale, document.body);
  I18N.writeCachedLocale(locale);
}

async function loadSettings() {
  try {
    if (settingsApi.defaults) {
      try { shippedDefaults = await settingsApi.defaults(); } catch { shippedDefaults = null; }
    }
    const res = await settingsApi.get();
    lastSettings = res?.settings || res;
    populate(lastSettings);
    syncLocale(lastSettings);
    syncPreview(lastSettings);
    renderStats(); renderAppInfo(); renderNowPlaying();
    renderPresetCards();
    highlightPreset(lastSettings.appearance?.presetId);
  } catch {
    // On error, leave empty fields — user will see rejected toast once they type
  }
}

function syncColorHex(el) {
  if (!el || el.type !== 'color') return;
  const hex = el.closest('.ctl-color')?.querySelector('.hex');
  if (hex) hex.textContent = String(el.value || '').toUpperCase();
}

function syncTranslationPreview(s) {
  const box = document.getElementById('translation-preview');
  if (!box) return;
  const showEl = document.querySelector('input[name="showTranslation"]');
  const scaleEl = document.querySelector('input[name="translationScale"]');
  const on = s?.appearance ? !!s.appearance.showTranslation : !!showEl?.checked;
  const scale = Number(s?.appearance?.translationScale ?? scaleEl?.value ?? 0.72) || 0.72;
  const font = s?.appearance?.fontFamily || document.querySelector('input[name="fontFamily"]')?.value || 'Segoe UI';
  box.classList.toggle('off', !on);
  const main = box.querySelector('.tl-main');
  const sub = box.querySelector('.tl-sub');
  if (main) main.style.fontFamily = `'${font}', var(--font)`;
  if (sub) {
    sub.style.fontFamily = `'${font}', var(--font)`;
    sub.style.fontSize = `${Math.round(15 * scale * 10) / 10}px`;
  }
}

function syncRangeOutputs() {
  document.querySelectorAll('input[type="range"][name]').forEach((input) => {
    const output = document.querySelector(`output[data-for="${CSS.escape(input.name)}"]`);
    if (!output) return;
    const val = Number(input.value);
    if (input.name === 'fillFeatherPx') output.textContent = `${Math.round(val)}px`;
    else output.textContent = `${Math.round(val * 100)}%`;
  });
}
// One control, one value. Extracted because the save pipeline has to write a
// single rejected field back without touching any of the other 52.
function populateControl(el, group, key, value) {
  if (group === 'hotkeys') {
    const str = value ? String(value) : '';
    el.placeholder = str || t('未绑定（点击录入）');
    el.value = str;
    return;
  }
  const v = value === undefined ? el.defaultValue : value;
  if (el.type === 'checkbox') el.checked = !!v;
  else if (el.tagName === 'SELECT') el.value = String(v ?? el.defaultValue);
  else if (el.type === 'number') {
    const n = Number(v);
    el.value = Number.isFinite(n) ? String(n) : el.defaultValue;
  } else if (el.type === 'color') {
    el.value = String(v).replace(/^#/, '#');
    syncColorHex(el);
  } else el.value = String(v);
}

function populate(s) {
  for (const [name, [group, key]] of Object.entries(FIELDS)) {
    const el = document.querySelector(`[name="${CSS.escape(name)}"]`);
    if (!el) continue;
    populateControl(el, group, key, (s[group] || {})[key]);
  }
  const apps = s.behavior?.preferredApps || [];
  const ta = document.querySelector('textarea[name="preferredApps"]');
  if (ta) ta.value = apps.join('\n');
  // 2.0: the absolute offset field and the preview caption follow the saved
  // state, so a tray/hotkey nudge shows up here too (B3 makes this push-based).
  const offsetInput = document.getElementById('global-offset-input');
  if (offsetInput) offsetInput.value = String(s.offsets?.globalMs ?? 0);
  window.__flPaintRanges?.();
  window.__flPreview?.summarize(s);
  syncDependencies();
  syncTranslationPreview(s);
  checkHotkeyConflicts();

  // Source ask order: normalize whatever was saved into a full permutation.
  const savedPrio = Array.isArray(s.sources?.priority)
    ? s.sources.priority.filter((k) => SOURCE_KEYS.includes(k))
    : [];
  sourcePriority = [...savedPrio, ...SOURCE_KEYS.filter((k) => !savedPrio.includes(k))];
  renderSourceOrder();

  syncRangeOutputs();

  // Global offset display
  const g = s.offsets?.globalMs ?? 0;
  document.getElementById('current-global-math').textContent = String(g);
}

// --- per-row reset ----------------------------------------------------------
// The stylesheet had a .field-reset look from the first 2.0 commit and no code
// ever created the button. Every row whose default is recoverable from the
// markup (checkbox / select / number / range / text / colour) gets one; hotkey
// rows are skipped because their default accelerator is not in the DOM and an
// empty field means "keep the current shortcut", not "restore the default".
function resetField(el) {
  const name = el.getAttribute('name');
  if (name === 'preferredApps') {
    const apps = shippedDefaults?.behavior?.preferredApps;
    el.value = Array.isArray(apps) ? apps.join('\n') : '';
    handleFormChange();
    showToast('已恢复这一项的默认值');
    return;
  }
  const entry = FIELDS[name];
  if (!entry) return;
  const [group, key] = entry;
  const fallback = shippedDefaults?.[group]?.[key];
  if (fallback !== undefined) populateControl(el, group, key, fallback);
  else if (el.type === 'checkbox') el.checked = el.defaultChecked;
  else el.value = el.defaultValue;
  markAppearanceManualIfNeeded(name);
  window.__flPaintRanges?.();
  syncDependencies();
  syncRangeOutputs();
  syncTranslationPreview();
  handleFormChange();
  showToast('已恢复这一项的默认值');
}

function initFieldReset() {
  document.querySelectorAll('.setting').forEach((row) => {
    const el = row.querySelector('input[name], select[name], textarea[name]');
    if (!el || row.querySelector('.field-reset')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'field-reset';
    btn.textContent = '↺';
    btn.title = '恢复这一项的默认值';
    btn.setAttribute('aria-label', '恢复这一项的默认值');
    btn.addEventListener('click', () => resetField(el));
    row.appendChild(btn);
  });
}

let debounceId = null;
function handleFormChange() {
  syncDependencies();
  clearTimeout(debounceId);
  debounceId = setTimeout(saveAll, 120);
}

// The bottom-left dot only speaks when something happened: idle is silent,
// saving/saved/error are transient. A permanent "changes apply immediately"
// line was a slogan, not feedback.
const SAVE_LABEL = { idle: '', saving: '正在保存…', saved: '已保存', error: '保存失败' };
let saveIdleTimer = 0;
function setSaveState(state) {
  const dot = document.getElementById('save-dot');
  const label = document.getElementById('save-state');
  if (dot) dot.dataset.state = state;
  if (label) label.textContent = SAVE_LABEL[state] || SAVE_LABEL.idle;
  clearTimeout(saveIdleTimer);
  if (state === 'saved' || state === 'error') {
    saveIdleTimer = setTimeout(() => {
      if (dot) dot.dataset.state = 'idle';
      if (label) label.textContent = SAVE_LABEL.idle;
    }, state === 'saved' ? 1600 : 3000);
  }
}

// A row whose effect is switched off has no business looking clickable: the
// colour under 描边 when 描边 is off, the three colour pickers while they are
// being overridden by the artwork, the auto-start-only flags. Dimmed and
// disabled, still readable, and the values are untouched - flattenToPatch()
// reads them by name, so a disabled input still saves what it holds.
function syncDependencies() {
  document.querySelectorAll('[data-needs], [data-needs-off]').forEach((row) => {
    const need = row.dataset.needs;
    const needOff = row.dataset.needsOff;
    const src = document.querySelector(`input[name="${CSS.escape(need || needOff)}"]`);
    if (!src) return;
    const met = need ? src.checked : !src.checked;
    row.toggleAttribute('data-unmet', !met);
    row.querySelectorAll('input, select, button:not(.field-reset)').forEach((el) => {
      el.disabled = !met;
    });
  });
}

// --- incremental save -------------------------------------------------------
// Everything the panel writes goes through here. Three rules:
//   1. send only the fields whose value differs from the last saved state;
//   2. a refused value rolls back that one control, never the whole panel;
//   3. keep the last 20 writes so Ctrl+Z can take them back.
let saveSeq = 0;
let appliedSeq = 0;
let saveInFlight = false;
let saveQueued = false;
let suppressApplyUntil = 0;
const undoStack = [];
const UNDO_MAX = 20;

function valuesEqual(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  // <input type="color"> lowercases whatever is assigned to it, so a stored
  // #FFFFFF reads back as #ffffff and would count as a change on every save.
  if (typeof a === 'string' && typeof b === 'string') {
    const hex = /^#[0-9a-f]{6}$/i;
    if (hex.test(a) && hex.test(b)) return a.toLowerCase() === b.toLowerCase();
  }
  return false;
}

function diffPatch(full, base) {
  const out = {};
  for (const [group, fields] of Object.entries(full)) {
    for (const [key, value] of Object.entries(fields)) {
      if (!valuesEqual(value, base?.[group]?.[key])) (out[group] ??= {})[key] = value;
    }
  }
  return out;
}

function recordUndo(patch, base) {
  const before = [];
  for (const [group, fields] of Object.entries(patch)) {
    for (const key of Object.keys(fields)) before.push({ group, key, value: base?.[group]?.[key] });
  }
  if (!before.length) return;
  undoStack.push(before);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
}

// Write one refused value back into its own control and flash the row. The old
// behaviour was populate(next) on the whole form, which is why typing an
// out-of-range number made unrelated controls appear to jump.
function rollbackRejected(rejected, saved) {
  for (const raw of rejected) {
    const dot = String(raw);
    const name = Object.keys(FIELDS).find((n) => FIELDS[n].join('.') === dot);
    if (!name) continue;
    const el = document.querySelector(`[name="${CSS.escape(name)}"]`);
    if (!el) continue;
    const [group, key] = FIELDS[name];
    populateControl(el, group, key, saved?.[group]?.[key]);
    const row = el.closest('.setting') || el.parentElement;
    if (row) {
      row.classList.add('rejected');
      setTimeout(() => row.classList.remove('rejected'), 2200);
    }
  }
  syncRangeOutputs();
  syncDependencies();
}

function undoLast() {
  const entry = undoStack.pop();
  if (!entry) return false;
  const patch = {};
  for (const { group, key, value } of entry) {
    if (value === undefined) continue; // key did not exist before: nothing to restore
    (patch[group] ??= {})[key] = value;
  }
  if (!Object.keys(patch).length) return false;
  settingsApi.set(patch).then((res) => {
    lastSettings = res?.settings || lastSettings;
    populate(lastSettings);
    syncPreview(lastSettings);
    setSaveState('saved');
  }).catch(() => setSaveState('error'));
  return true;
}

// Ctrl+Z undoes a settings change, except while the caret is in a text field,
// where the browser's own undo is what the user means.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 'z') return;
  const t = document.activeElement;
  const typing = t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && !['checkbox', 'range', 'color'].includes(t.type);
  if (typing || t?.isContentEditable) return;
  if (undoLast()) {
    e.preventDefault();
    showToast('已撤销上一步');
  }
});

async function saveAll() {
  if (saveInFlight) {
    saveQueued = true;
    return;
  }
  const full = flattenToPatch(lastSettings);
  // A manual edit to any appearance field drifts the look away from the preset
  // it claims to be, so fold presetId:'custom' into this save and let the card
  // highlight snap back to 自定义 (the panel must not lie about the active look).
  if (pendingPresetId && full.appearance) {
    full.appearance.presetId = pendingPresetId;
  }
  // Only what actually changed leaves the renderer. This used to be the whole
  // 53-field form on every 120ms burst: 53 values written, merged and
  // broadcast back for a single switch, and any value the validator refused
  // pulled every other control back with it.
  const patch = diffPatch(full, lastSettings || {});
  if (!Object.keys(patch).length) { pendingPresetId = null; return; }

  const seq = ++saveSeq;
  saveInFlight = true;
  setSaveState('saving');
  recordUndo(patch, lastSettings || {});
  let res;
  try {
    res = await settingsApi.set(patch);
  } catch {
    saveInFlight = false;
    undoStack.pop();
    setSaveState('error');
    showToast('保存失败，改动没有写入');
    if (saveQueued) { saveQueued = false; setTimeout(saveAll, 0); }
    return;
  }
  saveInFlight = false;
  // A slower earlier request must not overwrite what a later one already wrote.
  if (seq < appliedSeq) {
    if (saveQueued) { saveQueued = false; setTimeout(saveAll, 0); }
    return;
  }
  appliedSeq = seq;

  const next = res.settings || lastSettings;
  const rejected = res.rejected || [];
  pendingRejections = rejected;
  lastSettings = next;
  pendingPresetId = null;
  // Our own save is about to be broadcast back; do not let the apply handler
  // re-populate the form underneath the cursor.
  suppressApplyUntil = Date.now() + 400;
  // The saved value is the authority on interface language. Reading it here —
  // and only here, where `next` is already the round-tripped result — is what
  // keeps the panel converging without ever re-reading a stale snapshot.
  syncLocale(next);

  // Reflect the saved look in the live preview (no-op when it is hidden).
  syncPreview(next);
  syncTranslationPreview(next);
  window.__flPreview?.summarize(next);

  if (rejected.length) {
    // Undo the optimistic record: the value never landed.
    undoStack.pop();
    rollbackRejected(rejected, next);
    showToast(`这些值无效，已还原：${rejected.join('、')}`);
  }
  setSaveState(rejected.length ? 'error' : 'saved');

  renderStats(); // refresh live counters in case something changed
  highlightPreset(lastSettings.appearance?.presetId); // keep the active card honest
  if (saveQueued) { saveQueued = false; setTimeout(saveAll, 0); }
}

// Tabs
// Legacy names must keep working: the tray, the first-run flow and older
// documentation all deep-link by the OLD tab names (guide / karaoke / offsets
// / behavior / cache). Each folds into one of the four pages and scrolls to
// the anchor that still carries the old id.
const TAB_ALIASES = {
  guide: ['system', 'tab-guide'],
  karaoke: ['lyrics', 'tab-karaoke'],
  offsets: ['lyrics', 'tab-offsets'],
  behavior: ['system', 'tab-behavior'],
  cache: ['system', 'tab-cache'],
};

function activateTab(name) {
  const wanted = TAB_ALIASES[name] || [name, null];
  const tab = wanted[0];
  const btn = document.querySelector(`.sidebar button[data-tab="${CSS.escape(tab)}"]`);
  if (!btn) return false;
  document.querySelectorAll('.sidebar button').forEach((b) => b.classList.remove('active'));
  document.querySelectorAll('section.tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  // Visibility is driven by this class (section.tab.active) instead of a
  // hard-coded list of four body[data-tab] selectors in the stylesheet.
  document.querySelectorAll('section.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tab);
  });
  document.querySelectorAll('.sidebar button[data-tab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b === btn));
  });
  // Drives the CSS that shows/hides the preview frame (appearance + karaoke
  // only). Both hooks are set: `data-tab` is the historical selector, and
  // `wants-preview` is a plain class the stylesheet can target without relying
  // on a data attribute surviving a future markup edit.
  document.body.dataset.tab = btn.dataset.tab;
  const title = document.getElementById('page-title');
  // Only the label: textContent on the button also picks up the decorative
  // glyph, which showed up as "Aa外观" / "≡来源" in the top bar.
  if (title) title.textContent = (btn.querySelector('.nav-label') || btn).textContent.trim();
  // The preview is always on screen now, so every tab switch re-sends the
  // current look. Cheap: one postMessage, no re-render.
  syncPreview(lastSettings || {});
  const main = document.getElementById('settings-main');
  if (wanted[1]) {
    const anchor = document.getElementById(wanted[1]);
    if (anchor) anchor.scrollIntoView({ block: 'start' });
  } else if (main) main.scrollTo({ top: 0 });
  return true;
}
document.querySelectorAll('.sidebar button[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activateTab(btn.dataset.tab);
    history.replaceState(null, '', `#${btn.dataset.tab}`);
    if (btn.dataset.tab === 'sources') renderSourcesStatus();
    if (btn.dataset.tab === 'sources') {
      prefillSearchFromNowPlaying();
      refreshLocalLyricsStatus();
    }
  });
});

// Deep links: settings.html#sources from the tray, #guide from first-run.
const initialTab = (location.hash || '').replace('#', '');
if (!activateTab(initialTab)) activateTab('appearance');
if (settingsApi.onNavigate) {
  settingsApi.onNavigate((tab) => {
    if (activateTab(tab)) {
      renderSourcesStatus();
      if (document.body.dataset.tab === 'sources') {
        prefillSearchFromNowPlaying();
        refreshLocalLyricsStatus();
      }
    }
  });
}

// Settings bindings -- one delegated listener pair on the document.
//
// This used to be `document.querySelectorAll('form').forEach(...)`. The panel
// spreads its controls over six tabs and only the five source rows are wrapped
// in a <form> (see settings.html), so binding to <form> covered exactly one
// tab: every checkbox, slider and <select> on 外观 / 卡拉OK / 行为 / 偏移
// moved on screen and wrote nothing. The switch read 关, the config on disk
// stayed 开 -- which is how "I turned fullscreen auto-hide off" could come
// back on after a restart. The save path itself was never broken: saveAll ->
// flattenToPatch reads *every* control in FIELDS regardless of its ancestor,
// so all that was missing was a call.
//
// The name gate is what keeps the lyric-search box and the local-.lrc path
// input -- neither is a stored setting -- from triggering a save on every
// keystroke. `preferredApps` is the one stored field outside FIELDS (flatten
// reads its textarea directly), so it is listed here.
const SAVED_NAMES = new Set([...Object.keys(FIELDS), 'preferredApps']);
function isSavedControl(el) {
  return !!el && typeof el.name === 'string' && SAVED_NAMES.has(el.name);
}
document.addEventListener('input', (event) => {
  if (!isSavedControl(event.target)) return;
  if (event.target.type === 'range') syncRangeOutputs();
  if (event.target.type === 'color') syncColorHex(event.target);
  if (event.target.name === 'translationScale' || event.target.name === 'fontFamily') syncTranslationPreview();
  markAppearanceManualIfNeeded(event.target.name);
  handleFormChange();
});
// A <select> is the one control whose value can settle on 'change' alone, and
// a checkbox fires both; saving on each keeps the debounced patch identical.
document.addEventListener('change', (event) => {
  if (!isSavedControl(event.target)) return;
  if (event.target.name === 'showTranslation') syncTranslationPreview();
  markAppearanceManualIfNeeded(event.target.name);
  handleFormChange();
});

// Interface language: apply it the moment it is picked.
//
// A saved-then-restart behaviour would be a poor fit here — the user is looking
// at the panel while they choose, so it has to change under their eyes. The
// generic form handler still persists the value.
//
// Deliberately NO deferred re-sync here. An earlier version re-ran syncLocale
// on a 400ms timer "to catch the settled save", but the debounced save takes
// 120ms plus an IPC round trip, so the timer read the PREVIOUS lastSettings
// (language:'auto') and resolved it straight back to Chinese — the panel
// visibly flipped itself to Chinese about a second after you picked English,
// while the saved value was correct all along. syncLocale runs where the
// authoritative value actually lands: loadSettings() and saveAll(). Anything
// rendered after that is covered by the MutationObserver in i18n.js.
{
  const sel = document.querySelector('select[name="language"]');
  if (sel) {
    sel.addEventListener('change', () => {
      if (!I18N) return;
      const system = navigator.language || 'en';
      const locale = I18N.resolveLocale(sel.value, system);
      I18N.applyLocale(locale, document.body);
      // The hint feeds the first paint of the NEXT window open; the saved
      // setting remains the authority once the save round-trips.
      I18N.writeCachedLocale(locale);
    });
  }
}

// Nudge buttons
document.querySelectorAll('[data-nudge]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (btn.dataset.nudge === 'reset') {
      await settingsApi.nudgeOffset(0, { reset: true });
    } else {
      const delta = Number(btn.dataset.nudge);
      if (!Number.isFinite(delta)) return;
      await settingsApi.nudgeOffset(delta);
    }
    const current = await settingsApi.get();
    lastSettings = current?.settings || current || lastSettings;
    const g = lastSettings?.offsets?.globalMs ?? 0;
    const math = document.getElementById('current-global-math');
    if (math) math.textContent = String(g);
    const inp = document.getElementById('global-offset-input');
    if (inp) inp.value = String(g);
    setSaveState('saved');
  });
});

// Cache actions
//
// This proxy handles EVERY `data-action` button in the markup. Six of the
// eleven had no branch at all, so 刷新 / 复制 / 原始日志 / 重新播放向导 were
// clickable and silent - the exact complaint the 2.0 rewrite was meant to fix.
document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const act = btn.dataset.action;
    if (act === 'clear-negative') {
      const n = await settingsApi.clearNegative();
      renderStats();
      showToast(`已清理 ${n} 条负缓存`);
    } else if (act === 'open-extension') {
      await settingsApi.openExtension();
      showToast('已打开扩展目录，请在浏览器扩展页加载它');
    } else if (act === 'clear-all') {
      if (!confirm(t('确定清空全部歌词缓存？'))) return;
      const n = await settingsApi.clearAll();
      renderStats();
      showToast(`已清空 ${n} 条缓存`);
    } else if (act === 'copy-diagnostic') {
      await copyDiagnostic();
    } else if (act === 'fix-netease') {
      // Main owns the whole flow (confirm dialogs, downloads, UAC). The button
      // only has to survive a second click while that flow is running.
      btn.disabled = true;
      try {
        const ran = await settingsApi.fixNetease();
        if (ran === false) showToast('修复正在进行中…');
      } catch (e) {
        showToast(`修复启动失败：${e?.message || '未知错误'}`);
      } finally {
        btn.disabled = false;
      }
    } else if (act === 'refresh-sources') {
      btn.disabled = true;
      await renderSourcesStatus();
      btn.disabled = false;
      showToast('已刷新来源状态');
    } else if (act === 'refresh-cache') {
      await renderStats();
      showToast('缓存统计已刷新');
    } else if (act === 'refresh-log') {
      await renderSourcesStatus();
      showToast('最近动态已刷新');
    } else if (act === 'copy-log') {
      await copyRecentLog();
    } else if (act === 'open-log') {
      await toggleRawLog();
    } else if (act === 'open-wizard') {
      window.__flWizard?.open();
    } else if (act === 'check-update') {
      btn.disabled = true;
      try {
        const res = await settingsApi.checkUpdate();
        if (!res || !res.ok) {
          showToast(`检查更新失败：${res?.error || '网络异常'}`);
        } else if (res.hasUpdate) {
          if (confirm(t('发现新版本 v{ver}（当前 v{cur}），是否前往下载页面？', { ver: res.latestVersion, cur: res.currentVersion }))) {
            await settingsApi.openRelease(res.releaseUrl);
          }
        } else {
          showToast(`当前已是最新版本 v${res.currentVersion}`);
        }
      } catch (e) {
        showToast(`检查更新失败：${e?.message || '未知错误'}`);
      } finally {
        btn.disabled = false;
      }
    }
  });
});

// The console is rebuilt by renderSourcesStatus; these two read what it shows.
async function copyRecentLog() {
  const el = document.getElementById('sources-console');
  const text = (el?.innerText || '').trim();
  if (!text) { showToast('还没有可复制的日志'); return; }
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制最近动态');
  } catch {
    showToast('复制失败，请手动选中');
  }
}

// 原始日志: the same entries the console summarises, as raw JSON lines. The
// element existed in the markup from the first 2.0 commit and was never
// written to, so the button opened an empty box.
async function toggleRawLog() {
  const box = document.getElementById('raw-log');
  if (!box) return;
  if (!box.hidden) { box.hidden = true; return; }
  let st;
  try { st = await settingsApi.sourcesStatus(); } catch { showToast('读取日志失败'); return; }
  const rows = st?.recent || [];
  box.textContent = rows.length
    ? rows.map((e) => JSON.stringify(e)).join('\n')
    : '（这次启动还没有日志）';
  box.hidden = false;
  box.scrollTop = 0;
}

// App info
async function renderAppInfo() {
  const info = await settingsApi.appInfo();
  document.getElementById('info-version').textContent = info.version || '1.0.0';
  document.getElementById('info-config-path').textContent = info.configPath;
  document.getElementById('info-cache-dir').textContent = info.cacheDir;
  document.getElementById('info-platform').textContent = info.platform;
  if (info.storeEdition) {
    const fixBtn = document.querySelector('[data-action="fix-netease"]');
    if (fixBtn) fixBtn.hidden = true;
  }
}

// Stats
async function renderStats() {
  const s = await settingsApi.cacheStats();
  document.getElementById('stat-positive').textContent = String(s.positive ?? 0);
  document.getElementById('stat-negative').textContent = String(s.negative ?? 0);
  const kb = ((s.bytes ?? 0) / 1024).toFixed(1);
  document.getElementById('stat-bytes').textContent = `${kb} KB`;
}

// Now playing + per-song offset
async function renderNowPlaying() {
  const np = await settingsApi.nowPlaying();
  const container = document.getElementById('song-offset-container');
  container.innerHTML = '';
  const sample = np.sample;
  if (!sample || !sample.title) {
    container.innerHTML = '<p class="hint">暂无播放信息</p>';
    return;
  }
  const key = np.trackKey || `${sample.title}|${sample.artist || ''}`;
  const songMs = np.songMs ?? 0;
  const row = document.createElement('div');
  row.className = 'song-offset-row';
  row.innerHTML = `
    <code class="song-key">${escapeHtml(key)}</code>
    <input type="number" class="song-val" value="${songMs}" min="-15000" max="15000" step="100" data-key="${encodeURIComponent(key)}">
  `;
  const inp = row.querySelector('input');
  let songTimer = 0;
  const commitSong = () => {
    if (inp.value.trim() === '') return;
    const k = decodeURIComponent(inp.dataset.key);
    const v = Number(inp.value);
    if (!Number.isFinite(v)) return;
    settingsApi.setSongOffset(k, Math.round(v));
  };
  inp.addEventListener('input', () => {
    clearTimeout(songTimer);
    songTimer = setTimeout(commitSong, 250);
  });
  inp.addEventListener('blur', () => { clearTimeout(songTimer); commitSong(); });
  container.appendChild(row);
}

function escapeHtml(str) {
  // The quote matters even though every template here uses double quotes: a
  // single attribute written with ' later would reopen the hole this closes.
  return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// Toast
let activeToast = null;
let activeToastTimer = 0;
function showToast(msg) {
  if (activeToast) { activeToast.remove(); activeToast = null; }
  clearTimeout(activeToastTimer);
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  activeToast = el;
  activeToastTimer = setTimeout(() => {
    el.remove();
    if (activeToast === el) activeToast = null;
  }, 3000);
}

// Apply event: main broadcast the settings after ANY change - ours, the tray's,
// a hotkey's. It used to run renderNowPlaying() and nothing else, so toggling
// 锁定 from the tray left the panel showing the old switch. Now the controls
// catch up too, except while the user is typing in one (their value is newer
// than the broadcast) or while our own save is in flight (it will answer).
settingsApi.onApplied((next) => {
  renderNowPlaying();
  if (!next || saveInFlight || Date.now() < suppressApplyUntil) return;
  const active = document.activeElement;
  const editing = active && (
    active.tagName === 'TEXTAREA'
    || (active.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'button'].includes(active.type))
  );
  if (editing) return;
  lastSettings = next;
  populate(next);
  syncLocale(next);
  syncPreview(next);
  highlightPreset(next.appearance?.presetId);
});

// --- sources panel & quick-start status --------------------------------------

const SOURCE_LABEL = {
  lrclib: 'LRCLIB', netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗', qishui: '汽水音乐',
};
const LINE_SOURCE_LABEL = { lrclib: 'LRCLIB', netease: '网易云' };
const WORD_SOURCE_LABEL = {
  'netease-yrc': '网易云逐字',
  'qq-qrc': 'QQ 音乐逐字',
  'kugou-krc': '酷狗逐字',
  'qishui-krc': '汽水逐字',
};
const friendlyWordSource = (s) => WORD_SOURCE_LABEL[s] || s || '';
const friendlyLineSource = (s) => LINE_SOURCE_LABEL[s] || s || '';
const REJECT_REASON = {
  'no-match': '各来源都没找到匹配的歌词',
  network: '网络暂时不可用，稍后自动重试',
  empty: '匹配到的歌词是空的',
  backoff: '刚才请求失败，正在等待重试',
};

function setPill(id, cls, text) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `status-pill ${cls}`;
  el.textContent = text;
}

function timeStr(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function renderSourcesStatus() {
  let st;
  try { st = await settingsApi.sourcesStatus(); } catch { return; }
  if (!st) return;

  // The rail summary is on screen on every page, so it is always refreshed.
  // The full board / activity log only matter on 来源 - rebuilding them while
  // hidden would run on every diagnostic entry for nothing.
  renderRailSources(st);
  if (document.body.dataset.tab !== 'sources') return;

  // quick-start pills
  const np = st.nowPlaying;
  setPill('pill-playing', np ? 'ok' : 'idle',
    np ? `已识别：${np.title}${np.artist ? ' · ' + np.artist : ''}` : '还没听到音乐（放首歌试试）');
  setPill('pill-extension', st.extensionConnected ? 'ok' : 'warn',
    st.extensionConnected ? '已连接，同步更精准' : '未连接（不影响基本使用）');

  // now playing card
  const nowTitle = document.getElementById('now-title');
  const nowSub = document.getElementById('now-sub');
  if (nowTitle) {
    if (np) {
      nowTitle.textContent = np.title;
      nowSub.textContent = `${np.artist || '未知歌手'} · ${np.status === 'Paused' ? '已暂停' : '正在播放'}`;
    } else {
      nowTitle.textContent = '没有检测到正在播放的音乐';
      nowSub.textContent = '放首歌试试 — 支持任何播放器';
    }
  }

  // last verdict — exactly one of three states: 无歌词 / 逐行 / 逐字
  const wrap = document.getElementById('last-verdict');
  const line = document.getElementById('verdict-line');
  const last = st.lastLyric;
  if (wrap && line) {
    if (!last) {
      wrap.hidden = true;
    } else if (last.none) {
      wrap.hidden = false;
      wrap.className = 'last-verdict state-none';
      const why = REJECT_REASON[last.reason] || last.reason || '';
      line.innerHTML = `<b>${escapeHtml(last.title || '')}</b> — <span class="tag dim">无歌词</span>${why ? escapeHtml(why) : '各来源都没有这首'}`;
    } else if (last.wordSource) {
      wrap.hidden = false;
      wrap.className = 'last-verdict state-word';
      const how = last.wordOnly ? '纯逐字成词' : '逐字';
      line.innerHTML = `<b>${escapeHtml(last.title || '')}</b> — <span class="tag">${escapeHtml(how)}</span>来源 ${escapeHtml(friendlyWordSource(last.wordSource))} · ${last.wordMatched ?? 0}/${last.lines ?? 0} 行`;
    } else if (last.placeholder) {
      wrap.hidden = false;
      wrap.className = 'last-verdict state-line';
      line.innerHTML = `<b>${escapeHtml(last.title || '')}</b> — <span class="tag dim">纯音乐</span>这首歌没有填词，屏幕上是来源（${escapeHtml(friendlyLineSource(last.source) || '—')}）的占位提示，不是歌词`;
    } else {
      wrap.hidden = false;
      wrap.className = 'last-verdict state-line';
      line.innerHTML = `<b>${escapeHtml(last.title || '')}</b> — <span class="tag dim">逐行</span>来源 ${escapeHtml(friendlyLineSource(last.source) || '—')} · ${last.lines ?? 0} 行<span class="dim">（这首歌没有逐字时间轴）</span>`;
    }
  }

  // source board — one row per source, in the user's priority order, with
  // availability, the latest word-lookup outcome and a "on screen now" badge.
  renderSourceBoard(st);

  // console
  const consoleEl = document.getElementById('sources-console');
  if (consoleEl) {
    // Default to a short list (8 rows); the <details> block lets the user expand
    // to the full activity log when they actually need to dig in.
    const rows = (st.recent || []).filter((e) => e.kind === 'pick' || e.kind === 'verdict' || e.kind === 'reconcile' || e.kind === 'note' || e.kind === 'search' || e.kind === 'word' || e.kind === 'suppress').slice(0, 8);
    consoleEl.innerHTML = rows.length ? '' : '<div class="console-empty">还没有活动记录</div>';
    for (const e of rows) {
      const div = document.createElement('div');
      div.className = `console-line${e.kind === 'verdict' && e.verdict === 'none' ? ' none' : ''}`;
      let text = '';
      let kind = '';
      if (e.kind === 'pick') {
        kind = '识别';
        text = `识别到音乐：${e.title || '(空)'}${e.artist ? ' - ' + e.artist : ''} [${SOURCE_LABEL[e.src] || e.src || '?'}]`;
      } else if (e.kind === 'search') {
        kind = '搜索';
        if (e.ok) {
          text = `搜索到 ${e.candidates ?? 0} 个候选：${e.title || ''}${e.artist ? ' - ' + e.artist : ''}（${e.ms ?? '?'}ms）`;
        } else if (e.keptOnScreen) {
          text = `搜索失败，已保留当前歌词：${e.title || ''}（${e.error || '未知错误'}）`;
        } else {
          text = `搜索失败：${e.title || ''}（${e.error || '未知错误'}）${e.retrySec ? `，${e.retrySec} 秒后自动重试` : ''}`;
        }
      } else if (e.kind === 'word' && e.stage === 'answer') {
        kind = '逐字';
        if (e.sources && e.sources.length) {
          const per = (e.statuses || []).map((s) => `${SOURCE_LABEL[s.provider] || s.provider}${s.status === 'ok' ? `×${s.candidates ?? 0}` : s.status === 'refused' ? '（拒绝响应）' : s.status === 'failed' ? '（查询失败）' : s.status === 'pending' ? '（仍在查询）' : '×0'}`).join(' · ');
          text = `逐字应答：${e.title || ''} — ${per || e.sources.map(friendlyWordSource).join('、')}（${e.ms ?? '?'}ms）`;
        } else {
          text = `逐字应答：${e.title || ''} — 各逐字源都没有逐字数据（${e.ms ?? '?'}ms）`;
        }
      } else if (e.kind === 'word' && e.stage === 'adopt') {
        kind = '逐字';
        text = `逐字采纳：${friendlyWordSource(e.source)} 匹配 ${e.matched ?? 0}/${e.total ?? 0} 行${e.synthesized ? `（另有 ${e.synthesized} 行按屏幕时间均匀填充）` : ''}`;
      } else if (e.kind === 'word' && e.stage === 'word-only') {
        kind = '逐字';
        text = `纯逐字成词：行级源没有这首歌，改用 ${friendlyWordSource(e.source)} 的逐字时间轴当歌词（${e.lines ?? 0} 行）`;
      } else if (e.kind === 'word' && e.stage === 'reject') {
        kind = '逐字';
        text = `找到 ${e.rows ?? 0} 条逐字候选，但都对不上这首歌（时长或文本对不上），没有采用`;
      } else if (e.kind === 'word' && e.stage === 'thin') {
        kind = '逐字';
        text = `行级结果太薄（${e.reason === 'placeholder' ? '纯音乐占位提示' : '行数太少'}）：${e.title || ''}，先等逐字源回答再决定`;
      } else if (e.kind === 'word' && e.stage === 'no-pair') {
        kind = '逐字';
        // The orchestrator emits no-pair both when nothing paired at all and
        // when a timeline paired but under the coverage floor; the two need
        // different wording, because "coverage" means a timeline WAS found and
        // was judged to belong to another recording.
        text = e.reason === 'coverage'
          ? `逐字时间轴只对上 ${e.matched ?? 0}/${e.lines ?? 0} 行，不足三成，弃用`
          : '各逐字源的时间轴都对不上这版歌词，弃用';
      } else if (e.kind === 'word') {
        kind = '逐字';
        text = `逐字源查询失败，稍后自动重试（${e.error || '未知错误'}）`;
      } else if (e.kind === 'suppress') {
        kind = '忽略';
        text = `已忽略迟到的"无歌词"判定（${REJECT_REASON[e.reason] || e.reason}）：${e.title || ''}`;
      } else if (e.kind === 'verdict' && e.verdict === 'lyrics') {
        kind = '歌词';
        const lineSrc = friendlyLineSource(e.src);
        const linePart = lineSrc ? `行级 ${lineSrc}` : '';
        const wordPart = e.wordSource
          ? `逐字 ${friendlyWordSource(e.wordSource)} ${e.partsLines ?? 0}/${e.lines ?? 0} 行`
          : '逐字：未匹配到（各逐字源都没有这首的逐字数据）';
        const head = e.placeholder ? '纯音乐占位：' : '歌词：';
        text = `${head}${e.title} ${e.lines} 行${linePart ? ' · ' + linePart : ''} · ${wordPart}`;
      } else if (e.kind === 'verdict') {
        kind = '未找到';
        text = `没找到：${e.title || ''}（${REJECT_REASON[e.reason] || e.reason}）`;
      } else if (e.kind === 'reconcile') {
        kind = '纠偏';
        text = `纠偏：${e.title || e.id || ''}`;
      } else if (e.kind === 'note') {
        // "resolve:" entries are per-resolve developer notes; the search/word
        // events above already say the same thing in user language.
        if (String(e.msg || '').startsWith('resolve:')) continue;
        kind = '说明';
        text = friendlyNote(e.msg || '');
      }
      div.innerHTML = `<span class="t">${timeStr(e.t)}</span><span class="k">${kind}</span><span>${escapeHtml(text)}</span>`;
      consoleEl.appendChild(div);
    }
  }
}

// Main-process decisions used to reach this panel only as note entries; the
// search / word / suppress events now carry the same facts in dedicated
// branches above, so their note translations were removed (they would render
// as duplicate lines). friendlyNote stays for anything not event-covered.
const NOTE_PATTERNS = [];

function friendlyNote(msg) {
  for (const [re, fmt] of NOTE_PATTERNS) {
    const m = msg.match(re);
    if (m) return fmt(m);
  }
  return msg;
}
// --- live source summary (preview rail) --------------------------------------
// Five rows that answer "is anything wrong right now?" without opening a page:
// per source, whether it is enabled, how fast it has been answering, and whether
// its breaker is cooling down. Fed by the same push as the full board.
const mmss = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function renderRailSources(st) {
  const list = document.getElementById('rail-source-list');
  if (!list) return;
  const prio = Array.isArray(st.priority) && st.priority.length
    ? st.priority
    : ['lrclib', 'netease', 'qq', 'kugou', 'qishui'];
  const health = st.health || {};
  const last = st.lastLyric;
  const isOn = (k) => !(st.sources && st.sources[k] === false);
  const onScreen = (k) => {
    if (!last || last.none) return false;
    if (last.source === k) return true;
    return String(last.wordSource || '').split('-')[0] === k;
  };

  list.textContent = '';
  for (const key of prio) {
    const enabled = isOn(key);
    // lrclib is the only line-level source; the other four are per-character.
    const h = key === 'lrclib' ? health.line?.[key] : health.word?.[key];
    let state = 'ok';
    let meta = '—';
    if (!enabled) {
      state = 'off';
      meta = t('已关闭');
    } else if (h && h.open) {
      state = 'cool';
      meta = t('冷却 {t}', { t: mmss(h.cooldownLeftMs || 0) });
    } else if (h && h.ewma > 0) {
      meta = h.ewma >= 1000 ? `${(h.ewma / 1000).toFixed(1)}s` : `${h.ewma}ms`;
      if (h.samples < 8) meta += ' ·';
    }

    const row = document.createElement('div');
    row.className = 'rail-row';
    row.dataset.state = state;
    row.dataset.key = key;
    row.title = h
      ? `${SOURCE_LABEL[key] || key} · 样本 ${h.samples} 次 · 成功 ${h.oks} 次 · 无此歌 ${h.empties} 次`
      : `${SOURCE_LABEL[key] || key} · 还没有样本`;
    const dot = document.createElement('span');
    dot.className = 'dot';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = SOURCE_LABEL[key] || key;
    const val = document.createElement('span');
    val.className = 'meta';
    if (onScreen(key) && state !== 'off') {
      val.className = 'using';
      val.textContent = state === 'cool' ? meta : t('正在使用');
    } else {
      val.textContent = meta;
    }
    row.append(dot, name, val);
    list.appendChild(row);
  }
}

// Clicking any row lands on the full board, where the history and the switches
// live. The rail is a summary, not a second place to edit.
document.getElementById('rail-source-list')?.addEventListener('click', (e) => {
  if (!e.target.closest('.rail-row')) return;
  activateTab('sources');
  renderSourcesStatus();
  prefillSearchFromNowPlaying();
  refreshLocalLyricsStatus();
});
document.getElementById('rail-sources-more')?.addEventListener('click', () => {
  activateTab('sources');
  renderSourcesStatus();
  prefillSearchFromNowPlaying();
  refreshLocalLyricsStatus();
});


function renderSourceBoard(st) {
  const board = document.getElementById('source-board');
  if (!board) return;
  const prio = Array.isArray(st.priority) && st.priority.length ? st.priority : Object.keys(SOURCE_LABEL);
  const isOn = (k) => !(st.sources && st.sources[k] === false);
  const wordBySource = {};
  for (const s of (st.wordStatuses && st.wordStatuses.statuses) || []) wordBySource[s.provider] = s;
  const last = st.lastLyric;
  const usingKey = (k) => {
    if (!last || last.none) return false;
    if (last.source === k) return true;
    return String(last.wordSource || '').split('-')[0] === k;
  };
  const wordState = (k) => {
    const s = wordBySource[k];
    if (!s) return '<span class="dim">未查询</span>';
    if (s.status === 'ok') return `逐字 ×${s.candidates ?? 0}（${s.ms ?? '?'}ms）`;
    if (s.status === 'refused') return '拒绝响应';
    if (s.status === 'failed') return '查询失败';
    if (s.status === 'pending') return '仍在查询';
    return '无逐字数据';
  };
  board.innerHTML = '';
  // The word statuses are the LAST lookup, which may belong to the previous
  // song. Label them with their song so a stale row is never read as "this
  // song's sources have lyrics" (the 汽水 ×1-while-a-placeholder-plays report).
  const ws = st.wordStatuses;
  if (ws && ws.title) {
    const nowTitle = (st.nowPlaying && st.nowPlaying.title) || '';
    const stale = !!nowTitle && ws.title !== nowTitle;
    const note = document.createElement('div');
    note.className = `board-note${stale ? ' stale' : ''}`;
    note.textContent = stale
      ? `下面的逐字结果是上一首《${ws.title}》的，当前这首歌还没有逐字查询`
      : `下面的逐字结果属于当前这首歌：《${ws.title}》`;
    board.appendChild(note);
  }
  prio.forEach((k, i) => {
    const row = document.createElement('div');
    row.className = `board-row${isOn(k) ? '' : ' off'}${usingKey(k) ? ' active' : ''}`;
    const bits = [`<strong>${escapeHtml(SOURCE_LABEL[k] || k)}</strong>`];
    bits.push(`<span class="tag${isOn(k) ? '' : ' dim'}">${isOn(k) ? '已启用' : '已关闭'}</span>`);
    bits.push(`<span class="tag dim">${escapeHtml(t('优先级 {n}', { n: i + 1 }))}</span>`);
    bits.push(k === 'lrclib' ? '<span class="grow">行级来源 · 无逐字</span>' : `<span class="grow">${wordState(k)}</span>`);
    if (usingKey(k)) bits.push('<span class="tag using">正在使用</span>');
    row.innerHTML = bits.join('');
    board.appendChild(row);
  });
}

// Poll only while the tab that actually shows this data is on screen. This used
// to run every 4 seconds for the whole life of the window, and every tick cost
// the main process a full read+parse of the lyric cache (measured 320-380ms at
// 594 entries) plus the whole diagnostic log - the panel was the most expensive
// thing the app did, and it did it while nobody was looking at it.
function pollSources() {
  if (document.visibilityState !== 'visible') return;
  // No tab check: renderSourcesStatus refreshes the always-visible rail summary
  // and stops there unless 来源 is the active page.
  renderSourcesStatus();
}

// Push, then poll only as a backstop. Main sends one event per burst of new
// decisions, so the board is current a couple of hundred milliseconds after
// the change instead of up to ten seconds later. The interval stays as a
// safety net for anything main cannot see (a sample that never reached it, a
// dropped event) and is cheap now that the log is served from memory.
if (settingsApi.onSourcesUpdate) {
  let pending = null;
  settingsApi.onSourcesUpdate(() => {
    if (pending) return;
    pending = setTimeout(() => { pending = null; pollSources(); }, 120);
  });
}
setInterval(pollSources, 30000);

// Coming back to the window is exactly when a stale board is most visible.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderSourcesStatus();
});

// Re-post once the preview frame is ready: an early syncPreview() (e.g. at
// startup) can arrive before preview.js attaches its message listener and be dropped.
const previewFrame = document.getElementById('preview-frame');
previewFrame?.addEventListener('load', () => {
  if (lastSettings) syncPreview(lastSettings);
  window.__flPreview?.syncState?.();
});

// Restore-default buttons. Calibration (offsets) and window position are kept by
// the main process, so they survive a reset on purpose.
const RESET_LABEL = { appearance: '外观', karaoke: '歌词', sources: '来源', behavior: '行为', hotkeys: '快捷键', all: '全部' };
document.querySelectorAll('[data-reset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const scope = btn.dataset.reset;
    if (scope === 'all' && !confirm(t('恢复全部默认设置？歌词校准与窗口位置会保留。'))) return;
    try {
      const res = await settingsApi.resetSettings(scope);
      lastSettings = res.settings;
      populate(lastSettings);
      syncLocale(lastSettings);
      syncPreview(lastSettings);
      highlightPreset(lastSettings.appearance?.presetId);
      showToast(`已恢复${RESET_LABEL[scope] || ''}默认`);
    } catch {
      showToast('恢复默认失败');
    }
  });
});

// Copy a one-paste diagnostic report. The settings page is an app:// frame, not a
// secure context, so navigator.clipboard is often unavailable; fall back to a
// hidden <textarea> + execCommand('copy') in that case.
async function copyDiagnostic() {
  let text = '';
  try {
    text = await settingsApi.diagnosticPack();
  } catch {
    showToast('无法获取诊断信息');
    return;
  }
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    } else {
      throw new Error('no clipboard api');
    }
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  showToast(ok ? '已复制诊断信息' : '复制失败，请手动选择文本');
}

// Editable hotkeys: clicking a field then pressing a combo records it.
function hotkeyStringFromEvent(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  let key = e.key;
  if (key === ' ') key = 'Space';
  else if (key === 'ArrowUp') key = 'Up';
  else if (key === 'ArrowDown') key = 'Down';
  else if (key === 'ArrowLeft') key = 'Left';
  else if (key === 'ArrowRight') key = 'Right';
  // A bare modifier press (no real key) is not a combo — ignore it.
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null;
  // Letters/digits are uppercased to match the validator's accepted form.
  if (/^[a-zA-Z0-9]$/.test(key)) key = key.toUpperCase();
  return [...mods, key].join('+');
}

function checkHotkeyConflicts() {
  const inputs = [...document.querySelectorAll('input.hotkey-input')];
  const counts = new Map();
  for (const el of inputs) {
    const norm = el.value.trim().toLowerCase();
    if (norm) counts.set(norm, (counts.get(norm) || 0) + 1);
  }
  for (const el of inputs) {
    const norm = el.value.trim().toLowerCase();
    const dup = !!norm && (counts.get(norm) || 0) > 1;
    const badge = el.closest('.hotkey-wrap')?.querySelector('.conflict');
    if (badge) {
      badge.hidden = !dup;
      badge.textContent = dup ? t('快捷键冲突') : '';
    }
  }
}

document.querySelectorAll('input.hotkey-input').forEach((inp) => {
  inp.addEventListener('focus', () => {
    inp.dataset.prev = inp.value;
    inp.classList.add('recording');
  });
  inp.addEventListener('blur', () => {
    inp.classList.remove('recording');
  });
  inp.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (e.key === 'Escape') {
      inp.value = inp.dataset.prev ?? inp.value;
      inp.blur();
      return;
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      inp.value = '';
      inp.placeholder = t('未绑定（点击录入）');
      checkHotkeyConflicts();
      handleFormChange();
      inp.blur();
      return;
    }
    const acc = hotkeyStringFromEvent(e);
    if (!acc) return; // modifier-only: swallow, don't record
    inp.value = acc;
    checkHotkeyConflicts();
    handleFormChange();
    inp.blur();
  });
});

// Let the main process surface registration failures (e.g. a hotkey another
// program already owns) as a toast instead of failing silently.
if (settingsApi.onNotice) {
  settingsApi.onNotice(({ text }) => showToast(text));
}

loadSettings();
initFieldReset();
renderSourcesStatus();

// Wire the third-batch UI (presets already built in loadSettings; tools +
// local-lyric status are independent of the saved settings shape).
wireLyricTools();
refreshLocalLyricsStatus();
if (initialTab === 'sources') {
  prefillSearchFromNowPlaying();
}





// ===================== 2.0 shell: preview, search, offsets =====================
//
// Everything below is new in 2.0 and deliberately additive: it wires the new
// shell (collapsible preview rail, global search, absolute offset input, slider
// fill) without touching the save pipeline, which B2 replaces.

// --- preview rail ------------------------------------------------------------
(function initPreviewRail() {
  const body = document.body;
  const toggle = document.getElementById('preview-toggle');
  const collapse = document.getElementById('preview-collapse');
  const play = document.getElementById('preview-play');
  const frame = document.getElementById('preview-frame');
  const summary = document.getElementById('preview-summary');
  const bgBtns = [...document.querySelectorAll('[data-preview-bg]')];
  let playing = true;
  let previewBg = localStorage.getItem('floatlyrics.preview.bg') || 'dark';
  if (!['dark', 'light', 'aurora'].includes(previewBg)) previewBg = 'dark';

  const stored = localStorage.getItem('floatlyrics.preview.collapsed');
  if (stored === '1') body.classList.add('preview-collapsed');

  function post(msg) {
    try { frame?.contentWindow?.postMessage(msg, '*'); } catch { /* frame not ready */ }
  }

  function applyPreviewBg(bg) {
    previewBg = ['dark', 'light', 'aurora'].includes(bg) ? bg : 'dark';
    localStorage.setItem('floatlyrics.preview.bg', previewBg);
    bgBtns.forEach((b) => {
      const on = b.dataset.previewBg === previewBg;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    post({ type: 'floatlyrics:preview-bg', bg: previewBg });
  }

  function syncCollapsed() {
    const collapsed = body.classList.contains('preview-collapsed');
    localStorage.setItem('floatlyrics.preview.collapsed', collapsed ? '1' : '0');
    toggle?.setAttribute('aria-pressed', String(!collapsed));
    toggle?.setAttribute('title', t(collapsed ? '展开预览' : '折叠预览'));
    // The 2.0 rail has one button, not two: it used to only ever collapse, so
    // a collapsed rail could not be reopened at all without clearing storage.
    if (collapse) {
      collapse.setAttribute('aria-expanded', String(!collapsed));
      collapse.setAttribute('aria-label', t(collapsed ? '展开预览' : '折叠预览'));
    }
    // The preview stops its animation loop when it cannot be seen: a hidden
    // 60fps karaoke sweep is the one thing in here that can cost real frames.
    post({ type: 'floatlyrics:preview-active', active: !collapsed });
  }

  toggle?.addEventListener('click', () => {
    body.classList.toggle('preview-collapsed');
    syncCollapsed();
  });
  collapse?.addEventListener('click', () => {
    body.classList.toggle('preview-collapsed');
    syncCollapsed();
  });

  play?.addEventListener('click', () => {
    playing = !playing;
    play.textContent = playing ? t('暂停') : t('播放');
    post({ type: 'floatlyrics:preview-play', playing });
  });

  bgBtns.forEach((btn) => {
    btn.addEventListener('click', () => applyPreviewBg(btn.dataset.previewBg));
  });

  window.__flPreview = {
    syncState() {
      const collapsed = body.classList.contains('preview-collapsed');
      post({ type: 'floatlyrics:preview-bg', bg: previewBg });
      post({ type: 'floatlyrics:preview-active', active: !collapsed });
      post({ type: 'floatlyrics:preview-play', playing });
    },
    // Called from saveAll/populate: the one-line description under the stage.
    summarize(s) {
      if (!summary || !s || !s.appearance) return;
      const a = s.appearance;
      const n = a.visibleLines ?? 1;
      // Exact per-count keys exist for 1–4 lines ("1 line", "2 lines"); the
      // {n} form is the fallback above four.
      const lineKey = `${n} 行`;
      const lineLabel = t(lineKey);
      const parts = [
        `${a.fontSizePx ?? 24}px`,
        lineLabel === lineKey ? t('{n} 行', { n }) : lineLabel,
        t(a.alignH === 'left' ? '左对齐' : a.alignH === 'right' ? '右对齐' : '居中'),
      ];
      if (s.karaoke && s.karaoke.enabled === false) parts.push(t('逐字关'));
      if (a.showTranslation) parts.push(t('双语'));
      summary.textContent = parts.join(' · ');
    },
  };

  applyPreviewBg(previewBg);
  syncCollapsed();
  post({ type: 'floatlyrics:preview-play', playing: true });
})();

// --- global search -----------------------------------------------------------
(function initSearch() {
  const input = document.getElementById('settings-search');
  const pop = document.getElementById('search-results');
  if (!input || !pop) return;

  const TAB_LABEL = { appearance: '外观', lyrics: '歌词', sources: '来源', system: '系统' };
  let index = [];
  let cursor = -1;

  function buildIndex() {
    index = [];
    document.querySelectorAll('section.tab').forEach((tabEl) => {
      const tab = tabEl.dataset.tab;
      const tabLabel = t(TAB_LABEL[tab] || tab);
      let section = '';
      for (const node of tabEl.querySelectorAll('.section-head h2, .setting')) {
        if (node.tagName === 'H2') { section = node.textContent.trim(); continue; }
        const titleEl = node.querySelector('.setting-title');
        const title = titleEl ? titleEl.textContent.trim() : '';
        if (!title) continue;
        const control = node.querySelector('input[name], select[name], textarea[name], button[data-reset], input[id]');
        index.push({
          tab,
          tabLabel,
          section,
          title,
          target: control || node,
          row: node,
          // Ambiguous titles ("颜色") need a disambiguating alias.
          alias: `${section} ${title}`,
        });
      }
    });
  }

  function score(item, q) {
    const t = item.title.toLowerCase();
    const a = item.alias.toLowerCase();
    if (t === q) return 120;
    if (t.startsWith(q)) return 100;
    if (t.includes(q)) return 70;
    if (a.includes(q)) return 45;
    return 0;
  }

  function render(q) {
    const query = q.trim().toLowerCase();
    cursor = -1;
    if (!query) { pop.hidden = true; input.setAttribute('aria-expanded', 'false'); return; }
    const hits = index
      .map((item) => ({ item, s: score(item, query) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 8);
    pop.innerHTML = '';
    if (!hits.length) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = '没有匹配的设置';
      pop.appendChild(empty);
    } else {
      hits.forEach(({ item }, i) => {
        const row = document.createElement('div');
        row.className = 'search-item';
        row.setAttribute('role', 'option');
        row.dataset.index = String(i);
        row.innerHTML = `<strong></strong><span></span>`;
        row.querySelector('strong').textContent = item.title;
        row.querySelector('span').textContent = `${item.tabLabel}${item.section ? ' › ' + item.section : ''}`;
        row.addEventListener('mousedown', (e) => { e.preventDefault(); go(item); });
        pop.appendChild(row);
      });
    }
    pop.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    pop._hits = hits.map((h) => h.item);
  }

  function go(item) {
    pop.hidden = true;
    input.value = '';
    input.setAttribute('aria-expanded', 'false');
    const btn = document.querySelector(`.sidebar button[data-tab="${item.tab}"]`);
    if (btn) btn.click();
    requestAnimationFrame(() => {
      item.row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      item.row.classList.add('hit');
      setTimeout(() => item.row.classList.remove('hit'), 1200);
      const focusable = item.row.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button');
      focusable?.focus({ preventScroll: true });
      if (item.row.hasAttribute('data-unmet')) {
        showToast('这一项要先打开上面的开关');
      }
    });
  }

  input.addEventListener('focus', buildIndex);
  input.addEventListener('input', () => { if (!index.length) buildIndex(); render(input.value); });
  input.addEventListener('keydown', (e) => {
    const hits = pop._hits || [];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!hits.length) return;
      cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      pop.querySelectorAll('.search-item').forEach((el, i) => {
        el.setAttribute('aria-selected', String(i === cursor));
      });
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const pick = hits[cursor >= 0 ? cursor : 0];
      if (pick) go(pick);
      return;
    }
    if (e.key === 'Escape') { input.value = ''; pop.hidden = true; input.blur(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { pop.hidden = true; }, 120));

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
      return;
    }
    if (e.key === '/' && !typing) { e.preventDefault(); input.focus(); }
  });
})();

// --- absolute offset input ---------------------------------------------------
(function initOffsetInput() {
  const el = document.getElementById('global-offset-input');
  if (!el) return;
  let timer = 0;
  const commit = async () => {
    if (el.value.trim() === '') return;
    const n = Number(el.value);
    if (!Number.isFinite(n)) return;
    setSaveState('saving');
    try {
      const res = await settingsApi.set({ offsets: { globalMs: Math.round(n) } });
      lastSettings = res.settings || lastSettings;
      suppressApplyUntil = Date.now() + 400;
      const math = document.getElementById('current-global-math');
      if (math) math.textContent = String(lastSettings.offsets?.globalMs ?? 0);
      setSaveState('saved');
    } catch {
      setSaveState('error');
    }
  };
  el.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(commit, 250);
  });
  el.addEventListener('blur', () => { clearTimeout(timer); commit(); });
})();

// --- slider fill -------------------------------------------------------------
(function initRangeFill() {
  const paint = (el) => {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const v = Number(el.value || 0);
    const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--pct', `${pct}%`);
  };
  document.querySelectorAll('input[type="range"]').forEach((el) => {
    paint(el);
    el.addEventListener('input', () => paint(el));
  });
  // populate() rewrites values, so repaint whenever the panel is filled.
  window.__flPaintRanges = () => document.querySelectorAll('input[type="range"]').forEach(paint);
})();

// --- first-run wizard --------------------------------------------------------
// The <dialog> shipped with 2.0 was markup only: nothing opened it, nothing
// advanced it. Three steps, each ending in something the user can do right
// there, then it closes.
(function initWizard() {
  const dlg = document.getElementById('wizard');
  if (!dlg) return;
  const titleEl = document.getElementById('wizard-title');
  const copyEl = document.getElementById('wizard-copy');
  const slotEl = document.getElementById('wizard-slot');
  const dotsEl = document.getElementById('wizard-steps');
  const nextBtn = document.getElementById('wizard-next');
  const skipBtn = document.getElementById('wizard-skip');
  let step = 0;

  const STEPS = [
    {
      title: '先听见音乐',
      copy: '随便打开一个播放器放首歌，FloatLyrics 会自动读出歌名，不用填任何东西。',
      build(slot) {
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = '支持 Windows 能识别的任何播放器；识别不到时，下面的「来源」页可以手动搜索换源。';
        slot.appendChild(p);
        // The overlay ships locked (it sits over everything and should not eat
        // clicks), but a locked window cannot be dragged - say how to unlock
        // before the user concludes it is stuck.
        const lock = document.createElement('p');
        lock.className = 'hint';
        lock.textContent = '浮窗默认锁定。按 Ctrl+Alt+L 解锁后就能拖动。';
        slot.appendChild(lock);
      },
    },
    {
      title: '可选：装浏览器扩展',
      copy: 'YouTube Music 这类网页播放器，装上扩展能拿到页面里真正的时间轴，显示得更准。',
      build(slot) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-ghost';
        b.textContent = '打开扩展目录';
        b.addEventListener('click', () => { settingsApi.openExtension(); });
        slot.appendChild(b);
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = '不装也不影响基本使用，只是网页播放器会走系统识别。';
        slot.appendChild(p);
      },
    },
    {
      title: '调成你喜欢的样子',
      copy: '字号、颜色、对齐、逐字都在「外观」和「歌词」两页，右边随时能看到效果。',
      build(slot) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-ghost';
        b.textContent = '去看外观';
        b.addEventListener('click', () => {
          close();
          const btn = document.querySelector('.sidebar button[data-tab="appearance"]');
          if (btn) btn.click();
        });
        slot.appendChild(b);
      },
    },
  ];

  function render() {
    const s = STEPS[step];
    if (titleEl) titleEl.textContent = s.title;
    if (copyEl) copyEl.textContent = s.copy;
    if (nextBtn) nextBtn.textContent = step === STEPS.length - 1 ? '开始用' : '下一步';
    if (dotsEl) {
      dotsEl.textContent = '';
      STEPS.forEach((_, i) => {
        const dot = document.createElement('i');
        if (i <= step) dot.className = 'on';
        dotsEl.appendChild(dot);
      });
    }
    if (slotEl) {
      slotEl.textContent = '';
      s.build(slotEl);
    }
  }

  function open() {
    step = 0;
    render();
    if (!dlg.open) dlg.showModal();
  }
  function close() {
    if (dlg.open) dlg.close();
  }

  nextBtn?.addEventListener('click', () => {
    if (step < STEPS.length - 1) { step += 1; render(); return; }
    close();
  });
  skipBtn?.addEventListener('click', close);
  // Clicking the backdrop (the dialog element itself, not its body) closes it.
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });

  window.__flWizard = { open, close, go: (i) => { step = Math.max(0, Math.min(STEPS.length - 1, i)); render(); } };

  // First run deep-links to settings.html#guide (main opens it once, guarded by
  // the 'onboarded' marker). That used to land on a static three-line strip;
  // it now opens the wizard, and "重新播放向导" reopens it later.
  if (location.hash === '#guide') setTimeout(() => { if (!dlg.open) open(); }, 450);
})();
