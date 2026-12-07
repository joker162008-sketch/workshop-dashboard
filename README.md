# 工坊工作台

GitHub Pages 静态站（`derex.cn.mt`）。页面只有 `index.html`，动效用原生 CSS / JS。

视觉对标「Grok Bot 工作台」：浅色粉彩底、白色大圆角卡片、总协调节点连到各智能体、流动光点，以及搭建 / 运行 / 改造三段动效。大屏按 16:9 横排，窄屏改为纵向堆叠。

## 数据铁律

所有数字和状态只来自同仓 `data/projection.json`（门户状态 + 共享仓回执的自动投影，v4 单 B）。页面 `fetch` 这个文件，约每 60 秒重读一次。

- 仓里**还没有**这份投影。请不要提交带数字的占位 JSON。
- 文件不存在、JSON 无效、字段缺失、值为 `null`、类型不符：该处显示 **待接入**。
- 显式空数组是真实空态：事件链写「暂无事件」，日志写「暂无回执」，周历写「本周无登记勾选」。
- `0` 是合法数字，会照实显示。
- 智能体名单、专属色、输入源名称是静态配置，写在 `index.html` 里。

形状见 [`data/projection.schema.json`](data/projection.schema.json)。投影程序把结果写到 `data/projection.json`（与 schema 同目录），不要改 `CNAME`，也不要另起后端。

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
| LIVE 红点 | `generatedAt` 能解析才点亮；否则该徽标为「待接入」 |
| 投影时间 | `generatedAt` |
| 北极星 | `counts.northStarUsed`（本周终验通过且实际使用数） |
| 在产 | `counts.inProduction` |
| 待初审 | `counts.awaitingFirstReview` |
| 待终审 | `counts.awaitingFinalReview` |
| 输入源件数 / 在接 | `inputs[].count` / `inputs[].active`（id：`portal-orders`、`yibao-uploads`、`radar`） |
| 智能体状态勾与标签 | `agents[].status` |
| 智能体在做什么 | `agents[].task` |
| 智能体标签 | `agents[].chips`（可选，缺了不显示这一行） |
| 万物生一句现状 | `coordinator.line`；`coordinator.status` 只控制节点是否加强光 |
| 周历勾选 | `calendar[]` 的 `date` + `mark`（`done` 打勾，`active` 圆点） |
| 事件链 | `events[].at` / `title` / `detail` |
| 用户初审卡 | `approvals.userFirst`（`waitingOn`、`title`、`waitingSince`、`count`、`detail`） |
| 怡宝终审卡 | `approvals.yibaoFinal`（同上） |
| 实时执行日志 | `log[].at` / `kind` / `text`（`commit` 仓提交、`portal` 门户状态、`handoff` 回交登记） |
| 周报有效交付 | `weeklyReport.effectiveDeliveries` |
| 周报一次通过率 | `weeklyReport.firstPassRate`（0–1；超出区间则原样显示、不加百分号） |
| 周次 | `weeklyReport.weekId` |

状态取值：`running` / `done` / `waiting` / `blocked` / `idle`，也认「在跑、已完成、等待、卡住、空闲、已启用」。只有 `running` 与 `done` 会把状态勾翻绿。

## 本地查看

```bash
python3 -m http.server 4173
```

打开 `http://127.0.0.1:4173/` 会自动播放搭建 → 运行 → 改造，最后收束到北极星周报。`?view=board` 直接停在运行全貌，`?view=report` 打开周报。系统开启「减少动态效果」时不自动播放。
