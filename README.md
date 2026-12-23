# X (Twitter) 媒体原图 & GIF 快捷下载助手

一款零外部依赖的 Chrome Manifest V3 扩展，专为收集 X (Twitter) 画师无损原图、高清视频与 **GIF 动图** 打造。

## 核心特性

- **无损原图一键抓取**：自动将 `pbs.twimg.com` 图片升级为 `name=orig` 最高分辨率，支持多图推文一键全下，可选保留原格式或统一 JPG/PNG。
- **GIF 动图离线转真 `.gif`（重点功能）**：X 平台上的 GIF 底层其实是循环无声 MP4。本扩展内置纯前端 **GIF89a 编码器**（Median Cut 256 色自适应调色板 + 12-bit LZW 压缩），支持三种模式：
  - **离线转真 `.gif`**（默认）：完全在本地完成抽帧与编码，无需任何第三方中转服务器，保存后发聊天软件直接就是会动的表情包！
  - **直下原版 `.mp4`**：毫秒级极速保存原始高清流。
  - **双份全下**：同时保存 `.gif` 与 `.mp4`。
- **高清视频直链捕获**：通过 Manifest V3 `MAIN` world 轻量拦截 X GraphQL 响应，自动挑选最高码率 MP4 变体一键下载。
- **强迫症友好归档**：支持按画师 `@handle` 自动分文件夹归档（如 `X-Media/artist_name/artist_name_tweetId_01.jpg`），并内置下载历史记录与自动去重。
- **原生感交互体验**：自动向带媒体的推文底部操作栏注入按钮，GIF 推文高亮紫色 `GIF` 标签，左下角实时显示转码与下载进度 Toast；同时支持右键图片直接保存无损原图。

## 安装方式（开发者模式免构建）

1. 克隆或下载本仓库到本地：
   ```bash
   git clone https://github.com/qiao-hehe/x-media-downloader.git
   ```
2. 打开 Chrome / Edge 浏览器，访问 `chrome://extensions/`（Edge 访问 `edge://extensions/`）。
3. 打开右上角的 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选择本项目的根目录即可使用。

## 目录结构

```text
x-media-downloader/
├── manifest.json               # Manifest V3 配置（含 MAIN world 拦截器）
├── icons/                      # 16 / 48 / 128 扩展图标
├── popup/                      # 暗夜风格设置面板与历史记录
├── scripts/
│   └── generate-icons.mjs      # 零依赖 PNG 图标生成脚本
├── src/
│   ├── inject.js               # MAIN world GraphQL/API 只读监听器
│   ├── content.js              # 推文按钮注入、DOM 兜底与离线 GIF 转码流水线
│   ├── content.css             # 推文按钮与 Toast 进度提示样式
│   ├── background.js           # Service Worker 下载调度、跨域拉流与右键菜单
│   └── utils/
│       ├── media.js            # 原图升级、GraphQL 递归解析与文件名构造
│       └── gif-encoder.js      # 纯 JS 零依赖 GIF89a 离线编码器
└── tests/                      # Node.js 原生单元测试（npm test）
```

## 运行测试

```bash
npm test
```

## License

MIT
