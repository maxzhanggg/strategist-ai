# 比赛账户 5857187：11-20/24 日内交易建模审计（11-25 本地零腿）

**审计日期：2026-11-25**
**策略版本：v2.4.0**
**数据账户：5857187**
**执行状态：只读审计；未调用任何下单、改单、撤单、确认或全平工具。**

## 一、结论先行

这份审计能支持“交易行为建模”和“策略敏感性分析”，不能支持“账户已经赚到 $187,462”或“当前 FIFO 盈亏就是完整账户绩效”。

核心结论：

1. **QQQ/SPY 底层实测支持 1 秒 OHLCV；已测期权合约的 1 秒请求返回 0 根、1 分钟请求有数据。QQQ 与该期权还实测返回真实 tick-by-tick 成交。** 点击引擎已接入 1 秒底层 K 线和最新 tick tape；ticker 按 ET 时段显式选择 BEFORE/NORMAL/AFTER/OVERNIGHT，避免盘前默认读到上一 NORMAL 会话。ticker 只暴露最新成交、未暴露历史 tick 分页，因此历史回放缓存仍是 1 分钟。K 线或最新 tick 都不能替代完整历史成交路径。
2. **`legs_5857187.json` 共 116 腿：11-20 为 14 腿、11-23 为 23 腿、11-24 为 79 腿、11-25 为 0 腿。** 本次建模范围明确包含 11-20 与 11-24；11-25 没有本地决策样本，不能用相邻日期补造。
3. **11-20 的 14 腿截断重建样本全部为期权，8 胜 6 负，样本毛利 -$27,403.80。** 共 3,121 张合约、入场名义 $998,443.40；入场 11:36:21–13:02:12 ET，持仓中位数 33 秒。该数字包含跨到 11-23 才退出的 BE 部分合约，不是 11-20 当日已实现收益。
4. **11-24 的 79 腿截断样本共 62 胜 17 负，样本毛利 +$15,611.66**；其中期权 +$14,667.30，股票/ETF +$944.36。这是不完整、依赖成交重建方法的样本，不是账户总收益。
5. **完整订单导出有 244 笔唯一订单、188 笔成交；按 ET 成交日分别为 11-20 26 笔、11-23 38 笔、11-24 124 笔。** 两个分析订单文件字节相同，仅含 219 笔订单、169 笔成交，遗漏 25 笔后续 P639 订单（其中 19 笔成交），因此不能用截断样本代替完整账户表现。
6. **完整审计 FIFO 诊断为 -$69,673.887，账户快照 NAV 为 $187,462.536，FIFO 状态仍为 UNRECONCILED。** 当前证据禁止宣称完整 NAV 收益、Sharpe、Sortino 或最大回撤。
7. **v2.3 的小仓位百分比缩放在期权上多数把 partial/disaster 阈值放大到 30%。** 64 条 11-24 期权腿中 58 条 scale 触及上限 3；这会保护部分盈利腿，但也让 4 条亏损 C640 腿走到约 -30%。
8. **最突出的执行问题不是单纯“卖得太早”，而是同一论点反复加仓/重入缺少 episode 级风险预算。** 11-20 的 C703/C702 与 11-24 的 C640/P641 都说明必须按聚合仓位和聚合亏损管理，不能按每笔订单重置风险状态。
9. **11 分钟时间止损对 11-24 盘前股票/ETF 样本伤害最大。** 盘前股票样本实际 +$813.68，按每腿 11 分钟重放仅 +$44.78；这支持把盘前 event/swing 与 RTH scalp 分开，而不是对所有仓位无差别套用 11 分钟。

## 二、证据范围与数据质量

### 2.1 输入文件

- `analysis/orders_5857187_US.json`
- `analysis/orders_5857187_US_OPTION.json`
- `analysis/legs_5857187.json`
- `analysis/klines_1min.json`
- `analysis/opt_klines_1min.json`
- `config/trading_policy.json`
- `evidence/2026-11-25/new_account_audit.json`
- 补充只读核对：`evidence/2026-11-25/orders_raw.json`、`positions_snapshot.json`、`evidence/local/2026-11-25/kline_resolution_readback.json`

