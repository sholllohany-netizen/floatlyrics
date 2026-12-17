/**
 * i18n.js — the interface language layer.
 *
 * WHY THE CHINESE STRING IS THE KEY
 * ---------------------------------
 * Translating a UI normally means inventing a key for every string
 * (`settings.appearance.fontSize.label`) and rewriting every call site to use
 * it. That is a large, risky diff: each rewritten string is a chance to drop
 * one, and this panel's wiring is asserted by static tests that look for the
 * Chinese literals themselves (`assert.match(js, /纯音乐/)`,
 * `assert.match(index, /这些快捷键被别的程序占用了/)`).
 *
 * So the source string IS the key. Nothing is renamed, the tests keep matching,
 * and an untranslated string degrades to exactly today's behaviour — the
 * Chinese text stays on screen. A missing entry is a missing translation, never
 * a broken screen or a raw key like `settings.appearance.fontSize.label`.
 *
 * WHY THE DOM IS WALKED INSTEAD OF TAGGING EVERY ELEMENT
 * -----------------------------------------------------
 * The settings panel has ~240 strings in HTML. Adding `data-i18n="…"` to each
 * would be a 240-line diff across a file whose structure other tests assert.
 * Instead a text-node walk replaces any node whose whole (whitespace-normalised)
 * value matches a catalogue key. Exact whole-node matching is what makes this
 * safe: a node is either a known string or it is left alone.
 *
 * The walk is idempotent by construction — after translation the node holds
 * English, which matches no Chinese key, so a second pass is a no-op. That is
 * what lets a MutationObserver re-run it over dynamically rendered content
 * without looping.
 *
 * Isomorphic on purpose: the same module is imported by the main process (ESM)
 * and by a module script inside the settings page. Anything DOM-shaped is
 * guarded on `typeof document`.
 */

export const LOCALES = ['zh', 'en'];
export const LANGUAGE_CHOICES = ['auto', 'zh', 'en'];

/**
 * Map any BCP-47 tag to one of our locales.
 * Chinese variants (zh-CN, zh-TW, zh-Hans…) all read Simplified here.
 */
export function normalizeLocale(tag) {
  const s = String(tag || '').toLowerCase();
  if (s.startsWith('zh')) return 'zh';
  if (s.startsWith('en')) return 'en';
  return null;
}

/**
 * Which locale to actually use.
 * `choice` is the user's setting: 'auto' follows the system.
 */
export function resolveLocale(choice, systemTag) {
  if (choice === 'zh' || choice === 'en') return choice;
  return normalizeLocale(systemTag) || 'en';
}

/* ------------------------------------------------------------- catalogue */

