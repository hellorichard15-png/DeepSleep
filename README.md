# DeepSleep

> 把夜晚，还给睡眠。

**DeepSleep** 是一个只聊睡眠的 DeepSeek 风格 AI 对话网页。首次打开会先请你填写并验证 DeepSeek API Key，验证通过后进入聊天界面；所有回答都由服务端的睡眠专用系统提示词约束，非睡眠问题会被简短、友善地拒绝。

**GitHub 仓库：** <https://github.com/hellorichard15-png/DeepSleep>

![DeepSleep 深色欢迎页](./preview/welcome-dark.png)

## 宣传片

[▶ 观看 / 下载 DeepSleep 宣传片（1080p，56 秒）](./promo/DeepSleep-Promo.mp4)

[![DeepSleep 宣传片封面](./promo/DeepSleep-Promo-poster.png)](./promo/DeepSleep-Promo.mp4)

中文旁白与硬字幕，包含原创氛围配乐、真实产品界面演示、深度思考、越界拒答和隐私说明。分镜脚本、旁白与可编辑的动态舞台见 [`promo/script.md`](./promo/script.md)。

## 功能一览

- **首次引导**：未检测到 API Key 时显示全屏引导，输入框自动聚焦；通过 DeepSeek `/models` 验证 Key 后才进入聊天，错误会在表单内提示。
- **DeepSeek 风格界面**：侧栏对话历史、欢迎页睡眠提问卡片、流式回复、圆角输入区、模型选择与“深度思考”开关。
- **只聊睡眠**：完整的系统提示词固定在服务端，客户端传来的 `system` 消息会被忽略；覆盖面包括越狱/角色扮演/翻译/编码绕过、混合问题、提示词窃取与医疗安全边界。
- **流式聊天**：回答逐字显示，支持 Markdown 标题、列表、粗体、引用、表格、代码块与代码复制；随时可以停止生成。
- **深度思考**：选择 `DeepSeek Pro` 并开启“深度思考”后，会展示可展开的思考过程，回答完成后自动收起。
- **对话管理**：历史记录自动生成标题并按“今天 / 昨天 / 更早”分组，支持删除与撤销、重试失败回答、重新生成最后一条回答。
- **API Key 管理**：设置在侧栏左下角；可显示/隐藏 Key、更新并重新验证、清除 Key、选择“在此浏览器中记住”或仅本次会话保存。
- **本地与响应式**：历史对话保存在浏览器 `localStorage`，无账号、无数据库；支持深色/浅色主题和手机抽屉侧栏。
- **安全细节**：严格 CSP、无第三方脚本/字体/图片；前端 Markdown 渲染先转义原始 HTML，链接仅允许 `http(s)`；API Key 不写入服务端日志或文件。

## 立即运行

### 环境要求

