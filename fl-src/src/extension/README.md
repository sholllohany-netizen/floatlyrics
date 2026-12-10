# FloatLyrics YouTube Music Bridge

此扩展不是必须的，但推荐在 Chrome/Edge 使用。它直接读取 YouTube Music 页面里的 `<video>` 播放进度，比 Windows SMTC 更精确；FloatLyrics 会优先使用最近的扩展数据，扩展断开后自动回退到 Windows SMTC。

## 安装

1. 启动 FloatLyrics。
2. 在 Chrome/Edge 地址栏打开 `chrome://extensions` 或 `edge://extensions`。
3. 打开“开发者模式”。
4. 点击“加载已解压的扩展程序”。
5. 选择本目录 `src/extension`。
6. 打开或刷新 `https://music.youtube.com/` 并播放歌曲。

扩展只向本机 `127.0.0.1:17821` 发送歌名、歌手和播放进度，不上传到第三方服务。
