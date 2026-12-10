# 工坊工作台

GitHub Pages 静态站（`derex.cn.mt`）。页面只有 `index.html`，动效用原生 CSS / JS。

视觉对标「Grok Bot 工作台」：浅色粉彩底、白色大圆角卡片、总协调节点连到各智能体、流动光点，以及搭建 / 运行 / 改造三段动效。大屏按 16:9 横排，窄屏改为纵向堆叠。

## 数据铁律

所有数字和状态只来自同仓 `data/projection.json`（门户状态 + 共享仓回执的自动投影，v4 单 B）。页面 `fetch` 这个文件，约每 60 秒重读一次。

- 文件不存在、JSON 无效、字段缺失、值为 `null`、类型不符：该处显示 **待接入**。
- 投影由 GitHub Actions 写入。某个源这次没读到时，保留文件里该源上一次的字段，不写 0 冒充，并在 `sources` 记下 `ok` / `error`。两个 secret 都没配时，工作流不提交 `projection.json`。
- 显式空数组是真实空态：周历写「本周无登记勾选」。
- `0` 是合法数字，会照实显示。
- 智能体名单、专属色、输入源名称是静态配置，写在 `index.html` 里。

形状见 [`data/projection.schema.json`](data/projection.schema.json)，`schemaVersion` 只认 1 或 2：

- **v1**：下文「字段对照」里的全部字段，本仓投影脚本产出的就是 v1。v1 不得带 `executors`、`northStar`。
- **v2**：v1 全部字段，外加两个可选段（门户 gongfang-site #17 的常驻工作者写入）。`executors[]` 是执行方自报状态，字段为 `executor`、`state`（working/idle/blocked/offline）、`current_task`（working、blocked 时必填）、`updated_at`（带时区）、`detail_url`（https 或 null）、`stale`；同时带 `sources.executors`，含 `missing`、`invalid`。`northStar` 字段为 `schema`（`north-star/v1`）、`week.start`、`doneThisWeek`、`firstPassRate`（`rate` 0–1，`passed`/`failed`/`decided`）、`inProduction`、`basis`。算不出时整段缺省。智能体卡片优先读取 `executors`（展示状态、当前任务、更新时间与超时标记），缺省时回落到 v1 的 `agents`；`northStar` 目前暂不展示。

校验：`node scripts/validate-projection.mjs [文件…]`（缺省校验 `data/projection.json`）。全部通过退出 0，有不符退出 1，读不到文件退出 2。样例放在 `scripts/fixtures/`：`projection.v1.json` 是 v1 实投影；`projection.v2.json` 与 `projection.v2-executors-missing.json` 用 #17 自测脚本的同一组造数实跑得到，后者是状态目录缺失的情形。工作流 `.github/workflows/check.yml` 在 PR 上跑单测和校验。

投影程序把结果写到 `data/projection.json`（与 schema 同目录），不要改 `CNAME`，也不要另起后端。

## 在跑需求（主区）

首页主角是「在跑需求」进度板，给不懂 IT 的人看：每条需求一行，写需求名、形态、第几步/共 4 步（收到需求 → 制作 → 等确认 → 完成）、一句人话状态、在谁手上、已等多久；超期标红并写「卡住了，已等 X，卡在……」。排序：超期在前，再按已等时长倒序。顶部「数据更新于 HH:MM」取 `generatedAt`（新加坡时间）。

- 数据只读 `portal.tasks[]`；缺这一段显示「在跑需求待接入」，空数组显示「现在没有在跑的需求」。
- 门户环节到步骤的映射表写在 `index.html` 的 `requirements:begin` 块（`STEPS`），表外环节照原词显示，不吞掉。
- 主区文字只许大白话：不出现提交号、PR 号、内部任务号、开关名、接口路径、门户环节原词。
- 事件链与实时执行日志不上屏；投影里的 `events`、`log` 照常生成保留，供排障。
- 门户卡直接读投影：有 `portal` 段就显示「正常」「门户正常，在产 N 件」（`counts.inProduction`）和「数据更新于 HH:MM」（`sources.portal.at`，缺省用 `generatedAt`）；`sources.portal.status` 为 `error` 时显示「卡住」；没有 `portal` 段才显示待接入。
- 执行方卡片是次区，只显示名字、状态、一句任务、更新时间（超 30 分钟没更新会标出）。