export const MESSAGES = {
  en: {
    /* ---------------------------------------------------- window / chrome */
    'FloatLyrics 设置': 'FloatLyrics Settings',

    /* --------------------------------------------------------- navigation */
    '设置': 'Settings',
    '快速开始': 'Quick start',
    '外观': 'Appearance',
    '歌词源': 'Lyric sources',
    '行为': 'Behavior',
    '校准': 'Calibration',

    /* -------------------------------------------------------- quick start */
    '播放音乐': 'Play some music',
    '检测中…': 'Detecting…',
    '打开扩展文件夹': 'Open extension folder',
    '直接': 'Just',

    /* ---------------------------------------------------------- appearance */
    '自定义': 'Custom',
    '文字': 'Text',
    '字号': 'Font size',
    '字体': 'Font family',
    '字重': 'Font weight',
    '可见行数': 'Visible lines',
    '行距': 'Line spacing',
    '颜色': 'Colours',
    '描边': 'Outline',
    '宽度': 'Width',
    '发光': 'Glow',
    '半径': 'Radius',
    '透明度': 'Opacity',
    '歌词透明度': 'Lyric opacity',
    '背景浓度': 'Plate opacity',
    '圆角': 'Corner radius',
    '左右留白': 'Side padding',
    '水平对齐': 'Horizontal align',
    '左': 'Left',
    '中': 'Center',
    '右': 'Right',
    '垂直位置': 'Vertical position',
    '上': 'Top',
    '下': 'Bottom',
    '最大宽度': 'Max width',
    '换行淡入': 'Line transition',
    '显示译文行': 'Show translation line',
    '译文缩放': 'Translation scale',
    '恢复默认': 'Restore defaults',

    /* ------------------------------------------------------------- karaoke */
    '逐字填色': 'Per-character fill',
    '填色': 'Fill',
    '行级进度条': 'Line-level progress',

    /* ------------------------------------------------------------- sources */
    '没有检测到正在播放的音乐': 'No music detected',
    '放首歌试试': 'Try playing a song',
    '网易云音乐': 'NetEase Cloud Music',
    'QQ 音乐': 'QQ Music',
    '一键修复网易云同步': 'One-click NetEase sync fix',
    '来源状态': 'Source status',
    '最近动态': 'Recent activity',
    '还没有活动记录': 'No activity yet',
    '手动搜索换源': 'Search manually',
    '歌名': 'Title',
    '歌手': 'Artist',
    '搜索': 'Search',
    '当前这首': 'the current song',
    '优先于五源': 'priority over all five sources',
    '应用到当前歌曲': 'Apply to current song',

    /* ------------------------------------------------------------ behavior */
    '启动': 'Startup',
    '界面语言': 'Interface language',
    '跟随系统': 'Follow system',
    '简体中文': '简体中文',
    '开机自启动': 'Start with Windows',
    '显示与隐藏': 'Showing & hiding',
    '全屏时自动隐藏': 'Hide in fullscreen',
    '暂停时隐藏': 'Hide when paused',
    '歌曲信息卡': 'Track info card',
    '样式预览': 'Style preview',
    '优先识别的应用': 'Preferred apps',

    /* ----------------------------------------------------------- shortcuts */
    '快捷键': 'Shortcuts',
    '锁定歌词': 'Lock lyrics',
    '显示 / 隐藏歌词': 'Show / hide lyrics',
    '打开设置': 'Open settings',
    '校准 +500ms': 'Nudge +500ms',

    /* --------------------------------------------------------- calibration */
    '全局偏移': 'Global offset',
    '提前 500ms': 'Earlier 500ms',
    '推迟 500ms': 'Later 500ms',
    '这首歌单独微调': 'Per-song adjustment',

    /* ------------------------------------------------------ cache & about */
    '缓存': 'Cache',
    '首': 'songs',
    '关于': 'About',
    '版本': 'Version',
    '平台': 'Platform',
    '数据目录': 'Data folder',
    '缓存目录': 'Cache folder',
    '维护': 'Maintenance',
    '复制诊断信息': 'Copy diagnostics',
    '清空全部缓存': 'Clear the whole cache',
    '恢复全部默认设置': 'Restore all default settings',

    /* ------------------------------------------------ attributes / a11y */
    '上移': 'Move up',
    '下移': 'Move down',
    '拖动移动位置': 'Drag to move',
    'FloatLyrics 悬浮歌词': 'FloatLyrics overlay lyrics',
    '歌词控制': 'Lyric controls',
    '播放或暂停': 'Play or pause',
    '播放 / 暂停': 'Play / pause',

    /* --------------------------------------------------- overlay statuses */
    '未找到匹配的歌词': 'No matching lyrics found',
    '网络不可用，稍后重试': 'Network unavailable, try again later',
    '暂无歌词': 'No lyrics yet',
    '暂无播放音乐': 'Nothing playing',
    '纯音乐': 'Instrumental',
    '纯音乐，请欣赏': 'Instrumental — nothing to sing',
    '加载歌词中': 'Loading lyrics',
    'FloatLyrics · 演示模式': 'FloatLyrics · demo mode',
    '未知歌手': 'Unknown artist',
    '已暂停': 'Paused',
    // One entry serves both surfaces: the overlay's status line and the
    // diagnostics section header. 'Now playing' reads correctly as either.
    '正在播放': 'Now playing',
    '放首歌试试 — 支持任何播放器': 'Try playing a song — any player works',

    /* --------------------------------------------------------- tray menu */
    '锁定悬浮窗（点击穿透）': 'Lock overlay (click-through)',
    '显示悬浮窗': 'Show overlay',
    '演示模式（假歌词调样式）': 'Demo mode (fake lyrics for styling)',
    '下一首': 'Next',
    '设置…': 'Settings…',
    '重新居中': 'Re-center',
    '正在修复网易云同步…': 'Fixing NetEase sync…',
    '修复网易云歌词同步': 'Fix NetEase lyric sync',
    '退出 FloatLyrics': 'Quit FloatLyrics',

    /* ------------------------------------------------ settings.js messages */
    '未知错误': 'unknown error',
    '五源都没搜到这首歌，可以试试下面的本地歌词导入。':
      'None of the five sources found this song. Try importing a local lyric below.',
    '当前在用': 'In use now',
    '已采纳': 'Adopted',
    '纯逐字': 'Per-character only',
    '逐行': 'Line-level',
    '无歌词': 'No lyrics',
    '使用这一条': 'Use this one',
    '请先填写歌名': 'Enter a title first',
    '搜索中…': 'Searching…',
    '请先搜索再换源': 'Search before switching sources',
    '换源未成功，可换一条再试': 'Switching failed — try another result',
    '无法读取本地歌词状态': 'Could not read the local lyric status',
    '当前歌曲没有本地歌词（可贴入 .lrc 后点「应用到当前歌曲」）':
      'This song has no local lyric. Paste an .lrc and click Apply to current song.',
    '当前歌曲': 'current song',
    '正在生效': 'in use',
    '请先粘贴或拖入 .lrc 文本': 'Paste or drop some .lrc text first',
    '已应用到当前歌曲（优先于五源）': 'Applied to the current song (overrides all five sources)',
    '已清除当前歌曲的本地歌词': 'Cleared the local lyric for the current song',
    '读取文件失败': 'Could not read the file',
    '已打开扩展目录，请在浏览器扩展页加载它':
      'Opened the extension folder — load it from the browser\u2019s extensions page',
    '确定清空全部歌词缓存？': 'Clear the entire lyric cache?',
    '修复正在进行中…': 'A fix is already running…',
    '暂无播放信息': 'No playback information',
    '逐字': 'per-character',
    '逐字行': 'per-character lines',
    '这首歌没有填词': 'This track has no lyrics',
    '这首歌没有逐字时间轴': 'no per-character timeline for this song',
    '秒后自动重试': 's until automatic retry',
    '拒绝响应': 'refused',
    '查询失败': 'lookup failed',
    '仍在查询': 'still querying',
    '无逐字数据': 'no per-character data',
    '已启用': 'on',
    '已关闭': 'off',
    '正在使用': 'In use',
    '全部': 'all',
    '恢复全部默认设置？歌词校准与窗口位置会保留。':
      'Restore all default settings? Lyric calibration and window position are kept.',
    '恢复默认失败': 'Could not restore defaults',
    '无法获取诊断信息': 'Could not get diagnostics',
    '已复制诊断信息': 'Diagnostics copied',
    '复制失败，请手动选择文本': 'Copy failed — please select the text manually',

    /* ------------------------------------------- main-process notices */
    '这些快捷键被别的程序占用了：{list}': 'These shortcuts are taken by another program: {list}',
    '已改用「{src}」的歌词': 'Switched to the lyrics from \u201c{src}\u201d',
    '已应用本地歌词': 'Local lyric applied',
    '已移除本地歌词': 'Local lyric removed',

    /* ------------------------------------------- NetEase fix pipeline */
    '检测网易云': 'Detecting NetEase',
    '下载 BetterNCM 组件': 'Downloading the BetterNCM component',
    '下载 InfLink-rs 插件': 'Downloading the InfLink-rs plugin',
    '安装 InfLink-rs 插件': 'Installing the InfLink-rs plugin',
    '写入网易云安装目录': 'Writing into the NetEase install directory',
    '下载不完整或缺失（可能被网络拦截），请重试':
      'The download was incomplete or missing — possibly blocked by the network. Try again.',
    '下载超时，请检查网络后重试': 'The download timed out. Check your network and try again.',
    '无法连接下载源（直连 GitHub 在国内常被阻断），请重试或开启代理':
      'Could not reach the download source (GitHub is often blocked on mainland connections). Try again, or use a proxy.',
    '管理员权限复制未成功：可能你取消了 Windows 授权，或文件被网易云占用':
      'The elevated copy did not succeed — you may have cancelled the Windows prompt, or NetEase is holding the file.',
    '文件被占用或没有权限——请先完全退出网易云音乐，再重试':
      'The file is in use or access was denied. Fully quit NetEase Cloud Music first, then try again.',
    '没有找到网易云（可能未安装或不在常见安装位置）':
      'NetEase was not found — it may not be installed, or not in a usual location.',

    /* --------------------------------------- main-process dialogs */
    '没有在这台电脑上找到网易云音乐。': 'NetEase Cloud Music was not found on this computer.',
    '你安装的是微软商店版网易云，无法自动修复。请从 music.163.com 下载桌面版。':
      'You have the Microsoft Store build of NetEase, which cannot be patched automatically. Please download the desktop build from music.163.com.',
    '网易云歌词需要一次修复': 'NetEase lyrics need a one-time fix',
    '网易云歌词同步已生效': 'NetEase lyric sync is now active',
    '检测到网易云现在会报告播放进度，歌词将精确跟随。':
      'NetEase is now reporting playback progress, so the lyrics will track precisely.',
    '网易云歌词修复似乎还没生效': 'The NetEase lyric fix does not seem to have taken effect',
    '如果网易云还开着，先完全退出再打开；若仍无效，打开网易云插件里的 InfLink 设置，确认「SMTC」已开启。':
      'If NetEase is still open, fully quit it and reopen. If that does not help, open the InfLink settings in the NetEase plugin and make sure SMTC is enabled.',
    '正在下载修复组件…': 'Downloading the fix components…',
    'BetterNCM + InfLink-rs，约 3MB': 'BetterNCM + InfLink-rs, about 3MB',
    '暂不': 'Not now',
    '立即修复': 'Fix now',
    '不再提示': 'Do not ask again',
    '修复完成，还差两步': 'Fix applied — two steps left',
    '修复未完成': 'The fix did not complete',
    '没能自动退出网易云音乐。请手动完全退出它（包括右下角托盘图标），再从托盘菜单重试。':
      'Could not quit NetEase Cloud Music automatically. Please quit it fully by hand, including the tray icon, then retry from the tray menu.',
    '部分步骤未成功。': 'Some steps did not succeed.',

    /* -------------------------------------------------- diagnostics pack */
    '歌词判定': 'Lyric verdict',
    '没有检测到音乐': 'No music detected',
    '还没有判定': 'No verdict yet',
    '未找到': 'Not found',
    '浏览器扩展': 'Browser extension',
    '已连接': 'connected',
    '未连接（走系统识别）': 'not connected (using system detection)',
    '来源开关': 'Source toggles',
    '来源优先级': 'Source priority',
    '偏移': 'Offset',
    '全局': 'global',
    '本曲': 'this song',
    '本地歌词': 'Local lyric',
    '有': 'yes',
    '无': 'no',
    '卡拉OK': 'Karaoke',
    '热键': 'Hotkeys',
    '最近事件': 'Recent events',
    '时间': 'Time',
    '诊断包': 'Diagnostic pack',

    /* ------------------------------------------------ overlay controls
       Shown briefly in the overlay's OSD line, so they have to read well on
       their own — there is no surrounding sentence to lean on. */
    '上一首': 'Previous',
    '浮窗崩溃，正在自动恢复': 'Overlay crashed - restoring',
    '浮窗连续崩溃，已停止自动恢复。可重启 FloatLyrics。': 'The overlay keeps crashing, so automatic recovery stopped. Restart FloatLyrics.',
    '已隐藏': 'Hidden',
    '已显示': 'Shown',
    '已锁定': 'Locked',
    '已解锁': 'Unlocked',
    '已锁定（点击穿透）': 'Locked (click-through)',
    '已进入演示': 'Demo mode on',
    '已退出演示': 'Demo mode off',
    '已暂停 / 播放': 'Paused / playing',
    '歌词提前': 'Lyrics earlier',
    '歌词延后': 'Lyrics later',
    '等待 YouTube Music 播放': 'Waiting for YouTube Music to play',
    '等待播放音乐': 'Waiting for music',

    /* -------------------------------------------- source names, short form
       These label rows inside the activity log and the source board, where they
       land in the middle of an otherwise-translated sentence — 'Source NetEase
       · 3 lines'. The long forms ('网易云音乐', '汽水音乐（抖音）') are separate
       keys, because they head the toggle cards rather than sitting in a row. */
    '网易云': 'NetEase',
    '酷狗': 'Kugou',
    '汽水音乐': 'Qishui',
    '网易云逐字': 'NetEase per-char',
    'QQ 音乐逐字': 'QQ Music per-char',
    '酷狗逐字': 'Kugou per-char',
    '汽水逐字': 'Qishui per-char',

    /* ------------------------------------------------------ reject reasons
       REJECT_REASON in settings.js. Rendered as the tail of a verdict line, so
       each reads as an explanation rather than a label. */
    '各来源都没找到匹配的歌词': 'No source had a matching lyric',
    '网络暂时不可用，稍后自动重试': 'Network unavailable — will retry shortly',
    '匹配到的歌词是空的': 'The matched lyric was empty',
    '刚才请求失败，正在等待重试': 'The last request failed; waiting before retrying',

    /* --------------------------------------------------- connection state */
    '已连接，同步更精准': 'Connected — sync is more precise',
    '未连接（不影响基本使用）': 'Not connected (works fine without it)',

    /* --------------------------------------- reset confirmations, per scope
       The panel composes these as `已恢复${scope}默认`. A placeholder could not
       translate the scope word, because 外观/快捷键 are keys of their own and a
       pattern match cannot re-enter the catalogue — so each scope gets its own
       complete entry. Four scopes, four strings, no nesting. */

    /* ----------------------------------------- activity-log row type labels
       The bold left-hand tag on each row of 最近动态. Kept short: they sit in a
       fixed-width column. Bare 歌词 is deliberately absent — it is a plausible
       lyric line, and the overlay's track subtree is opt-out anyway, so adding
       it would buy one log label at the cost of a rule nobody can remember. */
    '识别': 'Detect',
    '忽略': 'Ignore',
    '纠偏': 'Correct',
    '说明': 'Note',

    /* -------------------------------------- overlay right-click menu items */
    '解锁歌词（可拖动）': 'Unlock lyrics (draggable)',
    '锁定歌词（鼠标穿透）': 'Lock lyrics (click-through)',
    '歌词提前 500ms': 'Lyrics 500ms earlier',
    '歌词推迟 500ms': 'Lyrics 500ms later',
    '重新识别这首歌': 'Look this song up again',

    /* ------------------------------------------------ NetEase dialog pieces
       Assembled in the main process with `+`, so the whole message never exists
       as a literal and cannot be looked up as one key. Each fragment is
       translated before the join (see `say` in index.js). */
    '检测到网易云音乐正在运行，点「立即修复」会先自动退出它。\n\n':
      'NetEase Cloud Music is running; it will be closed automatically first.\n\n',
    '检测到网易云音乐不会向系统报告播放进度，歌词只能靠估算，拖动进度条或暂停后会错位。\n\n':
      'NetEase does not report playback position to the system, so the lyrics can only be estimated — they will drift after you seek or pause.\n\n',
    '点击「立即修复」将自动完成（约几秒）：\n':
      'Click Fix now and it will be done automatically (a few seconds):\n',
    '1. 下载两个小工具（BetterNCM 1.3.4 和 InfLink-rs 3.2.11，GitHub 直连失败会自动改用镜像）\n':
      '1. Download two small components (BetterNCM 1.3.4 and InfLink-rs 3.2.11; a mirror is used automatically if GitHub is unreachable)\n',
    '2. 写入：\n': '2. Write:\n',
    '3. 重启网易云音乐\n\n': '3. Restart NetEase Cloud Music\n\n',
    '过程中可能弹出一次 Windows 管理员授权（写入安装目录需要），请点「是」。':
      'Windows may ask for administrator permission once, because writing into the install directory needs it. Click Yes.',
    '已自动安装 BetterNCM + InfLink-rs。\n\n':
      'BetterNCM + InfLink-rs were installed automatically.\n\n',
    '请现在：\n': 'Now:\n',
    '1. 重新打开网易云音乐（刚才已自动退出）\n':
      '1. Reopen NetEase Cloud Music (it was closed automatically)\n',
    '1. 完全退出网易云音乐（包括右下角托盘图标），再重新打开\n':
      '1. Quit NetEase Cloud Music completely, including its tray icon, then reopen it\n',
    '2. 如果歌词仍不滚动：点网易云右上角插件图标 → InfLink 设置 → 打开「SMTC」\n\n':
      '2. If the lyrics still do not scroll: open the NetEase plugin icon at the top right → InfLink settings → turn on SMTC\n\n',
    '完成后 FloatLyrics 会自动检测并通知你同步已生效。':
      'FloatLyrics will detect it automatically and let you know when the sync takes effect.',
    '网易云不向系统报告播放进度，歌词只能估算。点击立即自动修复（约几秒）。':
      'NetEase does not report playback position, so the lyrics can only be estimated. Click to fix it automatically — it takes a few seconds.',

    /* ---------------------------------------- composed panel copy, per shape
       These are built from template literals whose interpolated parts are
       themselves Chinese (a source name, a saved-at time), so a single key with
       one placeholder cannot express them: the placeholder value would come out
       untranslated inside an English sentence, and — worse — two placeholders
       of the same name would collide. Each real shape gets its own key, and the
       pattern matcher's longest-literal-first order picks the most specific
       one, which is what lets the four local-lyric variants coexist. */
    '（这首歌没有逐字时间轴）': '(no per-character timeline for this song)',
    '行级': 'Line-level',
    '行级来源 · 无逐字': 'Line-level source · no per-character',
    '未查询': 'Not queried',
    '逐字：未匹配到（各逐字源都没有这首的逐字数据）':
      'Per-character: no match (no source had a per-character timeline for this song)',
    '纯逐字成词': 'Per-character only',
    '歌词：': 'Lyrics: ',
    '纯音乐占位：': 'Instrumental placeholder: ',
    '还没听到音乐（放首歌试试）': 'Nothing playing yet (try a song)',
    '未知原因': 'Unknown reason',

    /* ----------------------------------------- activity-log detail sentences
       The last group that used to stay Chinese. Like the rest, they are
       translated by shape rather than by call site, so the log reads in one
       language end to end. Each key is copied verbatim from its template in
       settings.js — including the straight quotes around 无歌词, which are
       ASCII in the source and therefore part of the match. */
    '各逐字源的时间轴都对不上这版歌词，弃用':
      'No per-character timeline matches this recording; per-character fill is off',

    /* ------------------------------------------------------- 2.0 settings shell
       The four pages, the preview rail, the save indicator and the wizard were
       added in 2.0 with Chinese literals only; switching to English left the
       whole chrome in Chinese. */
    '歌词': 'Lyrics',
    '来源': 'Sources',
    '系统': 'System',
    '实时预览': 'Live preview',
    '折叠预览': 'Collapse preview',
    '展开预览': 'Expand preview',
    '搜索设置': 'Search settings',
    '搜索设置（Ctrl K）': 'Search settings (Ctrl K)',
    '没有匹配的设置': 'No matching setting',
    '已保存': 'Saved',
    '正在保存…': 'Saving…',
    '保存失败': 'Save failed',
    '保存失败，改动没有写入': 'Save failed; nothing was written',
    '已撤销上一步': 'Undid the last change',
    '恢复这一项的默认值': 'Reset this setting',
    '已恢复这一项的默认值': 'Reset to the default',
    '刷新': 'Refresh',
    '复制': 'Copy',
    '原始日志': 'Raw log',
    '已刷新来源状态': 'Source status refreshed',
    '缓存统计已刷新': 'Cache stats refreshed',
    '已复制最近动态': 'Recent activity copied',
    '还没有可复制的日志': 'Nothing to copy yet',
    '复制失败，请手动选中': 'Copy failed — select the text manually',
    '读取日志失败': 'Could not read the log',
    '（这次启动还没有日志）': '(no log entries this session)',

    /* ------------------------------------------------------------- wizard */
    '先听见音乐': 'Hear some music first',
    '随便打开一个播放器放首歌，FloatLyrics 会自动读出歌名，不用填任何东西。':
      'Open any player and start a song. FloatLyrics works out the title on its own — nothing to fill in.',
    '支持 Windows 能识别的任何播放器；识别不到时，下面的「来源」页可以手动搜索换源。':
      'Any player Windows can see works. If detection fails, the Sources page can search and switch by hand.',
    '可选：装浏览器扩展': 'Optional: install the browser extension',
    'YouTube Music 这类网页播放器，装上扩展能拿到页面里真正的时间轴，显示得更准。':
      'For web players like YouTube Music, the extension reads the page\u2019s own clock, so the lyrics track tighter.',
    '打开扩展目录': 'Open extension folder',
    '不装也不影响基本使用，只是网页播放器会走系统识别。':
      'It works without the extension; web players simply fall back to system detection.',
    '浮窗默认锁定。按 Ctrl+Alt+L 解锁后就能拖动。':
      'The overlay starts locked. Press Ctrl+Alt+L to unlock it before dragging.',
    '调成你喜欢的样子': 'Make it look the way you like',
    '字号、颜色、对齐、逐字都在「外观」和「歌词」两页，右边随时能看到效果。':
      'Size, colour, alignment and per-character fill live under Appearance and Lyrics; the preview on the right updates as you go.',
    '去看外观': 'Open Appearance',
    '下一步': 'Next',
    '开始用': 'Start using it',
    '跳过': 'Skip',

    /* --------------------------------------------- 2.0 page copy (static HTML)
       The rewrite reworded most of the panel's descriptions, so the translations
       that existed for the old wording no longer matched and the English page
       fell back to Chinese line by line. Keys are copied from settings.html
       verbatim, punctuation included. */
    '预设': 'Presets',
    '细': 'Thin',
    '常规': 'Regular',
    '中等': 'Medium',
    '半粗': 'Semi-bold',
    '粗': 'Bold',
    '特粗': 'Extra-bold',
    '极粗': 'Black',
    '1 行': '1 line',
    '2 行': '2 lines',
    '3 行': '3 lines',
    '4 行': '4 lines',
    '颜色跟随封面': 'Colour follows the artwork',
    '当前行': 'Current line',
    '下一行': 'Next line',
    '效果': 'Effects',
    '描边颜色': 'Outline colour',
    '描边宽度': 'Outline width',
    '光晕颜色': 'Glow colour',
    '光晕半径': 'Glow radius',
    '底与透明度': 'Background & opacity',
    '胶囊底': 'Pill background',
    '底色': 'Background colour',
    '布局': 'Layout',
    '外观恢复默认': 'Reset appearance',
    '开启逐字': 'Per-character fill',
    '边缘柔和度': 'Fill softness',
    '双语': 'Bilingual',
    '夜空中最亮的星': 'The brightest star in the night sky',
    '时间校准': 'Timing',
    '直接输入': 'Type a value',
    '归零': 'Reset to zero',
    '歌词设置恢复默认': 'Reset lyrics settings',
    '未在播放': 'Nothing playing',
    '打开任意播放器即可': 'Just open any player',
    '扩展未连接': 'Extension not connected',
    '还没有查过': 'Not queried yet',
    '开关与顺序': 'Switches & order',
    '行级 + 逐字': 'Line + per-character',
    '进程名': 'Process name',
    '把 .lrc 文件拖到这里，或粘贴到下面': 'Drop an .lrc file here, or paste below',
    '应用': 'Apply',
    '清除': 'Clear',
    '重新播放向导': 'Replay the guide',
    '启动时不显示': 'Start hidden',
    '锁定位置': 'Lock position',
    '记住每个程序的位置': 'Remember the position per app',
    '浮动提示': 'Toasts',
    '显示信息卡': 'Info card',
    '换歌时弹一下': 'Briefly shows when the track changes',
    '锁定 / 解锁': 'Lock / unlock',
    '显示 / 隐藏': 'Show / hide',
    '校准 −500ms': 'Nudge \u2212500ms',
    '已找到': 'Found',
    '判定没有': 'No lyrics',
    '占用': 'In use',
    '清空「没有」记录': 'Clear “no lyrics” records',
    '修复网易云同步': 'Fix NetEase sync',
    '暂停': 'Pause',
    '随便打开一个播放器放首歌，FloatLyrics 会自动读出歌名。':
      'Open any player and start a song; FloatLyrics reads the title on its own.',
    '居中': 'Centred',
    '左对齐': 'Left',
    '右对齐': 'Right',
    '{n} 行': '{n} line(s)',
    '播放': 'Play',
    '逐字关': 'Per-character off',

    /* ------------------------------------------------- preset cards (data) */
    '极简白': 'Pure white',
    '只有白字，关掉描边和光晕': 'White text only — no outline, no glow',
    '描边': 'Outlined',
    '粗描边压住任何底图': 'A thick outline that holds up over any artwork',
    '暖光': 'Warm glow',
    '香槟色填充，像灯不像漆': 'Champagne fill — a lamp, not paint',
    '半透明胶囊': 'Translucent pill',
    '带底色的胶囊，压长句换行': 'A tinted pill that keeps long lines readable',

    /* ------------------------------------------------ remaining aria/placeholders */
    '设置分区': 'Settings sections',
    '全局偏移毫秒': 'Global offset in milliseconds',
    '歌手（可空）': 'Artist (optional)',
    '歌词预览': 'Lyric preview',
    '优先级 {n}': 'Priority {n}',
    '实时源': 'Live sources',
    '详情 ›': 'Details ›',
    '冷却 {t}': 'Cooling {t}',
    '最近动态已刷新': 'Recent activity refreshed',
    '已经是自定义': 'Already custom',
    '已恢复外观默认': 'Appearance defaults restored',
    '已恢复歌词默认': 'Lyrics defaults restored',
    '已恢复卡拉OK默认': 'Karaoke defaults restored',
    '已恢复来源默认': 'Source defaults restored',
    '已恢复行为默认': 'Behavior defaults restored',
    '已恢复快捷键默认': 'Shortcut defaults restored',
    '已恢复全部默认': 'All defaults restored',
    '已套用「{name}」': 'Applied “{name}”',
    '套用预设失败：{err}': 'Failed to apply preset: {err}',
    '已清理 {n} 条负缓存': 'Cleared {n} negative cache entries',
    '已清空 {n} 条缓存': 'Cleared {n} cache entries',
    '这一项要先打开上面的开关': 'Turn on the switch above first',
    '快捷键冲突': 'Shortcut conflict',
    '未绑定（点击录入）': 'Unbound (click to set)',
    '深色': 'Dark',
    '浅色': 'Light',
    '极光': 'Aurora',
    '背景': 'Backdrop',
    '点击或将 .lrc 文件拖到这里，或粘贴到下面': 'Click or drop an .lrc file here, or paste below',
    '已读入 {name}': 'Loaded {name}',
    '歌词偏移 {offset}': 'Lyric offset {offset}',
    '检查更新': 'Check for updates',
    '匿名在线统计': 'Anonymous active counter',
    '当前已是最新版本 v{ver}': 'Already up to date (v{ver})',
    '检查更新失败：{err}': 'Update check failed: {err}',
    '发现新版本 v{ver}（当前 v{cur}），是否前往下载页面？': 'New version v{ver} is available (current: v{cur}). Open the download page?',
    '发现 FloatLyrics 新版本 v{ver}，可在「设置 → 系统 → 关于」前往下载。': 'FloatLyrics v{ver} is available. Open Settings → System → About to download.',
    '微软商店版不包含第三方客户端组件写入功能。网易云桌面版将自动使用本地时间估算同步歌词，或在网页版搭配浏览器扩展使用。': 'The Microsoft Store edition does not modify third-party player files. NetEase CloudMusic will use built-in local timing estimation, or pair the web player with the bundled browser extension.',
  },
};

