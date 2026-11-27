# AGENTS.md — 比赛 Agent 配置存档 v2.4

> 最近核验：2026-11-27
> 当前账户：5857187
> 策略版本：2.4.0
> 执行原则：系统只计算、只建议、只预览；执行权永远在用户手中。

## 0. 账户与证据口径

- 比赛账户只使用 **5857187**。
- 旧账户只保留已归档的战略行为结论；当前持仓、订单、仓位和绩效不得混入旧账户明细。
- 有用 K 线缓存全部保留，哈希见 `analysis/INTRADAY_MODEL_REVIEW_2026-11-25.md`。
- 11-25 本地只读实测：NAV/cash $187,462.536，购买力 $374,925.072，持仓 0，`source=cli_poll`，账户刷新 `cadenceMs=1000`。
- 快照 NAV、截断腿样本毛利、FIFO 诊断不是完整账户绩效；当前绩效仍标 **UNRECONCILED**。

## 1. 当前云端资源（Forward Mode）

| 资源 | ID | 当前状态 |
|---|---|---|
| 协调者 Template | `tmpl_07cf25f8a0e35cdf67592774` | active；当前 E2E 使用协调者 v9 / runtime 11，量化 v6 / 风控 v5 |
| 量化巡逻 Template | `tmpl_98cad6edb3aa442af1a91cf7` | active；点击制分析为主，定时巡逻仅保留历史配置 |
| 量化建模子 Agent | `agent_00wflfps12sxs2o560ap` | v6，MCP 默认拒绝+只读白名单 |
| 风控审计子 Agent | `agent_00wflfq3h3cowgic0kji` | v5，MCP 默认拒绝+账户只读白名单 |
| Vault | `vault_00wfl26zpuyo178aiszi` | 新 OAuth 已绑定；云端只读回读 5857187 成功 |
| Identity | `idn_683e075e576559731243ff64` | active |
| Environment | `env_00vvwwvk67im955wyolf` | active |

旧 managed Agent/Template 仅保留历史，不再作为当前 Forward 编排的算术来源。

## 2. 单一规则来源

- 本地共享配置：`config/trading_policy.json`。
- TypeScript：`src/lib/risk/position-plan.ts`。
- Python：`scripts/quant_core.py`。
- 云端：协调者/量化/风控 system prompt 已内联同一 v2.4 公式。
- 本地 `军师AI系统v2/skills/military-advisor-unified.SKILL.md` 已升级，包含 price-in 反向研判和动态退出规则。

## 3. 动态仓位计划（唯一算术口径）

```text
positionValue = abs(quantity) × vehiclePrice × multiplier
scale = clamp(40000 / positionValue, 0.5, 3)
adjustedPct = basePct × scale
direction 只应用一次
```

- ETF：基础 TP/SL ±1.5%×scale；Runner 激活/回撤均 2%×scale；11 分钟时间止损不缩放。
- **$20,000 ETF：scale=2，TP/SL=±3%，Runner=+4%/+4%，TP/SL 美元目标 $600。不得写成 +6%。**
- 期权：1 张=100 股；partial 10%×scale；Runner 回撤 8%×scale；主止损=正股论点位；disaster 10%×scale。
- 默认建议仓位 NAV 4%；单票 20%、总敞口 80%、回撤 10% 警报、每日 +15% 收手、15:50 ET 强平提醒。
- 官方限制：每日成交 200 单；同时持仓 ≤100；单票敞口 ≤40% 总资产（仅价格变动或行权导致超限除外）；股价 ≥$1；市值 ≥$5 亿；04:00–20:00 ET。官方没有每日 1,000 张期权限制。股票/ETF $40k 名义上限是内部风控，不是官方规则。

## 4. 物理只读权限

| 角色 | MCP 默认 | 白名单 |
|---|---|---|
| 协调者 | `always_deny` | 7 个行情/新闻工具 + 4 个模拟盘只读账户工具 |
| 量化 v6 | `always_deny` | history kline、stock quote、market state、account list、cash info、position list |
| 风控 v5 | `always_deny` | account list、cash info、position list、history order list |
| 量化巡逻 Template | `always_deny` | 5 个行情工具 + 3 个模拟盘只读账户工具 |

下单、改单、撤单、确认、全平工具不在云端配置白名单内。任何 BUY/SELL 建议必须经风控子 Agent 审核，VETO 不得推荐。

## 5. 定时任务（Asia/Shanghai）

| ID | 名称 | Cron | 状态 |
|---|---|---|---|
| `sched_f6ab240df5804836bbfdc61a` | 盘前扫描 v2 | `30 21 * * 1-5` | active |
| `sched_727c65e69f8c93b4eed2e12c` | 量化巡逻晚段 | `0 22,23 * * 1-5` | active |
| `sched_11742ec586ab2d81833fa516` | 风控巡逻晚段 | `0 22-23 * * 1-5` | active |
| `sched_8e2a321aef94e89a4bf40512` | 量化巡逻凌晨段 | `0 0,2,4 * * 2-6` | active |
| `sched_7e64690c152de206bea0f5d1` | 风控巡逻凌晨段 | `0 0-4 * * 2-6` | active |
| `sched_13e7ffbcb6fb83a712d4c0bd` | 盘后复盘 v2 | `30 5 * * 2-6` | active |

