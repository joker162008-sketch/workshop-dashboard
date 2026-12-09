# 工坊工作台

GitHub Pages 静态页（`derex.cn.mt`）。`index.html` 使用原生 HTML、CSS、JS。保留 `CNAME`。

## 数据与刷新

- 页面只读同仓 [data/projection.json](data/projection.json)。可见时每 5 秒读取，回到页面立即读取。字段类型见 [schema](data/projection.schema.json)。
- 缺文件、无效数据、缺字段或类型不符时显示「待接入」；源读取失败时，适用位置提示门户或共享仓失败。有效的 `0` 照实显示，空数组显示「暂无」或相应空态。
- 智能体名称、颜色和输入源名称由页面配置。计数、队列状态、周历、待审、日志与周报来自投影；缺 `weekStart` 时用新加坡本周。
- [投影脚本](scripts/projection.mjs) 从门户任务和共享仓队列、提交、台账汇总。源读失败时按字段沿用上一份快照，`sources` 记录状态。门户详情不齐时，沿用已有上传数和门户日志。北极星实际使用数与雷达输入暂无来源。
- [工作流](.github/workflows/projection.yml) 每 15 分钟兜底，也支持手动运行、接收 `workshop_projection_changed`，以及 main 上脚本或工作流更新。仅业务内容变化时提交快照。

## 部署配置

| 大屏仓 Actions secret | 用途 |
| --- | --- |
| `AI_CLUSTER_READ_TOKEN` | 读 `ai-cluster` 的队列、提交和台账。细粒度 Contents: Read-only。 |
| `GONGFANG_REVIEW_ADMIN_TOKEN` | 门户管理员 Bearer 凭据，用于任务列表和详情。 |

两项均未配置时，工作流不提交快照。首次设置后，在 **Actions → 投影 → Run workflow** 选择 `main`。若提交受分支规则阻挡，查看工作流日志，页面会继续使用上一份快照。

门户生产环境和共享仓 Actions 可配置目标为本仓的 `WORKSHOP_DASHBOARD_DISPATCH_TOKEN`（GitHub Contents: Write），用来提前触发投影。事件只传类型。验证上线时核对源变更、Actions、Pages 完成时间和公开域名快照。凭据只放相应 secret 配置。

## 本地验证

```sh
node --test scripts/*.test.mjs
node scripts/validate-projection.mjs data/projection.json scripts/fixtures/*.json
python3 -m http.server 4173
```

打开 `http://127.0.0.1:4173/`。用 `?view=board` 查看运行大屏，用 `?view=report` 查看周报。系统开启减少动态效果时不自动播放。

本仓投影脚本仍生成 v1。校验器兼容 v1 和 v2。v2 可带门户工作者的 `executors` 和 `northStar`，页面仍按共用字段渲染。校验样例见 [scripts/fixtures](scripts/fixtures)，CI 入口见 [check.yml](.github/workflows/check.yml)。