/* ------------------------------------------------------------ translator */

let current = 'zh';
let systemTagResolved = 'en';

export function setLocale(locale) {
  current = normalizeLocale(locale) || 'zh';
  return current;
}

export function getLocale() {
  return current;
}

const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

/**
 * Lookup index: normalised key -> value, built once per locale.
 *
 * It exists because of a mismatch that silently killed every multi-line entry.
 * Lookups normalise the incoming text (`norm`, which collapses every whitespace
 * run to a single space), but the catalogue stores keys verbatim — so a key
 * written across two source lines (`以下步骤未成功：\n{detail}\n\n…`) could
 * never be equal to the normalised text being looked up, and the entry was
 * dead: the Chinese stayed on screen with no error anywhere.
 *
 * Normalising the KEYS once closes that gap. First key wins, which is only ever
 * relevant for entries that differ solely in line breaks — and for those, one
 * translation is the right answer either way.
 */
const TABLE_CACHE = new Map();

function tableFor(locale) {
  let table = TABLE_CACHE.get(locale);
  if (table) return table;
  const src = MESSAGES[locale];
  table = Object.create(null);
  if (src) {
    for (const [k, v] of Object.entries(src)) {
      const nk = norm(k);
      if (!(nk in table)) table[nk] = v;
    }
  }
  TABLE_CACHE.set(locale, table);
  return table;
}

