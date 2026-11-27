# 军师AI 2.3 — 交易策略总览（审阅版）

> 账户：5857187（Moomoo x Qoder AI Paper Trading Agent Challenge）
> 铁律：**系统只计算、只建议、只预览；执行权永远在用户手中。任何订单必须经用户两步确认才报送。**
> 证据口径：当前持仓、订单、仓位和绩效只使用 5857187；旧账户只保留策略行为结论。有用 K 线缓存全部保留。
> 同源配置：`config/trading_policy.json` · `scripts/quant_core.py` · `src/lib/risk/position-plan.ts` · 云端 coordinator v9 / quant v6 / risk v5（策略 v2.4.0）。

---

## 一、系统骨架：两部分 Agent

```text
用户提问 / 点击量化 / 定时触发
              |
              v
        协调者（军师AI）
        意图路由 A/B/C/D
          |              |
    时机类问题       任何 BUY/SELL 呈现前
          v              v
  量化建模 Agent      风控审计 Agent
  VR / OU / z          A账户 / B信号 / C持仓
  信号+动态仓位计划    APPROVE / VETO / REDUCE
          \              /
           v            v
             信号卡片
          只提醒，不执行
                 |
                 v
        用户手动两步确认
                 |
                 v
            moomoo API
```

文件所有权：量化只写 `quant_signals.jsonl`，风控只写 `risk_audit.jsonl`，协调者写 `decisions.jsonl`。APPROVE 与 WAIT 也必须落盘。

---

## 二、Part A — 量化建模 Agent

### 2.1 模型来源

策略由历史交易行为、用户自述和 11-24 新账户样本共同约束：

- 用户将日内价格视为随机游走叠加局部均值回归，因此使用 VR/OU/z 三轴，而不是单一均线。
- 开盘首小时噪声高，默认 WAIT；RANDOM_WALK 必须 WAIT，不得为制造信号放宽阈值。
- 非对称退出源于“小止损、部分止盈、剩余让利润跑”的交易风格。
- 11-24 新账户审计显示，重复重入和 residual 管理比单纯追求更高胜率更重要。

### 2.2 数学核心

**动量差 z-score**

```text
z = (EMA5 - EMA20) / EMA20 / sigma_bar
sigma_bar = std(log returns, 最近30根实际频率K线)
sigma_1min = sigma_bar × sqrt(60 / bar_seconds)
```

**方差比 VR(q)**

```text
VR(q) = Var(q根K线聚合收益) / (q × Var(1根K线收益))
VR < 1：均值回归结构
VR > 1：趋势/漂移结构
VR ≈ 1：随机游走
```

**OU 半衰期**

```text
dp = -kappa × (p - mu) × dt + sigma × dW
half-life_bars = ln(2) / kappa
half-life_minutes = half-life_bars × bar_seconds / 60
```

**Regime**

| 条件 | 判定 | 动作 |
|---|---|---|
| VR5 < 0.8 且 OU 半衰期 < 20min | MEAN_REVERSION | z<-2 考虑 BUY，z>+2 考虑 SELL |
| VR5 > 1.2 且 EMA 背离 > 0.08% | DRIFT | z>+1.5 且 EMA5>EMA20 考虑 BUY；反向考虑 SELL |
| 其他 | RANDOM_WALK | WAIT |

数据前提：至少 60 根有效 K 线。QQQ 与 SPY 必须分别点击分析；每次点击绕过行情/K 线/tick 缓存，请求 370 根新鲜 1 秒 K 线，并只把最后一根 1 秒收盘价作为分析价格。1 秒数据缺失或超过 120 秒即停止分析，禁止用 1 分钟回退制造信号。模型按 `bar_seconds=1` 校准 OU、波动率和年化。已测 QQQ 0DTE 期权合约 1 秒返回 0 根、1 分钟有数据，因此不得把标的 1 秒能力外推为全部期权能力。QQQ 与该期权另实测有最新 tick-by-tick 成交；ticker 按 ET 时段显式选择 BEFORE/NORMAL/AFTER/OVERNIGHT，避免盘前默认读到上一 NORMAL 会话。点击引擎将 tick tape 作为微结构覆盖层（成交方向不平衡、成交强度、延迟 tick 占比），按最新 tick 时间做 120 秒新鲜度门禁，不冒充历史 tick 回测。期权某一时段的 tick 可能为空，空数据不得推断为有成交。