## 静态配置（不是投影）

| 位置 | 内容 |
| --- | --- |
| 总协调节点 | 万物生 |
| 智能体 | Devin 开发、Grok 出图/渲染/配音、Codex 文档、Serena 声线、Modal 口型动画、Pax 3D 资产、门户 收单/终审 |
| 左栏输入 | 门户新单、怡宝上传素材、雷达选题 |
| 阶段页签 | 搭建、运行、改造（只切换视图，不产生数字） |
| 周历日期 | 缺 `weekStart` 时用新加坡当日所在周 |

输入源副标题「收单 / 素材 / 选题」也是静态角色名。投影若提供 `hint`，才换成那句真实短句。

## 字段对照

投影里没有这些字段时，页面显示「待接入」。

| 界面 | 字段 |
| --- | --- |
| 在跑需求 | `portal.tasks[]` 的 `topic`、`format`、`status`、`stayText`/`stayMinutes`/`enteredAt`、`overdue`/`red`、`claim.claimed` |
| LIVE 红点 | `generatedAt` 能解析才点亮；否则该徽标为「待接入」 |
| 投影时间 | `generatedAt` |
| 北极星 | `counts.northStarUsed`（本周终验通过且实际使用数） |
| 在产 | `counts.inProduction` |
| 待初审 | `counts.awaitingFirstReview` |
| 待终审 | `counts.awaitingFinalReview` |
| 输入源件数 / 在接 | `inputs[].count` / `inputs[].active`（id：`portal-orders`、`yibao-uploads`、`radar`） |
| 智能体状态勾与标签 | `agents[].status` |
| 智能体在做什么 | `agents[].task` |
| 万物生一句现状 | `coordinator.line`；`coordinator.status` 只控制节点是否加强光 |
| 周历勾选 | `calendar[]` 的 `date` + `mark`（`done` 打勾，`active` 圆点） |
| 用户初审卡 | `approvals.userFirst`（`waitingOn`、`title`、`waitingSince`、`count`、`detail`） |
| 怡宝终审卡 | `approvals.yibaoFinal`（同上） |
| 周报有效交付 | `weeklyReport.effectiveDeliveries` |
| 周报一次通过率 | `weeklyReport.firstPassRate`（0–1；超出区间则原样显示、不加百分号） |
| 周次 | `weeklyReport.weekId` |

状态取值：`running` / `done` / `waiting` / `blocked` / `idle`，也认「在跑、已完成、等待、卡住、空闲、已启用」。只有 `running` 与 `done` 会把状态勾翻绿。

## 定时投影

工作流 `.github/workflows/projection.yml` 约每 15 分钟跑一次，也可以手动触发。脚本是 `scripts/projection.mjs`，只用 Node 内置能力。内容（不算生成时间）有变化才提交回 `main`。

需要在 **本仓** 配两个 Actions secret：打开 GitHub 上的 `joker162008-sketch/workshop-dashboard` → **Settings → Secrets and variables → Actions → New repository secret**。

| Secret | 最小权限 | 用来读什么 |
| --- | --- | --- |
| `AI_CLUSTER_READ_TOKEN` | 细粒度个人访问令牌，只勾选仓库 `joker162008-sketch/ai-cluster`，权限 **Contents: Read-only** | `queue/`、最近提交、`handoffs/WORKSHOP-LEDGER.md` |
| `GONGFANG_REVIEW_ADMIN_TOKEN` | 门户工坊管理员 Bearer 原文（服务端存的是它的 SHA-256，这里填原文） | `GET https://gongfang-site.amplify.app/portal/workshop` 任务列表，以及单条任务详情里的素材和状态日志 |