### 2.2 必须保留的限制

- 两个订单分析文件字节相同，均含 219 笔唯一订单、169 笔成交；它们不是独立分区。
- 完整原始订单导出为 244 笔唯一订单、188 笔成交；分析文件遗漏 25 笔 `QQQ261124P639000` 后续订单，其中 19 笔成交，更新时间跨 12:53:54–13:02:51 ET。11-20 的 26 笔成交则全部包含在分析订单文件中。
- 原始订单的 `create_time` / `update_time` 都是 16 位 epoch microseconds。必须先执行 `datetime.fromtimestamp(int(value)/1_000_000, timezone.utc).astimezone(ZoneInfo("America/New_York"))`，再按 ET 日期分组；本次成交日使用 `update_time`。
- `legs_5857187.json` 共 116 腿：11-20 为 14 腿、11-23 为 23 腿、11-24 为 79 腿、11-25 为 0 腿。**没有 11-25 本地决策样本可建模。**
- 11-24/25 样本中没有 BE 入场；11-20 的 `BE261127C147000` 只作为历史成交数据纳入，**不得表述为当前信号或当前交易建议**。
- QQQ/SPY 实时 1 秒能力与 QQQ/期权的最新 tick-by-tick 能力已只读验证；盘前 QQQ 的 BEFORE tick 已由生产端点实测。本报告的历史 MFE/MAE 仍使用已保存的 1 分钟缓存，未重写缓存。期权 1 秒 K 线或某一时段的 tick 能力不能由底层标的或其他时段的 ticker 结果外推。
- 缺少手续费、到期/行权/指派、强平、外部现金流和连续 NAV，不能计算可信的完整账户风险调整收益；成交匹配的 **FIFO 仍为 UNRECONCILED**。
- 已检查官方 `moomoo account --help`：`cash-logs`、`funds`、`list` 都存在；`deal history` 与 `order fees` 也存在。但当前 OAuth `trade=false`，这三类读取均返回 `PERMISSION_DENIED HTTP 403`。`funds` 是当前快照，未找到历史 NAV/对账单接口。Dashboard 的日收益基准是 ET 当日首次有效 NAV 观测，不是官方前收或比赛起始 NAV，因此界面已标为“Since first observation”。
- 就 11-24 P639 覆盖而言，股票缓存的有效 extended-session OHLC 大多只到 12:54–12:55 ET；期权缓存大多到 12:59–13:01 ET。P639 后续成交到 13:02:51 ET，未被完整覆盖。

### 2.3 缓存完整性

11-20 缓存已独立核对存在：`opt_klines_1min.json` 含本报告的六个期权 symbol，BE 期权含 11-20 与 11-23；`klines_1min.json` 的 `US.SPY` / `US.BE` 均含 11-20。本次没有重写缓存，也没有新增 11-20 MFE/MAE 或策略反事实数字；第四、五节的原 11-24 分析保持原口径。

原始 K 线缓存未修改，SHA-256 已独立复算：

| 文件 | SHA-256 |
|---|---|
| `klines_1min.json` | `12ae804030a024131c47dd36446525bfa39b226fa54ab3331269790f7ec12be2` |
| `opt_klines_1min.json` | `bd615b6e8a6e33b8bfadb645d0ae9e73f0c84d9ca0de6a68d1f6305d7cb2e3de` |
| `legs_5857187.json` | `045aa974975d157715e566aedf4f5088e2ccd9db81095f6a31462e783bf66e1a` |

## 三、11-20 实际交易行为、episode 集中度与绩效边界

口径：按 `entry_t` 的 ET 日期选取 11-20 腿；样本全部为 LONG 期权。`gross = (exit_px - entry_px) × qty × 100`，`entry_notional = entry_px × qty × 100`，均未扣手续费。BE 腿的退出发生在 11-23，因此下列“11-20 样本”是按入场日归属的重建样本，不是当日现金收益。

### 3.1 样本概况与 symbol/episode 集中度