### 2.3 信号规则

```text
休市/盘前或开盘不足60分钟       -> WAIT
VIX>25 且非 MEAN_REVERSION      -> WAIT / 降级
MEAN_REVERSION 且 z<-2          -> BUY 候选
MEAN_REVERSION 且 z>+2          -> SELL 候选
DRIFT 且 z>+1.5 且 EMA5>EMA20   -> BUY 候选
DRIFT 且 z<-1.5 且 EMA5<EMA20   -> SELL 候选
RANDOM_WALK                    -> WAIT
```

所有候选必须附账户快照、动态 plan、数据时间和缺失项；任何 BUY/SELL 呈现前送风控审核。

### 2.4 动态退出计划

```text
positionValue = abs(quantity) × vehiclePrice × multiplier
scale = clamp(40000 / positionValue, 0.5, 3)
adjustedPct = basePct × scale
```

方向只应用一次；BUY 使用 long vehicle，SELL 使用 short vehicle。

**ETF / 杠杆 ETF**

| 参数 | v2.4 规则 |
|---|---|
| 基础止盈 | +1.5% × scale |
| 基础止损 | -1.5% × scale |
| Runner 激活 | MFE ≥ +2% × scale |
| Runner 跟踪 | 峰值回撤 2% × scale |
| 时间止损 | 11 分钟，不缩放 |

**$20,000 ETF 示例：scale=2，TP/SL=±3%，Runner 激活 +4%、回撤 4%，TP/SL 美元目标 $600。不得写成 +6%。**

**期权**

| 参数 | v2.4 规则 |
|---|---|
| 乘数 | 1 张 = 100 股 |
| 部分止盈 | +10% × scale，卖 50% |
| Runner 跟踪 | 峰值回撤 8% × scale |
| 主止损 | 正股论点位失效 |
| 灾难后备 | -10% × scale |

> 11-24 敏感性审计发现：58/64 条期权腿 scale=3，导致 disaster 阈值达到 30%。当前公式已正确实现，但该风险校准仍不理想；任何上限调整必须先补完整数据测试，不能把单日敏感性当成绩效回测。

### 2.5 同步链路

同一个 `position_plan` 同时进入：

- 本地量化信号；
- 云端量化 Agent 输出；
- Dashboard 持仓卡和风险提醒；
- 订单 preview；
- 决策日志和审计证据。

TypeScript 与 Python 测试均锁定 $20k ETF 的 scale=2、TP/SL=3%、Runner=4%、时间止损 11 分钟。

### 2.6 事件仓与 price-in

- 事件仓必须有可验证事件、论点位和失效条件；未证实事件不得当作事实。
- 负面新闻多不等于必然下跌。必须分析已知利空、价格已经跌多少、预期差、波动/期权/资金反应是否已 price in。
- 若证据显示最坏情景已定价且基本面/技术修复，应提出反向交易论点和失效条件；证据不足则 WAIT。
- 上周五 BE call 只是历史样本，不是当前信号。

---

## 三、Part B — 风控审计 Agent

独立于量化 Agent，不被说服，只认真实数据。数据缺失标 `[数据不可用]` 并保守降级。

### 3.1 审计清单

**A 层：账户**

1. 回撤 >10%：新开仓警报/冻结建议。
2. 现金或购买力为负：VETO 新 BUY。
3. 内部单票 ≤20% NAV；总敞口 ≤80% NAV。
4. 股票/ETF 内部名义风控上限 $40k（非官方限制）。
5. 官方：同时持仓 ≤100；单票敞口 ≤40% 总资产（仅价格变动或行权导致超限除外）。
6. 每日成交 ≤200 个有成交的不同 order_id（`cum_qty > 0`），按精确 ET 自然日统计；部分成交只计一单，零成交撤单不计。历史延迟由本地 reservation 覆盖，历史不可验证时服务端 fail-closed 阻止新单。官方没有每日 1,000 张期权限制。
7. 股价 ≥$1；公司市值 ≥$5 亿；04:00–20:00 ET。
8. 每日 +15% 达标：收手提醒，今日不再交易。
9. 15:50 ET 强平清单；3x 杠杆 ETF 不过夜。

**B 层：信号**