配好后：本仓 **Actions → 投影 → Run workflow**，选 `main` 再运行。成功且数据有变化时，会多一个「更新工坊投影」提交。若 main 开了分支保护、不允许 Actions 推送，需要给 `github-actions[bot]` 放行，否则提交步骤会失败，页面仍停在上一次投影。

字段从哪来、哪些仍会待接入，见脚本注释和下面这张表。单测：`node --test scripts/*.test.mjs`。

| 投影字段 | 数据源 | 读不到时 |
| --- | --- | --- |
| `agents` 里的 grok / devin / pax | 队列 `executor`：r740→Grok，devin→Devin，pax→Pax；status pending/claimed/done/failed | 队列失败则保留上次的智能体；读到了但没有该 executor 才省略该智能体 |
| `coordinator` | 队列里优先级最高的一单 | 队列失败则保留上次的总协调 |
| `log` 的 commit、`events`、`calendar` | ai-cluster 最近 15 条提交 | 提交列表失败则保留上次的事件、周历和提交日志（不写成「暂无」） |
| `log` 的 handoff | 提交碰到 `handoffs/results-*`，或队列补丁把 status 改成 done | 没有这类提交就不写这一条 |
| `weeklyReport` | 台账里仅当存在完整的 `<!-- projection-weekly -->` 块 | 台账文件读失败则保留上次周报。文件读到了但没有这块，仍省略 |
| `counts.inProduction` | 门户状态 处理中、生产中、修改中 | 门户失败则保留上次的 `counts`；没有上次值才省略 |
| `counts.awaitingFirstReview` | 门户状态 待初审 | 同上 |
| `counts.awaitingFinalReview` | 门户状态 待终审 | 同上 |
| `approvals.userFirst` / `yibaoFinal` | 待初审等用户，待终审等怡宝；开始时间优先用状态日志，否则用 `updated_at` | 门户失败则保留上次的审批；没有上次值才省略 |
| `inputs` portal-orders | 状态为已提交或待初审的任务数 | 门户失败则保留上次的输入 |
| `inputs` yibao-uploads | 任务详情里的 `media.items` 条数；列表接口本身不带素材，要逐条详情都成功才写 | 详情不齐则保留上次的上传数 |
| `log` 的 portal | 任务详情里的 `status_log` | 详情不齐则保留上次的门户日志。和提交日志合并时各自先留位置，避免被前 20 条提交挤掉 |
| `sources` | 每个源的 `status`（ok/error）、`message`、`at` | 只追加。失败原因的响应片段打在工作流日志里，不写进这个文件 |

这些字段没有数据源，投影程序不会写，页面保持待接入：`counts.northStarUsed`（「实际使用」没有登记）、`inputs` 的 radar、Serena / Modal / Codex 的状态（队列没有这些 executor）。

## 本地查看

```bash
python3 -m http.server 4173
```

打开 `http://127.0.0.1:4173/` 会自动播放搭建 → 运行 → 改造，最后收束到北极星周报。`?view=board` 直接停在运行全貌，`?view=report` 打开周报。系统开启「减少动态效果」时不自动播放。


### 事件刷新（保留定时兜底）

- 大屏仓的脚本或投影工作流合并到 `main` 时自动重跑。门户成功写入和共享仓 `queue/**` 更新可发送 `workshop_projection_changed`；事件正文只有类型，不包含任何任务数据或令牌。
- 启用事件源：把仅允许对 `workshop-dashboard` 执行 GitHub repository dispatch 的细粒度凭据（GitHub 要求目标仓 Contents: Write）配置为门户 Amplify production 和共享仓 GitHub Actions 的 `WORKSHOP_DASHBOARD_DISPATCH_TOKEN`。不替换既有读取凭据，不在仓库或聊天存放原文。没配置时仍走定时／手动同步。建议分别发短期、独立凭据。
- 浏览器可见时每 5 秒读一次静态 JSON，回到页面立即读，不直接访问门户。触发不等于上线：验收需比对源变更时间、Actions 和 Pages 完成时间，并从公开域名读到对应快照。
