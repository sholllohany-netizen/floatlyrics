/* FloatLyrics website — theme toggle, EN/ZH auto-detect & switch, screenshot gallery. */
(function () {
  'use strict';

  var SHOTS = [
    {
      id: 'appearance',
      en: 'Appearance — 5 presets, typography, album-art tint & live wallpaper preview',
      zh: '外观 — 5 套预设、文字样式、封面自动取色与三色壁纸实时预览',
      altEn: 'FloatLyrics appearance settings and live preview',
      altZh: 'FloatLyrics 外观设置与实时预览截图'
    },
    {
      id: 'lyrics',
      en: 'Lyrics — global & per-song offset calibration, manual search & local .lrc',
      zh: '歌词 — 全局/单曲偏移校准、手动换词与本地 .lrc 导入',
      altEn: 'FloatLyrics lyrics and timing calibration settings',
      altZh: 'FloatLyrics 歌词与时间校准设置截图'
    },
    {
      id: 'sources',
      en: 'Sources — 5-source parallel toggles, drag priority & health latency monitor',
      zh: '来源 — 五源并行开关、拖拽排序与延迟熔断监控',
      altEn: 'FloatLyrics lyric sources priority and health dashboard',
      altZh: 'FloatLyrics 歌词源优先级与健康监控截图'
    },
    {
      id: 'system',
      en: 'System — desktop behavior, global hotkeys, NetEase repair & MV3 extension',
      zh: '系统 — 桌面行为、全局快捷键、网易云一键修复与浏览器扩展',
      altEn: 'FloatLyrics system settings, hotkeys and extension guide',
      altZh: 'FloatLyrics 系统设置、快捷键与扩展引导截图'
    }
  ];

  var I18N = {
    zh: {
      title: 'FloatLyrics — Windows 桌面逐字悬浮歌词 · 免费开源',
      description: 'Windows 10/11 免费开源桌面逐字悬浮歌词。免播放器插件，基于 SMTC 与自带 MV3 浏览器扩展，支持汽水音乐、YouTube Music、Spotify、网易云、QQ 音乐、酷狗与 Apple Music。',
      skip: '跳到主要内容',
      nav_shots: '界面预览', nav_features: '核心特性', nav_players: '支持播放器',
      nav_start: '快速上手', nav_faq: '常见问题',
      theme_aria: '切换深浅色主题', gh_aria: 'GitHub 仓库',
      badge: '免费开源 · MIT 协议 · Windows 10 / 11',
      h1: '逐字卡拉 OK 歌词<br class="br-desk">浮在每一个窗口之上',
      sub: 'FloatLyrics 通过 Windows SMTC 与可选 MV3 浏览器扩展自动识别播放进度，在浏览器、代码编辑器或游戏上方呈现丝滑逐字悬浮歌词——无需给播放器装插件，无需登录音乐账号。',
      cta_dl: '下载安装版 (.exe)', cta_zip: '便携版 (.zip)', cta_gh: 'GitHub 仓库',
      meta_size: '安装版 98.5 MB', meta_win: 'Windows 10 / 11 (x64)', meta_free: '云端自动构建 · 附 SHA-256 校验',
      stage_note: 'FloatLyrics v2.5.3 实机录屏：按字真实时长扫光，默认锁定鼠标穿透。',
      shots_h2: '暗色设置工作台',
      shots_sub: '内置 5 套外观预设、深色/浅色/极光壁纸实时预览、五源健康延迟监控与全局快捷键冲突检测。',
      feat_h2: '为日常听歌打磨的细节',
      f1_h: '置顶守护 · 鼠标穿透',
      f1_p: '开箱默认锁定（点击直接穿透），切换软件自动守护置顶层级不被压底；按 Ctrl+Alt+L 解锁即可拖拽位置或滚轮微调延迟。',
      f2_h: '丝滑逐字卡拉 OK 扫光',
      f2_p: '按每个字真实演唱时长推进并配居中羽化过渡，无逐字时间轴的歌曲自动降级为整行高亮，不卡顿不跳帧。',
      f3_h: '五大歌词源并行 + 熔断',
      f3_p: '同时查询汽水（KRC）、QQ（QRC）、酷狗（KRC）、网易云（YRC/LRC）与 LRCLIB，支持拖拽排序、双语翻译配对与单源故障自动冷却。',
      f4_h: '专辑封面自动取色 & 预设',
      f4_p: '自动从当前封面提取高可读主题色点亮歌词，也支持极简白、描边、暖光、半透明胶囊等 5 套预设自由微调。',
      f5_h: '单曲记忆偏移 & 本地 .lrc',
      f5_p: '单首歌偏快或偏慢时按 Ctrl+Alt+↑/↓ 以 100ms 步进微调并自动按曲目记住；也支持手动换源和拖入本地 .lrc 文件。',
      f6_h: '自带 MV3 浏览器扩展',
      f6_p: '内置覆盖 YouTube Music、Spotify Web、Apple Music、网易云、B 站音乐等 13 个音乐网站的扩展，网页听歌同样毫秒级同步。',
      pl_h2: '支持的播放器',
      pl_sub: 'Windows 任意支持 SMTC 的桌面播放器开箱即用，搭配内置扩展同步 13 个网页音乐平台：',
      pl_qishui: '汽水音乐', pl_netease: '网易云音乐', pl_qqkg: 'QQ 音乐 / 酷狗音乐',
      pl_other: 'foobar2000 / PotPlayer 等', pl_direct: 'SMTC 免插件', pl_native: '本地队列 + 原生 KRC',
      pl_repair: '内置一键修复 SMTC', pl_ext: 'MV3 扩展精准同步', pl_try: '任意 SMTC 播放器',
      pl_note: '网易云音乐可选一键修复 SMTC 进度推送，所有下载组件均强制执行内置 SHA-256 完整性校验。',
      qs_h2: '三步开始使用',
      qs1_h: '下载安装版或便携版',
      qs1_p: '双击安装或解压便携版即可运行。因暂未购买商业签名证书，Windows SmartScreen 首次拦截时点「更多信息 → 仍要运行」即可（附 SHA256SUMS.txt）。',
      qs2_h: '打开音乐软件直接播放',
      qs2_p: '桌面播放器直接放歌即可自动出词；若使用 YouTube Music / Spotify 网页版，在「设置 → 系统 → 打开扩展目录」加载到 chrome://extensions 即可。',
      qs3_h: '调到顺手的位置与风格',
      qs3_p: '按 Ctrl+Alt+L 解锁拖拽位置，Ctrl+Alt+S 打开设置调外观与源优先级，Ctrl+Alt+↑/↓ 随时微调单曲快慢。',
      faq_h2: '常见问题',
      q1: '首次运行弹出 Windows SmartScreen 提示怎么办？',
      a1: '个人 MIT 开源项目暂未购买商业代码签名证书。所有安装包均由 GitHub Actions 从公开源码自动构建并附带 SHA256SUMS.txt，点击「更多信息 → 仍要运行」即可。',
      q2: '必须安装浏览器扩展吗？',
      a2: '不必须。汽水、Spotify、Apple Music、QQ、酷狗、网易云等桌面播放器通过 Windows SMTC 开箱即用；仅在浏览器听 YouTube Music / Spotify Web 等网页播放器时推荐加载扩展以获得精确进度。',
      q3: '某一首歌词偏快或偏慢怎么调？',
      a3: '直接按 Ctrl+Alt+↑ / Ctrl+Alt+↓（每次 100ms），或在解锁状态下滚动鼠标滚轮，程序会自动记住这首歌的偏移；也可以在「设置 → 歌词」手动搜索换源或导入本地 .lrc 文件。',
      q4: '会收集个人隐私或要求登录账号吗？',
      a4: '不会。无账号、无广告，不记录 IP 与听歌历史，Electron 渲染进程全沙箱隔离并启用严格 CSP。内置检查更新与可选的「匿名在线统计」（仅发送每次启动随机生成的临时 UUID 与版本号，可在 设置 → 系统 → 关于 随时一键关闭），详见隐私政策。',
      req_h2: '系统要求',
      req_os: '操作系统', req_pkg: '安装版 / 便携版', req_pkg_v: '98.5 MB / 127 MB',
      req_test: '自动化测试', req_test_v: '223 项单测 (CI 全绿)',
      req_lang: '界面语言', req_lang_v: '简体中文 / English',
      foot_repo: 'GitHub 仓库', foot_changelog: '历史版本', foot_license: 'MIT 协议', foot_privacy: '隐私政策', foot_issues: '问题反馈',
      foot_note: '歌词与翻译按需实时请求自第三方公开服务，版权归原作者及对应音乐平台所有，仅供个人非商业学习与欣赏。'
    }
  };

  /* ---------- theme ---------- */
  var root = document.documentElement;
  var themeBtn = document.getElementById('themeBtn');
  function applyTheme(t) {
    root.setAttribute('data-theme', t);
    try { localStorage.setItem('fl-theme', t); } catch (e) {}
  }
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('fl-theme'); } catch (e) {}
  applyTheme(savedTheme || (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  themeBtn.addEventListener('click', function () {
    applyTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });

  /* ---------- language (default matches browser, English fallback) ---------- */
  var langBtn = document.getElementById('langBtn');
  var savedLang = null;
  try { savedLang = localStorage.getItem('fl-lang'); } catch (e) {}
  var navLang = (navigator.language || 'en').toLowerCase();
  var lang = savedLang || (navLang.indexOf('zh') === 0 ? 'zh' : 'en');

  function applyLang(next) {
    lang = next;
    try { localStorage.setItem('fl-lang', lang); } catch (e) {}
    var dict = lang === 'zh' ? I18N.zh : null;
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.getAttribute('data-en') == null) el.setAttribute('data-en', el.innerHTML);
      var k = el.getAttribute('data-i18n');
      if (lang === 'zh' && dict[k] != null) {
        if (k === 'h1') el.innerHTML = dict[k];
        else el.textContent = dict[k];
      } else if (lang !== 'zh') {
        el.innerHTML = el.getAttribute('data-en');
      }
    }
    var ariaNodes = document.querySelectorAll('[data-i18n-aria]');
    for (var j = 0; j < ariaNodes.length; j++) {
      var a = ariaNodes[j];
      if (a.getAttribute('data-en-aria') == null) a.setAttribute('data-en-aria', a.getAttribute('aria-label') || '');
      var ak = a.getAttribute('data-i18n-aria');
      if (lang === 'zh' && dict[ak] != null) a.setAttribute('aria-label', dict[ak]);
      else if (lang !== 'zh') a.setAttribute('aria-label', a.getAttribute('data-en-aria'));
    }
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.title = lang === 'zh' ? I18N.zh.title : 'FloatLyrics — Floating Word-by-Word Karaoke Lyrics for Windows';
    var md = document.querySelector('meta[name="description"]');
    if (md) {
      md.setAttribute('content', lang === 'zh' ? I18N.zh.description
        : 'Free, open-source floating desktop karaoke lyrics overlay for Windows 10/11. Works over any window via Windows SMTC + MV3 browser extension for YouTube Music, Spotify, Apple Music, Qishui, NetEase, QQ Music & Kugou.');
    }
    langBtn.textContent = lang === 'zh' ? 'EN' : '中文';
    renderTabs();
  }
  langBtn.addEventListener('click', function () {
    applyLang(lang === 'en' ? 'zh' : 'en');
  });

  /* ---------- screenshot gallery ---------- */
  var mainImg = document.getElementById('shotMain');
  var cap = document.getElementById('shotCap');
  var tabsBox = document.getElementById('shotTabs');
  var current = 0;

  function show(idx) {
    current = idx;
    var s = SHOTS[idx];
    mainImg.src = 'images/settings-' + s.id + '.png';
    mainImg.alt = lang === 'zh' ? s.altZh : s.altEn;
    cap.textContent = lang === 'zh' ? s.zh : s.en;
    var btns = tabsBox.querySelectorAll('.shot-tab');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', i === idx ? 'true' : 'false');
    }
  }

  function renderTabs() {
    tabsBox.textContent = '';
    SHOTS.forEach(function (s, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'shot-tab';
      b.textContent = lang === 'zh' ? s.zh.split(' — ')[0] : s.en.split(' — ')[0];
      b.addEventListener('click', function () { show(idx); });
      tabsBox.appendChild(b);
    });
    show(current);
  }

  applyLang(lang);
})();