- 开盘 60 分钟、RANDOM_WALK、VIX Risk-Off、冷却期、仓位/敞口、官方限制。
- 任何动态 plan 必须按实际仓位金额重算，不能沿用固定百分比。
- 期权主止损优先于灾难后备；不得用宽 disaster 线替代正股论点位。

**C 层：持仓**

- SL 越界、partial-TP、Runner 回撤、时间止损、0DTE 到期。
- 同一 symbol/论点反复重入按 episode 累计风险，不能因短暂归零重置。累计已实现亏损按各笔亏损单向累加，后续盈利不能冲销已触发的亏损预算。
- 行权、指派、强平、公司行动必须进入对账流程。

### 3.2 输出契约

```text
APPROVE / REDUCE / VETO
+ 触发条款
+ API 证据与时间
+ 动态 plan
+ 要求动作（仅 SUGGESTION）
-> risk_audit.jsonl
```

### 3.3 紧急处置

- Dashboard header 常驻紧急全平按钮。
- 弹窗列出全部持仓、现价、市值和浮亏；二次确认后逐笔市价反向单。
- 任何时刻可用，但全部由用户手动触发；云端 Agent 无全平工具。

### 3.4 当前代码状态

已实现：

- 两步确认、一次性 pendingId、5 分钟 TTL、30 秒计划新鲜度、2% 价格漂移拒绝。
- 每日200成交硬上限：完整分页订单历史、ET日界/DST、不同order_id去重、保守本地reservation持久化、并发写全局锁、preview/execute/紧急全平统一fail-closed门禁；Dashboard与只读API展示计数。
- 每秒账户读取、独立行情/账户新鲜度、OpenD/CLI 降级。
- 动态 TP/SL/Runner、MFE/MAE、partial-TP 状态、daily peak 持久化。
- CLI `execFile` 安全参数调用，无 shell 拼接用户文本。
- QCA interim message 不当最终答复；billing error 原样 surfaced。

尚未完成或不应夸大：

- 官方全部硬门禁并未逐项实现；每日200成交上限已服务端强制执行，其余项目前以提醒和用户手动执行为主。
- 当前版本 QCA E2E 已完成：协调者 v9 → 量化 v6 + 风控 v5，真实回读 5857187，最终 WAIT / VETO，零订单；原始证据见 `evidence/qca/2026-11-26/qca_e2e_session.json` 与 `qca_e2e_events.json`。早期 `billing_error` 记录仍保留为历史失败证据。
- 完整账户绩效对账仍缺手续费、行权/指派、强平、外部现金流和连续 NAV。
- 11 分钟盘前分轨、期权 disaster 上限和 episode 硬预算仍属策略研究建议，未在缺乏完整测试时直接改生产参数。

---

## 四、执行安全

1. preview → pendingId → 用户 execute，后台永不自动下单。
2. 确认时价格漂移 >2% 拒绝，要求重新预览。
3. 期权名义按 100 倍乘数计算。
4. 所有请求、拒绝、建议和风控裁决进入日志。
5. 比赛执行只允许 5857187。
6. 云端协调者、量化、风控 MCP 均默认 `always_deny`，只开放只读白名单。
7. PAT、OAuth token、callback URL、Vault 值和 `.env` 内容不得进入聊天、日志或共享文件。

---

## 五、本地实时与云端编排

| 任务 | 当前实现 |
|---|---|
| 账户/持仓 | 每秒读取；行情和账户独立 3 秒新鲜度；服务端合并并发请求 |
| 量化信号 | 用户点击触发；`quant_core.py` 本地引擎，不后台持续扫描 |
| 持仓风险 UI | 本地实时变红/提醒/平仓按钮，不依赖云端巡逻 |
| 盘前扫描 | 北京 21:30，协调者 |
| 云端量化定时 | 已停用；晚段/凌晨资源改为 manual，仅允许明确手动触发 |
| 风控巡逻 | 北京 22–23 点、0–4 点，协调者委派风控 v5 |
| 盘后复盘 | 北京 05:30，协调者 |

云端配置：

- 协调者 Template v9，pin 量化 v6 / 风控 v5。
- 量化点击建模 Template v2.4；两个量化 Schedule 已改为 manual，`upcoming_runs_at=[]`。
- 所有运行 Template/Agent 已解绑旧自定义 Skill；system prompt 是唯一规则来源。
- 本地 moomoo MCP 因授权过期处于断开状态；本地 CLI 可用。
- 云端 Vault OAuth 已刷新并真实回读 5857187；当前版本 E2E 已完成并保留真实工具调用、量化/风控输出与最终 WAIT / VETO。早期 `billing_error` 终态保留在 11-25 证据中，未改写为成功。

