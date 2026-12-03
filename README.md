# dsh-browser-harness (DeepSeek Harness 原生侧边栏浏览器插件)

为 **DeepSeek Harness (`dsh desktop` / `dsh web`)** 提供原生右侧栏嵌入式智能浏览器与 11 个多模态操控工具，同时保留独立的 Chrome Manifest V3 扩展构建产物（`dist/`）。

---

## 一、在 `dsh desktop` 中使用

插件安装至本机 `dsh desktop`（`~/.dsh/profiles/desktop`）及 `dsh web`（`~/.dsh/profiles/web`）配置中。**更新安装后需完全重启 DeepSeek Harness 桌面端**，即可使用：

### 1. 右侧栏原生嵌入式浏览器与 AGY 页内自动思考体验
点击对话窗口右上角工具栏的 **「浏览器」** 按钮（或由对话中的智能体直接调用 `browser_open`），右侧栏即展开原生嵌入式 `<webview>` 浏览器：
- **原生长宽比与真实分辨率操作**：直接嵌入在右侧栏分栏内，随侧栏拖拽自适应视口大小；AI 与人工共用同一 `<webview>` 页面实例，不再发生分辨率错位或坐标偏移。
- **AGY 风格页内自动思考与操作浮窗**：智能体执行网页任务期间，页面边缘持续呈现蓝靛色呼吸光晕，底部毛玻璃胶囊实时流式展示 DeepSeek **自动思考**正文、步骤轨迹与工具意图；点击工具栏 **`✦`** 或按 **`Ctrl+Shift+K` / `⌘⇧K`** 也可在页内直接下达任务。
- **平滑光标、目标聚光灯与零遮挡浏览**：日常浏览保持页面干净；仅在 AI 点击/输入时平滑移动光标、附带动作徽标并高亮目标元素。`[ref]` 元素角标仅在向模型提交观测截图时离屏渲染。
- **无缝人工接管（Take Over）**：点击页内浮窗 **「接管」**、菜单「手动接管控制」或触发 `browser_handoff` 时，AI 暂停并将控制权交给你，直接在右侧栏内完成登录后点 **「交回 AI 继续」** 即可恢复。

> 注：在纯网页模式（`dsh web`，无 Electron `window.dshDesktop.browser` 环境）下，插件仍支持自动回退到本机 CDP Chrome/Edge 托管模式。

### 2. 对话框智能体自动调用（11 个原生工具）
直接在 `dsh desktop` 聊天框下达浏览器任务（例如：*“打开 GitHub 搜索 deepseek-harness 并总结前三个项目”* 或 *“打开 localhost:3000 检查页面交互与控制台报错”*）：
- `browser_open` / `browser_observe`：打开右侧栏嵌入式网页、采集可交互 `[ref]` 元素索引与页面摘要，并在支持视觉的模型（如 `deepseek-v4.1-flash` / `deepseek-flash`）下自动附加标注截图。
- `browser_click` / `browser_type` / `browser_press_key` / `browser_scroll` / `browser_select` / `browser_hover`：直接在受控页面派发真实鼠标与键盘事件，兼容 React/Vue 等受控输入框。
- `browser_tabs` / `browser_diagnostics`：管理多标签页，实时采集页面内 `console.error` 与未捕获异常等诊断信息。
- `browser_handoff`：遇到登录、验证码或敏感支付步骤时暂停执行，等待你在右侧栏内人工操作完成后继续。

### 3. 斜杠命令 `/browser`
在 `dsh` 聊天输入框中可使用快捷命令：
- `/browser status` — 查看当前受控浏览器状态（桌面端右侧栏 `<webview>` 或回退 CDP 模式）
- `/browser launch [url]` — 在右侧栏浏览器打开指定网址
- `/browser tabs` — 列出当前浏览器标签页
- `/browser takeover` / `/browser resume` — 切换人工接管或恢复 AI 控制
- `/browser close` — 关闭或释放受控浏览器会话

### 安装、开发与更新命令
```bash
git clone https://github.com/siberiah2o/dsh-browser-harness.git
cd dsh-browser-harness
npm test
npm run install:dsh
```

---

## 二、作为独立 Chrome 浏览器扩展使用（可选）

本项目构建产物中的 `dist/` 目录同时是一个完整的零后端 Chrome Manifest V3 扩展（含 Side Panel 思考流面板与 `Alt+K` / `⌘⇧K` Mac Spotlight 悬浮命令栏）：

1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本项目的 `./dist` 文件夹。
3. 打开侧边栏右上角 `⚙` 填入 DeepSeek API Key 即可独立使用。
