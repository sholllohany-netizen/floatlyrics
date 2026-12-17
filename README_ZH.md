<div align="center">

# FloatLyrics

**Windows 桌面逐字悬浮歌词 · 免播放器插件 · 五源并行匹配 · 支持 13+ 网页与桌面播放器**

[![CI](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml/badge.svg)](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sholllohany-netizen/floatlyrics?label=Release&color=7C86FF)](https://github.com/sholllohany-netizen/floatlyrics/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/sholllohany-netizen/floatlyrics/total?color=5CD69A)](https://github.com/sholllohany-netizen/floatlyrics/releases)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6)](#安装)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[English](README.md) | 简体中文 | [项目主页](https://sholllohany-netizen.github.io/floatlyrics/) | [下载最新版](https://github.com/sholllohany-netizen/floatlyrics/releases/latest)

<img src="docs/images/demo.gif" alt="FloatLyrics Windows 桌面逐字悬浮歌词动态演示" width="820">

</div>

---

**FloatLyrics** 是一款专为 Windows 10 / 11 打造的免费开源桌面悬浮歌词应用。它直接监听系统媒体控制（Windows SMTC）并搭配可选 MV3 浏览器扩展，**无需给桌面播放器装插件，也不用登录任何音乐账号**，打开音乐即可在任意窗口之上呈现流畅的逐字卡拉 OK 歌词。

## 核心特性

- **丝滑逐字卡拉 OK 填色**：源提供逐字时间轴时按每个字真实演唱时长精准推进（居中羽化过渡），无逐字轴时自动降级为整行高亮，并可选配轻量行内进度条。
- **五大歌词源并行查询与健康熔断**：同时请求 **汽水音乐（KRC）**、**QQ 音乐（QRC）**、**酷狗音乐（KRC）**、**网易云音乐（YRC / LRC）** 与 **LRCLIB**，支持自定义优先级拖拽排序、源延迟与冷却状态实时监控，单源限流或超时自动熔断并在后台探测恢复。
- **针对中文与跨平台听歌深度优化**：
  - 汽水音乐客户端支持直接读取本地播放队列，解决切歌滞后与非内地网络搜索为空问题，并优先对齐原生母带时间轴。
  - 内置**网易云音乐 SMTC 时间轴一键修复**（自动部署固定版本的 BetterNCM + InfLink-rs，并对下载文件强制执行 **SHA-256** 完整性校验）。
  - 严谨的歌名/歌手/时长身份校验与繁简折叠，最大程度减少翻唱、Live 或同名错配。
- **专辑封面自动取色 & 精致暗色设置面板**：
  - 自动提取当前播放封面的可读主色调用于逐字高亮（无封面或纯灰封面自动回退自定义色值）。
  - 内置 5 套外观预设（极简白 / 描边 / 暖光 / 半透明胶囊 / 自定义），支持双语翻译显示、深色/浅色/极光壁纸实时预览。
- **精准时间校准与手动接管**：支持全局偏移、按单曲录音记忆的「本曲偏移」、解锁状态下滚轮微调、手动搜索切换歌词版本，以及拖入或选择本地 `.lrc` 文件。
- **内置 MV3 浏览器扩展**：为网页端播放器提供毫秒级播放进度同步，告别网页听歌歌词漂移。
- **低打扰桌面交互**：开箱默认锁定（鼠标点击穿透），切换软件自动守护置顶层级不被压底，支持暂停自动隐藏、全屏自动隐藏、全局快捷键自定义与冲突检测、系统托盘切歌/播放控制，内置中英双语界面。

## 支持的播放器

| 类型 | 支持范围 | 说明 |
| --- | --- | --- |
| **Windows 桌面播放器** | 汽水音乐、Spotify、Apple Music、QQ 音乐、酷狗、网易云音乐、PotPlayer、foobar2000、MusicBee 等任意支持 SMTC 的应用 | 无需插件，开箱即用；网易云桌面版可在设置/托盘中一键修复 SMTC 进度推送 |
| **网页播放器（搭配内置扩展）** | YouTube Music、Spotify Web、网易云音乐网页版、QQ 音乐网页版、汽水音乐网页版、Apple Music Web、Apple Podcasts、酷狗、酷我、B 站音乐、SoundCloud、荔枝 | 在 `设置 → 系统 → 打开扩展目录` 加载已解压的浏览器扩展即可获取精确进度 |

## 界面预览

| 外观与实时预览 | 歌词与校准 |
| :---: | :---: |
| <img src="docs/images/settings-appearance.png" alt="外观设置与实时预览" width="420"> | <img src="docs/images/settings-lyrics.png" alt="歌词与偏移校准设置" width="420"> |
| **歌词源与健康监控** | **系统、快捷键与扩展** |
| <img src="docs/images/settings-sources.png" alt="歌词源优先级与延迟监控" width="420"> | <img src="docs/images/settings-system.png" alt="系统行为、快捷键与浏览器扩展" width="420"> |

## 安装

### 1. 直接下载（推荐）

前往 [Releases](https://github.com/sholllohany-netizen/floatlyrics/releases/latest) 下载最新版本：

- **安装版**：`FloatLyrics-*-x64.exe`，双击安装即可使用（支持自选安装目录）。
- **便携版**：`FloatLyrics-*-x64.zip`，解压后直接运行 `FloatLyrics.exe`。
- 配置文件与歌词缓存保存在 `%APPDATA%\FloatLyrics`，覆盖升级或更换目录不会丢失设置。

> **关于 Windows SmartScreen 提示**：安装包由 GitHub Actions 云端自动构建，因个人开源项目暂未购买商业代码签名证书，首次运行安装包时 Windows 可能会弹出「已保护你的电脑」，点击 **更多信息 → 仍要运行** 即可。每次发布均附带 `SHA256SUMS.txt` 供核对。

### 2. 从源码运行与打包

需要 **Windows 10 / 11** 与 **Node.js 22+**。

```bash
git clone https://github.com/sholllohany-netizen/floatlyrics.git
cd floatlyrics/fl-src
npm install

npm start       # 开发运行
npm test        # 运行全部 223 项单元测试
npm run dist    # 构建 Windows NSIS 安装包与便携版 zip（输出至 fl-src/dist）
```

## 快速上手

1. 打开任意音乐软件开始播放，浮窗会自动识别曲目并加载逐字歌词。
2. 按 `Ctrl+Alt+L` 解锁浮窗后，可直接拖拽调整位置、点击右上角悬浮栏控播，或滚动鼠标滚轮微调当前歌曲延迟；再次按下即恢复点击穿透。
3. **网页播放器用户**（如 YouTube Music / Spotify Web）：进入 `设置 → 系统 → 打开扩展目录`，在 Chrome / Edge 打开 `chrome://extensions`，启用「开发者模式」并点击「加载已解压的扩展程序」选中该目录，刷新音乐标签页即可获得精确进度。
4. **时间微调与换词**：
   - 整体偏快/偏慢：`设置 → 歌词 → 时间校准`。
   - 仅当前一首歌偏了：使用 `本曲偏移` 或快捷键微调，程序会按曲目自动记住。
   - 想换一版歌词：在 `设置 → 歌词` 手动搜索切换，或直接拖入本地 `.lrc` 文件。

### 默认快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+Alt+L` | 锁定 / 解锁浮窗（锁定后点击穿透） |
| `Ctrl+Alt+H` | 显示 / 隐藏浮窗 |
| `Ctrl+Alt+S` | 打开设置面板 |
| `Ctrl+Alt+↑` / `Ctrl+Alt+↓` | 当前歌词提前 / 延后 100ms |

所有快捷键均可在 `设置 → 系统` 中自定义，按下 `Backspace` 或 `Delete` 可清空解绑；若与其他软件冲突，设置页会直接标出。

## 安全与免责声明

- **隐私与沙箱隔离**：Electron 渲染进程全部启用 `sandbox: true`、`contextIsolation: true` 与严格 CSP；无账号、无广告、绝不上传歌名、听歌记录或设备标识。内置自动检查更新及可选的「匿名在线统计」开关（位于 `设置 → 系统 → 关于`，可随时一键关闭；开启时仅发送每次启动随机生成的临时会话 ID 与版本号，后端代码完全开源在 `stats-worker/`）。详见 [SECURITY.md](SECURITY.md) 与 [隐私政策](https://sholllohany-netizen.github.io/floatlyrics/privacy.html)。
- **网易云一键修复说明**：该功能仅在你明确点击确认后运行，从上游 GitHub Release（及备用镜像）下载固定版本的 `BetterNCMII.dll`（v1.3.4）与 `InfLink-rs.plugin`（v3.2.11），并强制校验内置的 **SHA-256 哈希**，校验不通过会立即拒绝写入。因涉及向网易云目录写入 `msimg32.dll`（DLL 侧载机制），部分杀毒软件可能产生误报，请按需自主选择是否启用。
- **歌词版权声明**：FloatLyrics 仅作为本地桌面显示工具，按需实时请求公开的第三方歌词服务；所有歌词内容的版权均归原作者及对应音乐平台所有，请仅用于个人非商业学习与欣赏。

## 已知限制

- 目前仅支持 Windows（依赖 Windows SMTC 与本地播放器桥接）。
- 并非所有冷门曲目都有逐字时间轴，无逐字数据时会自动以整行高亮呈现。
- 极少数翻唱/重制版可能存在同名误差，可在设置页查看「上次判定」并一键手动搜索替换。

## 参与贡献与开源协议

欢迎提交 Bug 反馈、播放器适配建议或 Pull Request，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

本项目基于 [MIT License](LICENSE) 开源。
