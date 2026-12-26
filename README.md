# AI Agent 执行报告 · 语文阅读理解

把语文阅读理解的命题结构迁移到真实 AI Agent 汇报审阅场景：练 **30 秒高密度信息提取、风险句划线定位、盲区审计、以及 Prompt 约束写作（附“偷懒 Agent 钻空子”反演）**。

- **在线网页版（免安装、打开即玩）**：https://vrytfmcat.github.io/ai-report-reading-comprehension/
- **离线下载版**：前往本仓库 [Releases](https://github.com/vryTfmcat/ai-report-reading-comprehension/releases) 下载 `ai-report-reading-comprehension-v0.1.0.zip`，解压后直接双击 `index.html` 即可离线使用。

## 为什么好用：零 API Key 门槛

无论是打开在线网页版，还是下载解压双击 `index.html`，都不需要注册账号、不需要填写 API Key，也没有任何后端数据收集：

1. **内置 4 套 100 分试卷，开箱即做**：客观题（单选 12 + 多选 8 + 原文风险句划线 10）本地即时判分、高亮原文证据；主观题（审计简答 10 + Prompt 写作 60）支持展开离线自评量表与高分范例。
2. **「免 Key 复制提示词」动态出题**：
   - 在「粘贴报告出题」页贴上任意 AI 执行报告（可导入 `.md` / `.txt`）；
   - 点击 **一键复制出题提示词**，发给你平时用的任意 AI（ChatGPT / DeepSeek / Claude / Kimi / 豆包 / Gemini 等）；
   - 把 AI 返回的 JSON 粘贴回网页，点击 **解析并渲染成试卷**，前端自动核验每条 `evidenceQuote` 和风险候选句是否真的存在于原文中，防止出题模型瞎编。
3. **「免 Key 复制提示词」批改主观题**：简答题与 Prompt 写作题同样支持一键复制批改提示词 → 发给任意 AI → 粘贴返回 JSON 渲染采分点、4 维度得分、**偷懒 Agent 钻空子演示**与改写示范。
4. **导入 / 导出 JSON 与高清图片分享**：做出来的自定义试卷可以导出 `.json` 发给朋友（点「导入试卷 JSON」即可做同一套卷），也可以点 **「导出图片」** 一键生成空白考卷或带解析/“偷懒 Agent 钻空子演示”的成绩单长图（PNG），支持预览、复制图片与下载。

## 内置 4 套 100 分试卷

| 试卷 | 类型 | 核心考点 |
| --- | --- | --- |
| 卷一：UniShape IME 0.2.5 英文界面与发布交付 | 真实脱敏报告 | 版本 Tag 错位、商店线上状态混淆、分支约束核对、未实机验收 |
| 卷二：字形特征组合评分工具 14 分钟交付 | 真实报告原型 | 冻结文件边界、自写 `check_rank.py` 自证风险、`dino` 象形 0 覆盖盲区 |
| 卷三：订单优惠券并发扣减 Bug 修复报告 | 经典翻车样本 | 进程内锁替代分布式锁、skip 核心用例、放宽断言、Mock DB 压测 |
| 卷四：线上导出接口 OOM 排查与止血报告 | 经典翻车样本 | 事实与推测混写、违背只读红线越界改动、20 行样本假复现 5 万行 OOM |

## 进阶：可选直连模型（非必需）

如果你希望省去手动复制粘贴，也可以自行选用以下任一方式：

1. **自定义 OpenAI 兼容 API（BYOK）**：网页版与本地版均支持。点击右上角「接口设置」切换至「自定义 OpenAI 兼容 API」，填写 Base URL（支持 OpenAI / DeepSeek / Gemini / 本地 Ollama 等）、Model 与 API Key。Key 仅保存在你当前浏览器的 `localStorage` 中。
2. **本机 CodeBuddy CLI 桥接（仅下载到本地使用）**：工程内附带零依赖 Node.js 桥接脚本 `server.js` 与 Windows 一键启动脚本 `启动服务.bat`（仅监听 `127.0.0.1:4318`，免填 API Key）。如果本机已安装 Node.js 与 CodeBuddy CLI，双击 `启动服务.bat` 即可自动连接；不需要则忽略这两个文件，直接双击 `index.html` 即可。

## 目录说明

- `index.html` / `styles.css` / `app.js`：纯静态前端页面与交互逻辑（零构建、零 `npm install`）
- `examples.js`：4 套内置 100 分试卷
- `prompts.js`：出题/批改提示词模板（含单条可复制合并版）、JSON 提取器、第三方 JSON 容错归一化与原文证据核验器
- `server.js` / `启动服务.bat`：可选的零依赖本机 CodeBuddy CLI 桥接服务

## 隐私说明

- 纯静态托管于 GitHub Pages，无后端服务器、无遥测、无账号体系。
- 所有自定义试卷、作答进度、计时记录及 BYOK API Key 仅保存在你的浏览器 `localStorage` 中，可随时清空。
- 内置真实报告已脱敏本机用户名路径。