/**
 * Translate `text`.
 * Falls back to the input unchanged, which is what makes a missing catalogue
 * entry harmless rather than fatal.
 * Placeholders are `{name}`.
 *
 * Interpolation runs for EVERY locale, including zh. The zh branch used to
 * return early - "the key IS the Chinese" - which skipped the substitution and
 * printed the raw pattern: the hotkey notice reached the screen as
 * 「这些快捷键被别的程序占用了：{list}」. The Chinese text and its placeholder
 * filling are two separate jobs; only the first one is skipped for zh.
 */
export function t(text, params) {
  let out = text;
  if (current !== 'zh') {
    const found = tableFor(current)[norm(text)];
    if (found !== undefined) out = found;
  }
  // `typeof` guard, not a truthiness test: a call with no text at all (`t(null)`
  // from an optional field) must pass through unchanged rather than throw on
  // `.replace`. Untranslated text is never a fatal condition in this layer.
  if (params && typeof out === 'string') {
    out = out.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  }
  return out;
}

/** Does a translation exist for this exact string? */
export function has(text) {
  if (current === 'zh') return false;
  return norm(text) in tableFor(current);
}

/* ------------------------------------------------- interpolation patterns */

/**
 * Why this exists
 * ---------------
 * A large share of the panel's wording is assembled at runtime from a template
 * literal: `搜索到 ${n} 个候选：${title}`. By the time that reaches the DOM the
 * interpolated values are baked in, so the text node reads
 * `搜索到 3 个候选：夜的第七章` — which equals no catalogue key, and whole-node
 * matching therefore leaves it Chinese.
 *
 * The alternative would be to rewrite every one of those ~60 call sites as
 * `t('搜索到 {n} 个候选：{title}', { n, title })`. That is a wide, risky diff
 * across a file whose strings static tests assert on, and it only covers the
 * call sites someone remembered to convert.
 *
 * Instead the catalogue key keeps its placeholders and is compiled once into an
 * anchored, lazy regex. Any runtime sentence that matches a key's shape is
 * traced back to that key and re-rendered in the target language, so every
 * interpolated string is covered by construction — including ones added later,
 * as long as their key is written with a `{placeholder}`.
 *
 * Only keys that actually contain a placeholder are compiled. If plain keys were
 * compiled too, every lyric line would become a regex candidate, and lyric text
 * is exactly what must never be rewritten.
 */