| 指标 | 11-20 重建样本 |
|---|---:|
| 腿数 | 14 |
| 期权 / 股票及 ETF | 14 / 0 |
| 胜 / 负 | 8 / 6 |
| 胜率 | 57.14% |
| 样本毛利 | -$27,403.80 |
| 期权合约 | 3,121 |
| 入场名义 | $998,443.40 |
| 入场时间 | 11:36:21–13:02:12 ET |
| 持仓中位数 | 33 秒 |

按“同 symbol、相邻入场间隔不超过 30 分钟”归并，11-20 共 6 个 episode；每个 symbol 在当日各自形成一个 episode：

| Symbol / episode | 腿数 | 合约 | 入场名义 | 样本毛利 | 入场跨度 ET |
|---|---:|---:|---:|---:|---|
| `SPY261120C704000` | 2 | 529 | $169,095.30 | +$6,727.90 | 11:36:21–11:38:06 |
| `SPY261120C703000` | 4 | 794 | $254,888.40 | -$21,103.50 | 11:41:15–12:09:42 |
| `SPY261120P703000` | 2 | 610 | $188,997.60 | +$9,496.80 | 11:51:21–11:54:51 |
| `SPY261120C702000` | 3 | 638 | $215,528.20 | -$20,155.60 | 11:57:00–12:13:33 |
| `SPY261120P702000` | 2 | 543 | $163,294.40 | -$13,334.90 | 12:06:15–12:08:24 |
| `BE261127C147000` | 1 | 7 | $6,639.50 | +$10,965.50 | 13:02:12 |
| **合计** | **14** | **3,121** | **$998,443.40** | **-$27,403.80** | — |

- 亏损高度集中：C703 + C702 两个 episode 共 7 腿、1,432 张、入场名义 $470,416.60，合计 -$41,259.10；再加入 P702 后，三个亏损 SPY episode 共 9 腿、1,975 张、入场名义 $633,711.00，合计 -$54,594.00，之后才被盈利腿与 BE 历史腿抵消。
- 13/14 腿为 SPY，合计 3,114 张、入场名义 $991,803.90、样本毛利 -$38,369.30。BE 的 +$10,965.50 明显掩盖了 SPY 子样本的亏损。
- BE 期权原始买入为 47 张，重建腿只匹配其中 7 张；该 +$10,965.50 是历史部分合约重建结果，**不是当前 BE call 信号**。

### 3.2 持仓时间与行为特征

`hold = exit_t - entry_t`，单位为秒；中位数对全部 14 腿计算，包含 BE 跨周末腿。

| 持仓时间 | 腿数 | 样本毛利 |
|---|---:|---:|
| <60 秒 | 8 | +$8,412.00 |
| 60–120 秒 | 1 | +$6,718.40 |
| 120–300 秒 | 1 | -$16,845.40 |
| 300–660 秒 | 1 | -$72.80 |
| >11 分钟（>660 秒） | 3 | -$25,616.00 |
| **合计** | **14** | **-$27,403.80** |

11-20 表现为高频、双向 SPY 期权尝试与重复入场：8 腿在 60 秒内退出，但 120 秒以后的三条时间桶均由盈利转为亏损。>11 分钟桶包含两笔 SPY 长持仓和一笔 BE 跨周末腿，不能把整桶结果解释为统一的 scalp 时间止损效果。

### 3.3 与 11-24 的直接比较

| 指标 | 11-20 | 11-24 |
|---|---:|---:|
| 重建腿数 | 14 | 79 |
| 期权腿 / 股票及 ETF 腿 | 14 / 0 | 64 / 15 |
| 胜 / 负 | 8 / 6 | 62 / 17 |
| 胜率 | 57.14% | 78.48% |
| 样本毛利 | -$27,403.80 | +$15,611.66 |
| 期权合约 | 3,121 | 1,085 |
| 股票/ETF 股数 | 0 | 1,046 |
| 入场名义 | $998,443.40 | $439,626.48 |
| 持仓中位数 | 33 秒 | 126 秒 |

11-20 的腿数更少，但期权合约与入场名义更高，且亏损集中在少数 SPY episode。11-24 的正毛利不能外推为稳定日收益；模型评估必须同时保留 11-20 的负样本与 11-24 的正样本。

### 3.4 为什么 26 笔成交变成 14 条重建腿