历史 409 idempotency-key 冲突全部保留；手动运行 `srun_74eb925a243e81f6673ac5eb` 已成功。未来 cron 稳定性尚未证明，禁止宣称“永久修复”。

## 6. 本地 Dashboard

- Next.js 16 + TypeScript + Tailwind + Prisma SQLite；当前生产端口 3100。
- 账户/持仓每秒读取；行情和账户使用独立 3 秒新鲜度窗口，服务端合并 in-flight 请求。
- OpenD 推送优先，失败降级 CLI 轮询；账户 RPC 失败不能被新鲜行情时间戳掩盖。
- 量化分析为**分别点击 QQQ / SPY**，不是后台持续扫描；每次点击绕过行情/K线/tick缓存，只使用新鲜1秒K线，缺失或过期即停止，禁止1分钟回退。本地实时风控 UI 不依赖云端巡逻频率。
- Dashboard 为横向单屏三栏终端，各面板内部滚动；账户/持仓仍每秒刷新，紧急平仓常驻 header。
- 动态 TP/SL、Runner、MFE/MAE、daily peak 和 partial-TP 状态持久化到 `runtime_state.json`。
- 下单为 preview → 一次性 pendingId → 用户 execute；30 秒计划新鲜度、5 分钟 pending TTL、2% 价格漂移拒绝。
- 每日成交硬上限为 200 个**有成交的不同 order_id**（`cum_qty > 0`），按精确 ET 自然日统计；部分成交只计一单，零成交撤单不计。preview/execute/紧急全平共用服务端全局锁与持久化 reservations，覆盖历史延迟、超时和重启；订单历史不可验证时 fail-closed 阻止新提交。状态只读展示在 Dashboard 与 `/api/risk/daily-fill`。
- CLI 使用 `execFile` 参数数组，不再 shell 拼接用户文本。

## 7. QCA 运行与日志真实性

- 当前版本完整只读 E2E：`sess_00wnhpclzjd35w26d93e`。协调者 v9 → 量化 v6 + 风控 v5，真实回读账户 5857187，最终 WAIT / VETO，零订单；证据见 `evidence/qca/2026-11-26/qca_e2e_session.json` 与 `qca_e2e_events.json`。
- 早期 E2E `sess_00wjb7z39g7peyinoy6n` 因 `billing_error / Qoder error 112` 中断，保留为历史部分成功+终态失败证据，不改写为成功。
- 手动量化巡逻：`srun_74eb925a243e81f6673ac5eb` / `sess_00wjbazf3er5sx1qnqe8`，真实完成。
- 只有 top-level `session.status_idle` 完成协调者回合；`session.thread_status_idle` 和 interim `agent.message` 不算最终答复。
- `session.error`，尤其 `billing_error`，必须原样呈现并进入本地 fallback。
- 禁止编造运行、成交、工具结果或 Agent 对话；缺失数据标 `[数据不可用]`。

## 8. moomoo 工具链与数据缺陷

- 本地 MCP 断开原因：授权状态过期/无效，表现为 `needs-auth` / `reauth_required`；不是策略代码导致。
- 云端 Vault OAuth 已由用户重新 Connect，当前版本 E2E 已完成真实账户、行情、量化与风控只读回读。
- 本地 CLI 是 Dashboard 的 broker 数据入口；Moomoo 凭证只保存在 CLI token store，不进入仓库。
- 2026-11-26 E2E 发现并披露了休市 phase、异常行情时间、旧 microstructure 与 tick 缺失问题；相关修复见任务 #36，历史证据保留原始记录。

## 9. 证据文件

- `evidence/qca/2026-11-25/export_manifest.json`：原始导出及完整性/隐私检查。
- `evidence/qca/2026-11-25/post_update_config_verification.json`：历史配置回读。
- `evidence/qca/2026-11-25/e2e_partial_success_sess_00wjb7z39g7peyinoy6n.json`：历史部分成功与额度失败。
- `evidence/qca/2026-11-26/qca_e2e_session.json`：当前版本 v2.4 完整只读 E2E 元数据。
- `evidence/qca/2026-11-26/qca_e2e_events.json`：当前版本真实工具调用、子 Agent 结果、最终结论与 idle 事件。
- `evidence/local/2026-11-25/readonly_smoke.json`：账户、量化、preview、风控 API 实测；`execution_called=false`。
- `analysis/INTRADAY_MODEL_REVIEW_2026-11-25.md`：11-20/24/25 最细可用数据审计与反事实敏感性。

## 10. 当前边界

- 动态计算、TypeScript/Python 测试、生产构建、本地只读 API 冒烟已通过。
- 当前版本云端 v9/v6/v5 只读 E2E 已完成；未来定时任务稳定性仍需持续观察，不自动重试。
- 完整历史绩效对账仍缺手续费、行权/指派、强平、现金流和连续 NAV；不得把诊断指标包装成业绩。
- README、环境变量样例、Git 忽略规则与公开仓库打包已完成；云端凭证和本地运行状态不进入仓库。