const PLACEHOLDER_RE = /\{(\w+)\}/g;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let PATTERNS = null;

function buildPatterns() {
  const out = [];
  const seen = new Set();
  for (const key of Object.keys(MESSAGES.en)) {
    if (!PLACEHOLDER_RE.test(key)) continue;
    PLACEHOLDER_RE.lastIndex = 0;

    // Compile from the NORMALISED key, never the raw one. Catalogue keys are
    // written with source newlines (`以下步骤未成功：\n{detail}`) but matching
    // happens against `norm(text)`, where every whitespace run is already a
    // single space. A regex carrying a literal newline would therefore never
    // match anything, which is exactly the bug this comment exists to prevent.
    const nkey = norm(key);
    const parts = [];
    let last = 0;
    let literal = 0;
    let longestLiteral = 0;
    let m;
    while ((m = PLACEHOLDER_RE.exec(nkey))) {
      const lit = nkey.slice(last, m.index);
      if (lit) {
        parts.push({ lit });
        literal += lit.length;
        if (lit.length > longestLiteral) longestLiteral = lit.length;
      }
      parts.push({ name: m[1] });
      last = m.index + m[0].length;
    }
    const tail = nkey.slice(last);
    if (tail) {
      parts.push({ lit: tail });
      literal += tail.length;
      if (tail.length > longestLiteral) longestLiteral = tail.length;
    }
    // A key that is almost entirely placeholder carries no signal to match on
    // and would start swallowing unrelated text.
    if (literal < 3 || longestLiteral < 2) continue;

    let src = '^';
    for (const p of parts) {
      src += 'lit' in p ? escapeRe(p.lit) : '([\\s\\S]+?)';
    }
    src += '$';

    // Two keys can normalise to the same shape (搜索失败：{err} and
    // 搜索失败：{title}). The first one compiled wins; the later twin is
    // redundant rather than lost, since both describe the same sentence.
    if (seen.has(src)) continue;
    seen.add(src);

    out.push({
      key,
      normKey: nkey,
      parts,
      re: new RegExp(src),
      weight: longestLiteral * 1000 + literal,
    });
  }
  // Most specific first, so a narrow key beats a broad one that also matches.
  out.sort((a, b) => b.weight - a.weight);
  return out;
}