原始导出按 ET 成交日统计，11-20 有 26 笔成交，且 13 笔 BUY、13 笔 SELL；它们全部存在于截断分析订单文件中。成交笔数不是交易腿数：

1. 当日有 12 笔 SPY BUY 成交。其中 11 笔与单笔 SELL 一一配对；`SPY261120C703000` 的 234 张买入（订单 `3299467`）则分别与 1 张、233 张两笔 SELL 配对，因此形成 13 条 SPY 重建腿，而不是 12 条。
2. 第 13 笔 BUY 是 BE 47 张（订单 `3299635`，11-20 13:02:12 ET）。11-20 没有 BE SELL；11-23 09:44:00 ET 只成交 7 张（订单 `3302249`），于是跨日部分匹配形成 1 条 BE 重建腿。
3. 因此 `14 = 13 条 SPY 腿 + 1 条 BE 部分匹配腿`。BE 原始 47 张中尚有 40 张没有进入这 14 腿的买入/卖出匹配。

原始 11-20 BUY 成交名义为 $1,036,383.40；扣除未进入重建腿的 `40 × $9.485 × 100 = $37,940.00`，正好得到重建入场名义 $998,443.40。

这仍**不是完整绩效陈述**：-$27,403.80 不含手续费，未覆盖 BE 未匹配的 40 张、到期/行权/指派、强平、外部现金流和连续 NAV，且包含 11-23 的 BE 退出。它是依赖重建匹配的截断样本毛利；FIFO 匹配仍为 **UNRECONCILED**，不能称为 11-20 当日已实现收益或账户总收益。

### 3.5 对建模的含义

- episode 风险预算必须同时覆盖 11-20 和 11-24：按同 symbol 累计合约、入场名义与亏损，不能因单笔平仓或库存短暂归零而重置。
- 11-20 的 C703/C702 集中亏损与长持仓说明，首次小幅盈利后的 residual 退出和重复加仓需要独立风险状态；但本报告没有据此编造 11-20 MFE/MAE 或反事实收益。
- BE 跨周末历史腿应与 RTH scalp 分轨，不能套用统一的 11 分钟结论，更不能把历史 BE call 转述为当前信号。
- 11-25 仍为本地 0 腿；不得用 11-20/24 样本替代 11-25 的实际决策证据。

## 四、11-24 实际交易行为

完整成交导出：

- 124 笔成交、15 个 symbol。
- 88 笔买入、36 笔卖出。
- 112 笔 order type 3、12 笔 order type 1。
- 成交名义总额 $1,014,517.70。
- 订单创建时间 07:47:14–13:02:47 ET，最后成交 13:02:51 ET。
- 创建到最终成交的中位延迟 3 秒，均值 38.97 秒，p90 21 秒，最大 1,647 秒；9 笔在 1 秒内完成。这是订单级延迟，不是行情延迟证明。

截断腿样本：

| 样本 | 腿数 | 胜 | 负 | 胜率 | 样本毛利 | 持仓中位数 |
|---|---:|---:|---:|---:|---:|---:|
| 期权 | 64 | 49 | 15 | 76.56% | +$14,667.30 | 88.5 秒 |
| 股票/ETF | 15 | 13 | 2 | 86.67% | +$944.36 | 3,942 秒 |
| 合计 | 79 | 62 | 17 | 78.48% | +$15,611.66 | 126 秒 |

所有重建腿都是 long；样本没有 short 方向。期权入场在开盘后 8.6–194.7 分钟，中位 162.25 分钟；股票/ETF 入场从盘前 100.95 分钟到开盘后 91.95 分钟，中位盘前 72.95 分钟。

持仓时间分桶：

| 持仓时间 | 腿数 | 样本毛利 |
|---|---:|---:|
| <60 秒 | 24 | +$8,386.70 |
| 60–120 秒 | 14 | +$2,300.60 |
| 120–300 秒 | 21 | +$4,460.00 |
| 300–660 秒 | 6 | -$478.00 |
| >11 分钟 | 14 | +$942.36 |

>11 分钟的 14 腿中 12 腿盈利，说明这条规则主要影响盘前股票行为，而不是已经很快的期权 scalp。