---

## 六、11-24/25 新账户建模审计

详见 `analysis/INTRADAY_MODEL_REVIEW_2026-11-25.md`。

- QQQ/SPY 实时 1 秒 K 线已实测可用，点击引擎已接入；QQQ/期权最新 tick-by-tick 成交也已实测并作为微结构覆盖层。ticker 现按 ET 时段显式选期，盘前实测返回当前 BEFORE tick；新鲜度仍按最新 tick 时间判定。历史回放缓存仍为 1 分钟，ticker 未暴露历史 tick 分页。
- 11-24 截断样本 79 腿、62 胜 17 负、毛利 +$15,611.66；不是账户总绩效。
- 完整导出 244 笔订单、188 笔成交；11-24 有 124 笔成交。分析样本遗漏后续 P639 订单。
- FIFO 诊断 -$69,673.887 与 NAV $187,462.536 尚未对账，禁止宣称完整收益/Sharpe/Sortino/最大回撤。
- C640 20 腿/250 张、P641 11 腿/550 张，突出 episode 级风险预算缺口。
- v2.3 反事实：期权样本净变化 -$1,046 到 -$1,183.50；股票/ETF 11 分钟盘前重放是主要负面影响。
- 11-25 本地腿样本为 0，不能伪造该日交易模型。

---

## 七、证据与运行真实性

- `evidence/qca/2026-11-25/export_manifest.json`：原始导出、解析和隐私检查。
- `post_update_config_verification_v2_4.json`：v9/v6/v5 当前配置回读。
- `e2e_partial_success_sess_00wjb7z39g7peyinoy6n.json`：真实工具工作 + 终态 `billing_error`。
- `manual_quant_run_srun_74eb925a243e81f6673ac5eb.json`：真实完成的量化巡逻。
- `evidence/local/2026-11-25/readonly_smoke.json`：账户/量化/preview/风控 API 实测，未执行订单。
- `evidence/local/2026-11-25/kline_resolution_readback.json`：QQQ/SPY 1 秒与已测期权 1 秒/1 分钟真实回读。
- `evidence/local/2026-11-25/ticker_resolution_readback.json`：QQQ 当前 BEFORE tick、已测期权最新 tick 能力与空时段回读。
- `evidence/local/2026-11-25/quant_1s_runtime_verification.json`：生产量化端点实际使用 370 根 1 秒 QQQ/SPY K 线。
- `evidence/local/2026-11-25/account_performance_capability_readback.json`：官方账户命令面、快照字段与完整绩效缺失项。
- 只有 top-level `session.status_idle` 完成协调者回合；child-thread idle 不算。
- 历史 409、额度失败、数据缺失全部保留，不改写为成功。

---

## 八、参数速查

```text
POSITION_REF_USD = 40000
SCALE = clamp(40000 / positionValue, 0.5, 3)
ETF: ±1.5% × scale / Runner 2% × scale / 11min
$20k ETF: ±3% / Runner +4% / 美元TP/SL $600
OPTION: partial 10% × scale / trail 8% × scale
        主止损=正股论点位 / disaster 10% × scale / multiplier=100
DAILY_TARGET = +15% (official baseline unavailable: measured since first NAV observation)
SINGLE_POSITION = 20% NAV
TOTAL_EXPOSURE = 80% NAV
DRAWDOWN_ALERT = 10%
FORCE_FLAT = 15:50 ET
COOLDOWN = 两次止损后10分钟；库存归零不重置episode
EPISODE_BUDGET = 累计入场≤80% NAV / 累计已实现亏损≤10% NAV
WORKFLOW = 盘前Advisor宏观→手动ETF/股票；开盘后分别点击QQQ或SPY获取新鲜1秒建模→手动期权
OFFICIAL: 200成交单/日 / 100持仓 / 单票40%总资产 / 股价$1 / 市值$5亿 / 04:00-20:00 ET
INTERNAL: 股票/ETF名义$40k / 单票20%NAV / 总敞口80%NAV
```

*版本 2.4 · 2026-11-25 · 与 `trading_policy.json`、TypeScript、Python、云端 system prompt 同步。*