/**
 * Translate one already-normalised string, trying an exact key first and then
 * the interpolation patterns. Returns null when nothing applies, which is the
 * signal to leave the text exactly as it is.
 */
export function translateText(text) {
  if (current === 'zh') return null;
  const key = norm(text);
  if (!key) return null;
  // Cheap pre-filter that also stops the walk from re-processing its own
  // output: English (or any Latin) text can match neither a Chinese key nor a
  // Chinese pattern, so there is nothing to look up.
  if (!/[\u4e00-\u9fff]/.test(key)) return null;

  const table = tableFor(current);
  if (table[key] !== undefined) return table[key];

  if (!PATTERNS) PATTERNS = buildPatterns();
  for (const p of PATTERNS) {
    const m = p.re.exec(key);
    if (!m) continue;
    const params = {};
    let i = 1;
    for (const part of p.parts) {
      if ('name' in part) {
        const raw = m[i++];
        // One exact-lookup level deep. A placeholder's value is often itself a
        // catalogue word — a source name like QQ 音乐 inside `Source {src} ·
        // 12 lines`. Translating it here, via the table only and never via the
        // patterns, closes that inner gap without any chance of recursion.
        const sub = table[raw];
        params[part.name] = sub === undefined ? raw : sub;
      }
    }
    return t(p.key, params);
  }
  return null;
}