## 五、11-24 K 线级 MFE/MAE 与退出效率

方法：包含入场所在分钟及之后已完成 K 线，排除 exit 时间及以后的 K 线；MFE/MAE 仅表示 K 线高低点估计。

| 指标 | 期权 | 股票/ETF |
|---|---:|---:|
| 平均收益 | +3.964% | +1.000% |
| 收益中位数 | +5.439% | +0.660% |
| 平均 MFE | +11.077% | +1.525% |
| MFE 中位数 | +9.465% | +0.632% |
| 平均 MAE | 9.101% | 0.427% |
| MAE 中位数 | 6.875% | 0.459% |
| 收益/MFE 中位数 | 63.33% | 95.31% |

关键异常：

- **C640**：20 腿/250 张，样本 +$4,388；MFE 中位 10.777%，MAE 中位 11.854%。部分腿先到 15–24% MFE 后最终 -5% 到 -17%，说明 residual 管理比首次止盈更重要。
- **C636**：4 腿/120 张，+$4,370；80 张 @5.318 的测得 MFE 仅 2.294%、MAE 8.424%，却退出在 5.69。1 分钟 K 线不能验证该路径。
- **P637**：10 腿/65 张，+$880；MAE 中位 14.583%，8 腿在实际退出前触及假设 -10% 灾难线。
- **P641**：11 腿/550 张，+$3,164.30；5 笔同分钟入场共 505 张，测得 MFE 12.538%，实际退出仅 +1.208% 到 +5.702%。

## 六、11-24 重复尝试与 episode 风险

未缩放期权阈值：

- 31/64 腿达到 +10% MFE。
- 23/64 腿达到 -10% MAE。
- 首次可观察 +10%：30 腿；首次可观察 -10%：17 腿。
- 1 腿同一分钟同时触及两侧，顺序不可知。
- 15 条后续腿在更早触及 +10% 后又穿过 -10%，支持“部分止盈 + residual trail”而非只等全仓退出。

按同 symbol、间隔不超过 30 分钟归为 episode：

| Symbol | 入场次数 | 数量 | 入场名义 |
|---|---:|---:|---:|
| C640 | 20 | 250 张 | $93,870 |
| P641 | 11 | 550 张 | $146,984 |
| P637 | 10 | 65 张 | — |
| CIBR | 8 | 360 股 | 跨越 32 分钟 |

官方没有 1,000 张期权上限；历史 550 张只说明仓位规模，不构成合规证明。当前策略需要按 episode 累计数量、已实现亏损和最大不利波动，而不是每笔订单独立计算。

## 七、11-24 v2.3 反事实敏感性

公式：`s = clamp(40000 / entry_notional, 0.5, 3)`；期权名义含 100 倍乘数。由于只有 OHLC，命中阈值时给出成交区间，不伪造唯一点位。**这是策略敏感性测试，不是绩效回测。**

### 7.1 期权

- 58/64 腿 scale=3，阈值成为 ±30%。
- 2 条 partial-TP 触发，均为 C640，改善 +$807.50 到 +$945.00。
- 4 条 disaster-stop 触发，均为 C640，恶化 -$1,991.00。
- 58 条无触发，保持不变。
- 样本期权毛利由 +$14,667.30 变为 +$13,483.80 到 +$13,621.30，净变化 -$1,046.00 到 -$1,183.50。
- 固定 ±10% 重放更差：+$8,104.75 到 +$11,709.05。

结论：缩放在本样本中主要通过“减少提前退出”改善结果，不等于止损结构更优。小仓位 30% 灾难止损过宽，必须作为风险校准问题处理。

### 7.2 股票/ETF

| Episode | Scale | 实际 | v2.3 建模 | 主因 |
|---|---:|---:|---:|---|
| BEX | 3.000 | +$29.50 | +$208.36 到 +$210.00 | 09:47 TP / 09:54 时间止损 |
| BX 60 | 3.000 | +$210.60 | -$11.40 | 08:21 时间止损 |
| BX 80 | 3.000 | +$308.00 | +$27.20 | 08:51 时间止损 |
| CIBR 360 | 1.186 | +$295.08 | +$115.48 | 08:01 episode 时间止损 |
| GS 46 | 1.092 | +$101.18 | -$167.00 | 11:08 时间止损 |
| **合计** | — | **+$944.36** | **+$172.64 到 +$174.28** | **-$770.08 到 -$771.72** |

