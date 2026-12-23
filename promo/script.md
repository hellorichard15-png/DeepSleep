# DeepSleep 宣传片 · 脚本与制作说明

成片：[`DeepSleep-Promo.mp4`](./DeepSleep-Promo.mp4) · 原声 BGM：[`DeepSleep-Promo-BGM.m4a`](./DeepSleep-Promo-BGM.m4a) · 封面图：[`DeepSleep-Promo-poster.png`](./DeepSleep-Promo-poster.png) · 字幕：[`DeepSleep-Promo.srt`](./DeepSleep-Promo.srt)

## 规格

| 项目 | 内容 |
| --- | --- |
| 时长 | 56 秒 |
| 画面 | 1920 × 1080，30 fps，16:9 |
| 编码 | H.264 High / AAC，MP4，fast-start；BT.709，yuv420p |
| 旁白 | 无。成片不含人声、配音或人声采样 |
| 字幕 | 简体中文硬字幕 + 独立 SRT |
| 画面素材 | 真实 DeepSleep 深色界面截图 + 原创动态图形 |
| BGM | 原创程序合成宣传片音乐《Night Bloom》，90 BPM，D 大调 / B 小调，21 小节 / 56 秒；无第三方版权素材、无人声 |
| 片尾 | 官网 `deepsleep.hellorichard15.workers.dev` 位于 GitHub 仓库地址上方 |

## 字幕文案与分镜

| 场景 | 时间 | 字幕文案（不朗读） | 画面 |
| --- | --- | --- | --- |
| 01 深夜 | 00:00 – 00:06.2 | 夜深了。身体很累，大脑却还在开会。 | 星空与巨大的新月下，四个“还没放下”的念头浮现。 |
| 02 凌晨 | 00:06.2 – 00:10.8 | 越想睡，越清醒？ | 凌晨 03:17 的钟面缓慢转动，“越想睡，越清醒？”逐字出现。 |
| 03 认识 | 00:10.8 – 00:17.6 | 认识 DeepSleep。一个只聊睡眠的 AI 伙伴。 | DeepSleep 品牌标识、口号与四个产品关键词。 |
| 04 对话 | 00:17.6 – 00:28.8 | 把入睡困扰说出来。它会给出今晚就能试试的方法，也会用深度思考，拆解更复杂的问题。 | 真实应用界面：睡眠问答逐步展开，切换到深度思考示例。 |
| 05 边界 | 00:28.8 – 00:38.4 | 它不跑题。不是睡眠的问题，会被温柔地拒绝。只聊睡眠，才更专注。 | “帮我写一段 Python 快速排序代码”得到简短、友善的睡眠话题引导。 |
| 06 隐私 | 00:38.4 – 00:47.2 | 你的 DeepSeek 密钥，只保存在浏览器里。历史记录，也只留在本机。 | 密钥保存在浏览器、历史对话仅存本机的示意卡片。 |
| 07 片尾 | 00:47.2 – 00:56.0 | DeepSleep。把夜晚，还给睡眠。现在，开始你的晚安对话。 | 品牌片尾卡、口号、官网地址（位于 GitHub 仓库地址上方）与 GitHub 仓库地址。 |

## 设计说明

- 成片已移除全部旁白；原中文旁白文案保留为硬字幕与独立 SRT，方便无声观看、静音播放或二次剪辑。片尾字幕在官网 / GitHub 地址入场前收起，让 CTA 更清晰。
- 画面采用深海军蓝、月光金与长春花蓝三种主色，与网页的深色主题保持一致。真实界面截图在片中出现两处：普通睡眠问答与展开的深度思考过程。
- BGM《Night Bloom》是为本片单独编写的原创程序合成音乐（numpy 合成，无采样）：90 BPM、D 大调 / B 小调、21 小节 / 56 秒。编配包含暖色 pad、FM 电钢琴旋律、16 分音符拨弦琶音、律动贝斯、电子鼓、拍手、镲片、上行噪声 riser 与卷积混响，无人声。前奏铺垫 → 10.7 秒进入主 groove → 32 秒抬升 → 42.7 秒鼓组抽离做 bridge → 50.7 秒回到 Dmaj9 做片尾解决。
- 音乐按画面切点做了侧链与动态设计：鼓点让 pad 与贝斯轻微呼吸；42.7–48 秒 bridge 抽掉鼓组，为隐私说明收束；片尾在最终和弦上渐弱至 56.0 秒。母带约 −15.5 LUFS、真峰值 −1.0 dBFS；AAC 编码进 MP4 后约 −15.7 LUFS / −1.2 dBFS。
- 字幕时间轴与 `player.js` 中 `SUBTITLES` 一致；独立字幕文件方便二次翻译或剪辑。

## 动态舞台源文件

`player.html`、`player.css`、`player.js` 和 `render-frames.mjs` 是宣传片的可编辑源文件。直接在浏览器中打开 [`player.html`](./player.html) 可无声预览动画（默认自动播放）；加 `?t=21.5` 可跳到指定秒数；加 `?capture=1` 会暂停在时间线起点，供逐帧渲染调用。

```powershell
# 需先 npm install，并准备可用的 Chrome 或 CHROME_CDP_URL
node promo/render-frames.mjs --fps 30 --out ../promo-build/frames
```

逐帧渲染完成后，用 FFmpeg 将 JPEG 序列与 BGM 合成为 H.264/AAC MP4（30 fps、1680 帧、yuv420p / BT.709、AAC 256 kbps）。背景音乐为原创程序合成，不含人声；独立音轨见 [`DeepSleep-Promo-BGM.m4a`](./DeepSleep-Promo-BGM.m4a)。