/* ----------------------------------------------------------- DOM walking */

const TEXT_ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];

/**
 * Originals of everything already translated.
 *
 * Switching the language at runtime has to be reversible: once a node holds
 * English its Chinese source is gone, so a later switch back to Chinese could
 * only ever be a no-op. Keeping the original keyed by the node itself (a
 * WeakMap, so nothing is retained after the node dies) is what makes the
 * language selector work in both directions instead of only one way.
 */
const originalText = new WeakMap();
const originalAttrs = new WeakMap();

function translateAttributes(el) {
  if (!el || el.nodeType !== 1) return 0;
  let n = 0;
  for (const attr of TEXT_ATTRS) {
    const v = el.getAttribute && el.getAttribute(attr);
    if (!v) continue;
    const hit = translateText(v);
    if (hit === null || hit === undefined) continue;
    let store = originalAttrs.get(el);
    if (!store) {
      store = {};
      originalAttrs.set(el, store);
    }
    if (!(attr in store)) store[attr] = v;
    el.setAttribute(attr, hit);
    n += 1;
  }
  return n;
}

function restoreAttributes(el) {
  const store = originalAttrs.get(el);
  if (!store) return 0;
  let n = 0;
  for (const [attr, value] of Object.entries(store)) {
    el.setAttribute(attr, value);
    n += 1;
  }
  return n;
}