仅重放 11 分钟规则：盘前股票样本实际 +$813.68，建模 +$44.78，变化 -$768.90；RTH 股票样本实际 +$130.68，建模 +$139.68，变化 +$9.00。

## 八、对当前策略的处置建议

以下建议同时适用于 11-20/24 的行为建模；11-25 本地零腿，不补造样本。

### 8.1 应立即落实到工程与提示词

1. **episode 级风险预算**：同 symbol/同论点累计仓位、累计入场和累计亏损；累计入场预算 80% NAV、累计已实现亏损预算 10% NAV（按各笔亏损单向累加，后续盈利不冲销）；两次止损后 10 分钟冷却，不能因库存短暂归零而重置。
2. **residual 计划机械化**：partial-TP 后立即为剩余仓位生成 trail 计划；任何 BUY/SELL 输出必须带动态 plan 和风控裁决。
3. **盘前与 RTH 分轨**：盘前 event/swing 使用正股论点位或波动止损；11 分钟只用于 RTH scalp。该规则变更必须先补测试，不能仅凭单日样本直接改生产参数。
4. **期权 disaster 不应无上限放大**：scale=3 时 30% 过宽；建议增加灾难止损上限并用 IV/标的波动校准，但需完整数据回测后再定值。
5. **所有运行记录保留真实失败**：QCA `billing_error`、cron 409、工具缺失、`[数据不可用]` 都进入证据，不改写为成功。

### 8.2 提交前必须补齐

- 建模样本必须同时保留 11-20 与 11-24；不得只保留盈利日，也不得把 11-25 的 0 腿填成推测交易。
- 完整成交、手续费、到期/行权/指派、强平、外部现金流。
- 分钟级 NAV 或至少连续账户快照。
- 同一 K 线的保守 stop/target 顺序假设。
- 11-25 的实际交易样本；当前本地为 0 腿。
- 覆盖 P639 13:02:51 ET 的完整 K 线。

### 8.3 禁止的表述

- 不得把 $187,462.536 快照 NAV 说成策略盈利。
- 不得把 +$15,611.66 截断样本毛利说成完整账户收益。
- 不得把 -$27,403.80 的 11-20 重建样本毛利说成当日已实现收益或完整账户收益。
- 不得把 FIFO -$69,673.887 诊断说成已对账绩效；FIFO 仍为 UNRECONCILED。
- 不得把 1 分钟 MFE/MAE 说成 tick 级路径。
- 不得把 11-20 BE call 历史成交说成当前信号。
- 不得在缺少连续 NAV 时宣称 Sharpe、Sortino 或最大回撤。

## 九、独立复算

以下命令均为只读；未重写订单、腿文件或 K 线缓存。

### 9.1 缓存哈希

```bash
# Run from the repository root.
sha256sum analysis/klines_1min.json analysis/opt_klines_1min.json analysis/legs_5857187.json
```

预期值保持不变：

- `klines_1min.json`：`12ae804030a024131c47dd36446525bfa39b226fa54ab3331269790f7ec12be2`
- `opt_klines_1min.json`：`bd615b6e8a6e33b8bfadb645d0ae9e73f0c84d9ca0de6a68d1f6305d7cb2e3de`
- `legs_5857187.json`：`045aa974975d157715e566aedf4f5088e2ccd9db81095f6a31462e783bf66e1a`

### 9.2 腿数、收益、持仓与 episode

公式：`mult = 100`（期权）或 `1`（股票/ETF）；`gross = (exit_px-entry_px) × qty × mult`；`entry_notional = entry_px × qty × mult`；`hold = (exit_t-entry_t).total_seconds()`；episode 为同 symbol 相邻入场间隔 `<=1800` 秒的组。

