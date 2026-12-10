# FloatLyrics 源码

面向用户的说明在仓库根目录：[README](../README.md)。

目录大致这样分：

```
src/main          主进程：SMTC 采样、歌词编排、托盘、窗口
src/main/services 取词与匹配（lrclib / netease / qq / kugou / qishui）
src/preload       沙箱 preload，只暴露 IPC 表面
src/renderer      浮窗（overlay）和设置页（settings）
src/ps            PowerShell：媒体采样、媒体控制
src/extension     可选的浏览器扩展
test              node --test
```

```
npm install
npm start       开发运行
npm test        跑测试（node --test "test/**/*.test.js"）
npm run dist    打 Windows 安装包和 zip
```

改版本号要同时改三处：`package.json`、`src/main/services/lrclib.js`、
`src/main/services/wordlyric.js` 里的 `USER_AGENT`。