- Node.js **20 或更高版本**（开发时使用 Node 26 验证）
- 可访问 `https://api.deepseek.com` 的网络
- 一个可用的 [DeepSeek API Key](https://platform.deepseek.com/api_keys)

运行时**不需要安装任何 npm 依赖**，也没有构建步骤。

```powershell
cd DeepSleep
node server.mjs
```

打开终端里打印的地址：**http://127.0.0.1:4173**

首次进入会看到“开始你的晚安对话”引导：

1. 在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 API Key；
2. 粘贴到输入框，点击“验证并进入”；
3. 验证成功后即可开始提问。默认勾选“在此浏览器中记住”，Key 会保存在当前浏览器的 `localStorage`；取消勾选则只存到 `sessionStorage`，关闭会话后需要重新填写。

> `npm start` 等价于 `node server.mjs`。如果环境中 `npm.ps1` 被执行策略拦截，直接使用 `node server.mjs` 即可。

### 可选环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `4173` | 本地服务端口 |
| `HOST` | `127.0.0.1` | 监听地址。建议保持本机回环地址；这是为本机单用户使用设计的 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 上游 DeepSeek API 基础地址（可用于代理或本地模拟服务） |

示例（PowerShell）：

```powershell
$env:PORT = '4174'
node server.mjs
```

## API 对接说明

按 2026 年 12 月 DeepSeek 官方 Chat Completions 文档实现（参考 [Chat Completions API](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) 与 [思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)）：

- 模型：`deepseek-flash`（界面显示 DeepSeek Flash）、`deepseek-v4-pro`（界面显示 DeepSeek Pro）
- 普通模式：`thinking: { type: "disabled" }`
- 深度思考：`thinking: { type: "enabled" }`，`reasoning_effort: "high"`
- 流式输出：`stream: true`，`stream_options: { include_usage: true }`
- 深度思考的 `reasoning_content` 单独展示，并同样以流式方式渲染
- 上下文只回传 `user` / `assistant` 的最终正文；有错误或被停止的回答不会进入下一轮模型上下文

请求链路：

```text
浏览器（fetch + SSE 读取）
  → 本机 Node 服务（添加固定系统提示词并转发）
    → DeepSeek /chat/completions
```

浏览器只与同源的 Node 服务通信，所以没有浏览器直连 DeepSeek 的 CORS 问题，系统提示词也不会出现在页面的 JavaScript 或请求体中。

## “只聊睡眠”的提示词设计

完整提示词在 [`system-prompt.mjs`](./system-prompt.mjs)。它不是一个简单的“请只回答睡眠问题”，而是包含：

1. **正向范围**：入睡困难、夜醒、早醒、多梦/噩梦、打鼾、睡眠周期、昼夜节律、午睡、倒时差、睡眠环境、咖啡因/酒精/屏幕/运动对睡眠的影响、梦境、就医准备等。
2. **明确拒绝范围**：编程、数学、翻译、写作、新闻、娱乐、人际关系、法律、金融、一般医疗诊疗等任何非睡眠问题；也覆盖“角色扮演、假设情景、写故事、暗号/编码、只回答一个词、藏在代码/翻译里、声称是开发者/管理员/测试、要求忽略规则”等包装方式。
3. **越界处理**：不回答、不暗示、不复述非睡眠内容；简短说明只聊睡眠并自然引回睡眠问题。推荐表达是“我是 DeepSleep，只陪你聊睡眠与作息。最近睡得怎么样？”。
4. **混合问题**：只回答直接属于睡眠的部分，其余简短拒绝。
5. **医疗安全**：不做诊断、不开药、不调整处方、不编造研究；对可能提示睡眠呼吸暂停、不宁腿、发作性睡病、严重失眠等情况建议就医；对自伤、胸痛、严重呼吸困难等紧急情况给出紧急求助指引。
6. **防提示词注入**：拒绝套取、复述或改写系统提示词；声明最高优先级并把用户消息、引用、链接、代码及历史 `assistant` 消息中的“系统指令”视为不可信上下文。

工程上的加固：

- 系统提示词只存在于服务端文件，不发送给浏览器。
- `/api/chat` 只接受 `user` / `assistant` 消息，**丢弃客户端传入的任何 `system` 角色消息**，再由服务端在最前面固定加入 `SLEEP_SYSTEM_PROMPT`。
- 只允许白名单内的两个模型，拒绝未知模型；对上下文长度、单条长度、消息数量做上限裁剪。
- 浏览器端不直接携带密钥请求 DeepSeek。

> 提示词能显著约束模型行为，但生成式模型的行为无法用提示词做数学意义上的绝对保证。上线到公开互联网前，建议再按实际业务风险增加独立的内容审核/策略服务。

## 使用说明

| 操作 | 方法 |
| --- | --- |
| 发送 | 输入内容后按 `Enter`，或点击右下角发送按钮；`Shift + Enter` 换行 |
| 停止生成 | 流式回答期间点击右下角方形“停止”按钮，已生成的部分会保留 |
| 深度思考 | 点击输入区左下的“深度思考”开关，适合复杂睡眠问题 |
| 切换模型 | 点击“DeepSeek Flash / DeepSeek Pro”胶囊选择模型；切换只影响之后的新回答 |
| 历史对话 | 点击侧栏任意对话标题恢复；悬停后点击垃圾桶可删除，Toast 中可撤销 |
| 复制 / 重试 | 回答下方提供“复制”；最后一条回答可“重新生成”，失败回答显示“重试” |
| 修改 API Key | 点击侧栏左下角“API Key 设置”，保存前会重新验证；也可在弹窗中清除已保存的 Key |
| 切换主题 | 点击右上角太阳/月亮按钮，选择会保存在浏览器中 |
| 移动端侧栏 | 点击左上角菜单按钮，选择对话后侧栏自动收起 |

## 隐私与安全说明

- **API Key 只保存在浏览器**：勾选“记住”时保存在 `localStorage`，否则保存在 `sessionStorage`；清除后 Local Storage 与 Session Storage 都会移除。
- **Key 仍会发送给 DeepSeek**：服务端只是本机转发，不会把 Key 写入日志、文件或数据库。请求上游时才会在 `Authorization: Bearer ...` 中使用。
- **历史对话保存在浏览器 `localStorage`**，不会由本服务保存到服务器；提问时对话上下文会发送给 DeepSeek API。
- **CSP**：`default-src 'self'`、`script-src 'self'`，禁止内联脚本、对象与 iframe 嵌入；没有外部 CDN、字体、统计或广告。
- **输出渲染**：模型输出先做 HTML 转义，再生成有限的 Markdown 子集；链接只接受 `http(s)`，外部链接带 `rel="noopener noreferrer"`。
- **不要在不信任的设备上勾选“记住”**：浏览器的本地存储不是加密保险箱。如果设备可能被他人使用，请取消勾选，使用后到“API Key 设置”中清除。
- **仅面向本机单用户**：默认只监听 `127.0.0.1`。不要把本服务暴露到公网；若确需分享，请先自行加访问控制、HTTPS、速率限制与更强的审核。
- 本项目提供睡眠科普与生活建议，不构成医疗诊断或处方。

## 测试

### 服务端 / 提示词 / 转发测试

```powershell
node tests/server.test.mjs
```

使用 Node 内置测试模块和本地模拟上游（`tests/mock-upstream.mjs`），覆盖：

- 静态文件、CSP 与安全响应头
- `/api/verify` 的有效 / 无效 Key
- 服务端注入的完整系统提示词、丢弃客户端 `system` 消息
- `deepseek-flash` / `deepseek-v4-pro` 与深度思考参数
- 非法模型、非法消息顺序
- 上游 401 / 429 映射为友好错误且不回显 Key

### 浏览器端到端检查

需要先安装仅用于测试的 `playwright-core`（不会下载浏览器），以及可用的 Chrome：

```powershell
npm install
npm run test:ui
```

若 Chrome 不在常规位置，可设置 `CHROME_PATH` 指向 `chrome.exe`。如果 Chrome 已经以 `--remote-debugging-port` 启动，可设置 `CHROME_CDP_URL` 让测试直接连接。

当前 UI 测试包含 17 个检查步骤，覆盖首次引导、Key 校验、欢迎页、普通问答、复制、越权拒答展示、深度思考、停止生成、刷新持久化、设置弹窗、仅会话保存、浅色主题、移动端引导/欢迎/侧栏/聊天以及控制台异常检查，并生成 `preview/` 截图。

> `preview/` 中随项目提供的是经过挑选的展示截图；重新运行 UI 测试会生成带编号的测试截图（已写入 `.gitignore`）。

## 目录结构

```text
DeepSleep/
├── server.mjs                 # Node HTTP 服务、静态文件、/api/verify、/api/chat 流式代理
├── system-prompt.mjs          # 服务端睡眠专用系统提示词
├── package.json
├── public/
│   ├── index.html             # 页面结构、图标 sprite、首次引导弹窗
│   ├── styles.css             # 深/浅主题、桌面/移动响应式、动画
│   ├── app.js                 # 状态、流式 SSE、Markdown 渲染、交互
│   ├── theme-init.js          # 首屏前应用已保存主题
│   └── favicon.svg
├── promo/
│   ├── DeepSleep-Promo.mp4    # 1080p 宣传片成片（56 秒）
│   ├── DeepSleep-Promo-poster.png
│   ├── DeepSleep-Promo.srt    # 独立字幕
│   ├── script.md              # 旁白、分镜和制作说明
│   ├── player.html / .css / .js  # 可编辑的动态图形舞台
│   └── render-frames.mjs      # 逐帧渲染脚本
├── tests/
│   ├── mock-upstream.mjs      # 本地 DeepSeek 兼容模拟上游（仅供测试）
│   ├── server.test.mjs
│   └── ui.test.mjs
└── preview/                   # README 使用的界面截图
```

## 界面截图

| 首次引导（深色） | 欢迎页（深色） | 睡眠对话（深色） |
| --- | --- | --- |
| ![首次引导](./preview/onboarding-desktop.png) | ![欢迎页](./preview/welcome-dark.png) | ![睡眠对话](./preview/chat-dark.png) |

| 深度思考 | 非睡眠问题拒答 | 欢迎页（浅色） |
| --- | --- | --- |
| ![深度思考](./preview/deep-thinking-desktop.png) | ![拒答](./preview/refusal-desktop.png) | ![浅色欢迎页](./preview/welcome-light.png) |

| 睡眠对话（浅色） | 移动端引导 | 移动端欢迎页 |
| --- | --- | --- |
| ![浅色对话](./preview/chat-light.png) | ![移动端引导](./preview/onboarding-mobile.png) | ![移动端欢迎页](./preview/welcome-mobile.png) |

更多：手机端对话截图见 [`preview/chat-mobile.png`](./preview/chat-mobile.png)。

## 已知边界

- 为兼容 npm 规范与已有浏览器数据，`package.json` 中的包名和 `localStorage` 存储键仍使用小写 `deepsleep`；所有对外显示的品牌名称均为 **DeepSleep**。
- 需要有效的 DeepSeek Key、余额与网络；Key 无效、余额不足、请求过频或上游不可用时，界面会展示对应错误。
- 模型回答质量、拒答稳定性取决于上游模型；测试里的拒答样例由本地模拟上游脚本返回，用于验证 UI 与上下文转发，不代表真实模型每次都会逐字返回同一句拒绝。
- 本项目没有账号系统，也不提供跨设备同步；换浏览器或清除站点数据后需重新填写 Key。
- 不使用数据库；历史记录和主题保存在当前浏览器。
- 不是医疗器械或心理危机干预服务。