```bash
# Run from the repository root.
python - <<'PY'
import json,re,statistics
from collections import Counter,defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
p=Path('.')
ET=ZoneInfo('America/New_York')
legs=json.loads((p/'analysis/legs_5857187.json').read_text(encoding='utf-8'))
def dt(s): return datetime.fromisoformat(s).astimezone(ET)
def mult(s): return 100 if re.fullmatch(r'[A-Z]+\d{6}[CP]\d+',s) else 1
def pnl(x): return (x['exit_px']-x['entry_px'])*x['qty']*mult(x['symbol'])
def notional(x): return x['entry_px']*x['qty']*mult(x['symbol'])
def hold(x): return (dt(x['exit_t'])-dt(x['entry_t'])).total_seconds()
def bucket(h):
    if h<60: return '<60s'
    if h<120: return '60-120s'
    if h<300: return '120-300s'
    if h<=660: return '300-660s'
    return '>660s'
print('all_legs',len(legs),'entry_days',dict(sorted(Counter(dt(x['entry_t']).date().isoformat() for x in legs).items())))
for day in ['2026-11-20','2026-11-24']:
    xs=[x for x in legs if dt(x['entry_t']).date().isoformat()==day]
    opt=[x for x in xs if mult(x['symbol'])==100]
    stock=[x for x in xs if mult(x['symbol'])==1]
    print('\n',day,'legs',len(xs),'wins',sum(pnl(x)>0 for x in xs),'losses',sum(pnl(x)<0 for x in xs),
          'win_rate',round(100*sum(pnl(x)>0 for x in xs)/len(xs),2),'gross',round(sum(map(pnl,xs)),2),
          'option_legs',len(opt),'option_qty',sum(x['qty'] for x in opt),'option_pnl',round(sum(map(pnl,opt)),2),
          'stock_legs',len(stock),'stock_qty',sum(x['qty'] for x in stock),'stock_pnl',round(sum(map(pnl,stock)),2),
          'entry_notional',round(sum(map(notional,xs)),2),'hold_median',statistics.median(map(hold,xs)))
    print('entry_range',min(dt(x['entry_t']) for x in xs).isoformat(),max(dt(x['entry_t']) for x in xs).isoformat())
    print('duration_buckets')
    for b in ['<60s','60-120s','120-300s','300-660s','>660s']:
        ys=[x for x in xs if bucket(hold(x))==b]
        print(b,len(ys),round(sum(map(pnl,ys)),2))
    by=defaultdict(list)
    for x in xs: by[x['symbol']].append(x)
    eps=[]
    for sym,ys in by.items():
        cur=[]
        for x in sorted(ys,key=lambda z:dt(z['entry_t'])):
            if cur and (dt(x['entry_t'])-dt(cur[-1]['entry_t'])).total_seconds()>1800:
                eps.append((sym,cur)); cur=[]
            cur.append(x)
        if cur: eps.append((sym,cur))
    print('episodes_same_symbol_gap<=1800s',len(eps))
    for sym,ys in eps:
        print(sym,'legs',len(ys),'qty',sum(x['qty'] for x in ys),'notional',round(sum(map(notional,ys)),2),
              'pnl',round(sum(map(pnl,ys)),2),'entry',min(x['entry_t'] for x in ys),max(x['entry_t'] for x in ys))
    if day=='2026-11-20':
        ranked=sorted(eps,key=lambda z:sum(map(pnl,z[1])))
        for n in [2,3]:
            ys=[x for _,e in ranked[:n] for x in e]
            print('bottom',n,'episodes_legs',len(ys),'qty',sum(x['qty'] for x in ys),
                  'notional',round(sum(map(notional,ys)),2),'pnl',round(sum(map(pnl,ys)),2))
PY
```

关键输出：总腿数 `116`，entry days 为 `{2026-11-20: 14, 2026-11-23: 23, 2026-11-24: 79}`；11-20 为 `8/6`、`-27403.8`、`3121`、`998443.4`、中位持仓 `33.0`；11-24 为 `62/17`、`15611.66`、期权 `14667.3`、股票/ETF `944.36`。

### 9.3 原始订单完整性、ET 日期与 26→14 对账

