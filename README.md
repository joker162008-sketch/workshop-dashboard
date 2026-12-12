# 工坊工作台

GitHub Pages 静态站（`derex.cn.mt`）。页面只有 `index.html`，动效用原生 CSS / JS。

视觉对标「Grok Bot 工作台」：浅色粉彩底、白色大圆角卡片、总协调节点连到各智能体、流动光点，以及搭建 / 运行 / 改造三段动效。大屏按 16:9 横排，窄屏改为纵向堆叠。

## 数据源

浏览器直接读取门户的公开只读投影 `https://gongfang-site.amplify.app/portal/workshop/projections/dashboard`。门户状态变更和工作者巡检更新该投影。请求失败或字段缺失时，页面显示「待接入」。

留存的 v1 / v2 示例和 schema 用于校验大屏的数据契约。执行 `node --test scripts/*.test.mjs` 和 `node scripts/validate-projection.mjs` 运行检查。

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

## 本地查看

```bash
python3 -m http.server 4173
```

打开 `http://127.0.0.1:4173/` 会自动播放搭建 → 运行 → 改造，最后收束到北极星周报。`?view=board` 直接停在运行全貌，`?view=report` 打开周报。系统开启「减少动态效果」时不自动播放。
