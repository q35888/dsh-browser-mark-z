# 页面批注 Z（dsh-browser-mark-z）

<img src="assets/icon-180.png" alt="页面批注 Z" width="76" align="right">

面向 DeepSeek Harness 右侧边栏浏览器的可视化批注插件：支持**元素选块评论**与 **8 手柄可调大小框选区域批注**，全部交互浮层渲染在 DSH 宿主图层（`shell.overlay`），彻底避免原生 `<dialog>` 弹窗、毛玻璃虚化遮罩与焦点陷阱导致的无法点击问题。

## 核心能力

- **选块评论**：在浏览器底部悬浮工具栏切到「选块」，悬停定位目标元素（支持穿透原生 `<dialog>.showModal()`、模态遮罩、`Shadow DOM` 与同源 `iframe`），按 `↑` / `↓` 调整父子层级，点击即可添加文字批注。
- **8 手柄可调大小框选批注**：切到「框选」拖拽拉出选区，松手保留 8 个边角拖拽手柄与整体平移，实时显示像素尺寸，可选自动采集框内命中的 DOM 元素列表，重画选框不丢草稿文字。
- **原生弹窗与虚化遮罩免疫**：不向目标网页注入任何 UI DOM，工具栏、高亮框、选框与评论浮窗均挂载在 DSH 宿主层并 1:1 几何锁定侧栏 `<webview>`，弹窗弹出后依然可点击可标注。
- **多种发送方式与清晰回执**：
  - 支持在悬浮工具栏或输入框状态胶囊一键「立即发送」、随下一条普通对话消息自动附带，或使用 `/mark-send [补充说明]` 发送；
  - 对话流中以紧凑可折叠卡片展示已提交的批注总览图、逐条批注、选择器与局部缩略图，并清晰区分「排队中 / 已提交 / 已加入对话 / 发送失败」状态；
  - 模型不支持图片输入时自动降级为结构化纯文本上下文。
- **完整设置侧栏（设置 → 页面批注）**：
  - **截图与画质**：发送范围（总览与局部 / 仅局部 / 仅总览 / 不附图）、三档画质上限（省流 `800/960 px`、均衡 `1200/1440 px`、高清 `1920/2160 px`）、单次附图上限（`2 / 5 / 8 / 12` 张）与局部截图框线开关；选择「不附图」时跳过截屏且旧批次同步服从新范围；
  - **发送与上下文**：随下一条消息自动附带开关、上下文详细度（精简 / 标准 / 完整）与对话批注卡片默认展开策略；
  - **标注交互**：添加批注后继续标注或自动切回浏览、保存后是否保留页面标记框、框选默认附带 DOM 元素与默认工具栏形态；
  - **本地缓存与存储**：实时查看缓存截图数量与磁盘占用，支持安全清理闲置截图（不影响待发草稿）或带二次确认的清空全部截图缓存；
  - 同时提供只读/调画质工具 `browser_mark_settings`（截图范围仅允许用户在设置页手动修改）。

## 界面预览

### 对话流批注回执卡片

![对话流批注回执卡片](docs/screenshots/chat-card.png)

### 设置 → 页面批注（截图与画质）

![设置-截图与画质](docs/screenshots/settings-capture.png)

### 设置 → 页面批注（标注交互与本地缓存）

![设置-标注交互与本地缓存](docs/screenshots/settings-interaction.png)

## 安装

推荐使用 npm 一键安装：

```bash
dsh plugin add dsh-browser-mark-z
```

也可以直接从 GitHub 安装：

```bash
dsh plugin add github:q35888/dsh-browser-mark-z
```

或从源码本地构建并加载：

```bash
git clone https://github.com/q35888/dsh-browser-mark-z.git
cd dsh-browser-mark-z
npm install
npm run verify
```

然后在 DeepSeek Harness「插件」页添加该目录并启用。安装或升级宿主端改动后，如未立即生效，请重启 DeepSeek Harness。

## 环境要求

- DeepSeek Harness `^0.3.0-rc.4 || ^0.4.0-alpha.1`（桌面端侧栏浏览器 `<webview>` 截图能力）
- Node.js `>= 20`

## 开发与测试

```bash
npm run build:client   # 构建 client.js
npm test               # 运行全部单元与宿主集成测试
npm run verify         # 构建并执行全量测试
```

## License

[MIT](LICENSE)