/** Put every translated text node and attribute back to its Chinese source. */
export function restoreDom(root) {
  if (typeof document === 'undefined') return 0;
  const host = root || document.body;
  if (!host) return 0;
  let n = 0;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeType === 1) {
      n += restoreAttributes(node);
      continue;
    }
    const orig = originalText.get(node);
    if (orig !== undefined && node.data !== orig) {
      node.data = orig;
      n += 1;
    }
  }
  return n;
}

/**
 * Replace every whole text node under `root` that matches a catalogue key.
 * Whole-node matching only: a node either is a known string or it is untouched,
 * so nothing is ever half-translated.
 */
export function translateDom(root) {
  if (typeof document === 'undefined') return 0;
  if (current === 'zh') return 0;
  const host = root || document.body;
  if (!host) return 0;
  let n = 0;

  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === 1) {
        const tag = node.tagName;
        // Never touch code/script/style content; <select> options are handled
        // as text nodes and their value attribute is deliberately left alone.
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
          return NodeFilter.FILTER_REJECT;
        }
        // An opt-out for subtrees that carry CONTENT rather than chrome — the
        // overlay's lyric and track containers. Nothing under here is ever
        // rewritten, which is what stops a short catalogue key from altering a
        // line of the song on screen.
        if (node.hasAttribute && node.hasAttribute('data-i18n-ignore')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const pending = [];
  let node;
  while ((node = walker.nextNode())) pending.push(node);

  for (const item of pending) {
    if (item.nodeType === 1) {
      n += translateAttributes(item);
      continue;
    }
    const hit = translateText(item.data);
    if (hit === null || hit === undefined) continue;
    if (!originalText.has(item)) originalText.set(item, item.data);
    // Preserve the surrounding whitespace the original node carried, so inline
    // spacing between elements does not collapse.
    const orig = originalText.get(item);
    const lead = (orig.match(/^\s*/) || [''])[0];
    const trail = (orig.match(/\s*$/) || [''])[0];
    item.data = lead + hit + trail;
    n += 1;
  }

  if (host === document.body || host === document.documentElement) {
    document.documentElement.lang = current === 'en' ? 'en' : 'zh-CN';
  }
  return n;
}

/**
 * Point the whole document at `locale`, in either direction.
 * This is the single entry point the selector and the boot path both use, so
 * there is no way to end up translated-but-not-restored.
 */
export function applyLocale(locale, root) {
  const target = normalizeLocale(locale) || 'zh';
  if (target === current) {
    // Same locale: still run once so freshly rendered content is covered.
    return translateDom(root);
  }
  restoreDom(root);
  setLocale(target);
  return translateDom(root);
}


/**
 * Re-run the walk whenever the panel renders new content.
 *
 * Only childList/subtree are observed — NOT characterData. Writing to
 * `node.data` above would otherwise re-trigger this observer and could loop.
 * A newly added subtree is translated once when it lands; text that arrives
 * already in English matches no Chinese key, so a second pass is a no-op
 * anyway, which is what makes this idempotent rather than merely quiet.
 */
let observer = null;

export function observeDom() {
  if (typeof MutationObserver === 'undefined') return null;
  if (observer) return observer;
  observer = new MutationObserver((records) => {
    if (current === 'zh') return;
    for (const rec of records) {
      for (const added of rec.addedNodes) {
        if (added.nodeType === 1) {
          translateDom(added);
        } else if (added.nodeType === 3) {
          // The path every `el.textContent = '搜索中…'` takes: assigning
          // textContent replaces the children, so the new text arrives here as
          // a bare node rather than inside an element.
          const hit = translateText(added.data);
          if (hit === null || hit === undefined) continue;
          if (!originalText.has(added)) originalText.set(added, added.data);
          added.data = hit;
        }
      }
    }
  });
  observer.observe(document.documentElement || document.body, {
    childList: true,
    subtree: true,
  });
  return observer;
}

export function stopObserving() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
}

/* ------------------------------------------------- a cross-open cache hint */

// The settings window opens repeatedly and each open re-parses the panel from
// scratch, so the saved choice has to be readable before the config file has
// been fetched over IPC. localStorage is same-origin and synchronous, which is
// exactly what a first-paint decision needs. It is a HINT only: the real value
// still comes from settings, which overwrites this the moment it arrives.
const HINT_KEY = 'floatlyrics.language';

export function readCachedLocale() {
  try {
    return normalizeLocale(localStorage.getItem(HINT_KEY));
  } catch {
    return null;
  }
}

export function writeCachedLocale(locale) {
  try {
    localStorage.setItem(HINT_KEY, locale || '');
  } catch {
    /* a private-mode or quota failure must never break the panel */
  }
}

/**
 * Boot helper for a renderer: resolve the locale from the saved choice plus the
 * system tag, apply it in either direction, then keep watching for new content.
 * Returns the resolved locale so the caller can log or stash it.
 */
export function boot({ choice, systemTag }) {
  const locale = resolveLocale(choice, systemTag);
  const n = applyLocale(locale, typeof document !== 'undefined' ? document.body : undefined);
  observeDom();
  systemTagResolved = systemTag || '';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  }
  return { locale, translated: n };
}

export function systemTag() {
  return systemTagResolved;
}

export default {
  LOCALES,
  LANGUAGE_CHOICES,
  MESSAGES,
  normalizeLocale,
  resolveLocale,
  setLocale,
  getLocale,
  applyLocale,
  t,
  has,
  translateText,
  translateDom,
  restoreDom,
  observeDom,
  stopObserving,
  readCachedLocale,
  writeCachedLocale,
  boot,
  systemTag,
};