```bash
# Run from the repository root.
python - <<'PY'
import json
from collections import Counter
from datetime import datetime,timezone
from pathlib import Path
from zoneinfo import ZoneInfo
p=Path.cwd()
ET=ZoneInfo('America/New_York')
def et(us): return datetime.fromtimestamp(int(us)/1_000_000,tz=timezone.utc).astimezone(ET)
def filled(x): return x['status']==4 and int(x['cum_qty'])>0
raw=json.loads((p/'evidence/2026-11-25/orders_raw.json').read_text(encoding='utf-8'))['orders']
audit=json.loads((p/'evidence/2026-11-25/new_account_audit.json').read_text(encoding='utf-8'))['returned_order_history']
us=(p/'analysis/orders_5857187_US.json').read_bytes()
opt=(p/'analysis/orders_5857187_US_OPTION.json').read_bytes()
a=json.loads(us)
by_day=dict(sorted(Counter(et(x['update_time']).date().isoformat() for x in raw if filled(x)).items()))
print('raw_unique',len({x['order_id'] for x in raw}),'raw_filled',sum(filled(x) for x in raw),'filled_by_update_ET_day',by_day)
print('audit_matches',audit['unique_orders']==len({x['order_id'] for x in raw}) and audit['filled_orders']==sum(filled(x) for x in raw) and audit['filled_orders_by_et_day']==by_day)
print('analysis_unique',len({x['order_id'] for x in a}),'analysis_filled',sum(filled(x) for x in a),'files_byte_identical',us==opt)
rawids={x['order_id'] for x in raw}; aids={x['order_id'] for x in a}
missing=[x for x in raw if x['order_id'] not in aids]
print('missing_orders',len(missing),'missing_fills',sum(filled(x) for x in missing),'missing_symbols',dict(Counter(x['symbol'] for x in missing)))
print('missing_update_range_ET',min(et(x['update_time']) for x in missing).isoformat(),max(et(x['update_time']) for x in missing).isoformat())
xs=[x for x in raw if filled(x) and et(x['update_time']).date().isoformat()=='2026-11-20']
print('1120_fills',len(xs),'sides_1_buy_2_sell',dict(Counter(x['side'] for x in xs)))
print('1120_raw_buy_notional',round(sum(float(x['avg_fill_price'])*int(x['cum_qty'])*100 for x in xs if x['side']==1),2))
for sym in sorted({x['symbol'] for x in xs}):
    print('1120_qty',sym,'buy',sum(int(x['cum_qty']) for x in xs if x['symbol']==sym and x['side']==1),
          'sell',sum(int(x['cum_qty']) for x in xs if x['symbol']==sym and x['side']==2))
print('BE_filled_orders_all_days')
for x in raw:
    if x['symbol']=='BE261127C147000' and filled(x):
        print(x['order_id'],'side',x['side'],'qty',x['cum_qty'],'avg',x['avg_fill_price'],'update_ET',et(x['update_time']).isoformat())
print('sample_epoch_microseconds_to_ET',raw[0]['create_time'],et(raw[0]['create_time']).isoformat())
PY
```

关键输出：`244/188`，ET 成交日 `{2026-11-20: 26, 2026-11-23: 38, 2026-11-24: 124}`；分析文件 `219/169` 且字节相同；遗漏 `25` 个 P639 订单、`19` 笔成交；11-20 为 `13 BUY + 13 SELL`，原始 BUY 名义 `1036383.4`；BE 成交记录为 47 张 BUY 与 7 张 SELL。

### 9.4 11-20 缓存存在性

```bash
# Run from the repository root.
python - <<'PY'
import json
from pathlib import Path
p=Path('analysis')
opt=json.loads((p/'opt_klines_1min.json').read_text(encoding='utf-8'))
stock=json.loads((p/'klines_1min.json').read_text(encoding='utf-8'))
syms=['SPY261120C703000','SPY261120C702000','SPY261120C704000',
      'SPY261120P703000','SPY261120P702000','BE261127C147000']
print({s:list(opt[s]) for s in syms})
print({s:list(stock[s]) for s in ['US.SPY','US.BE']})
PY
```

预期六个期权 symbol 均含 `2026-11-20`，BE 另含 `2026-11-23`；`US.SPY` / `US.BE` 均含 `2026-11-20`。核心数字与三个缓存哈希已于 2026-11-25 独立复算通过。
