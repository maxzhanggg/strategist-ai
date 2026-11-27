# Strategist AI

A manual-first AI trading workstation built for the **Moomoo x Qoder AI Paper Trading Agent Challenge**. It combines a single-page Next.js dashboard, click-triggered QQQ/SPY quant analysis, Qoder Cloud Agents, deterministic position planning, episode-level risk accounting, and a two-step Moomoo execution workflow.

[![Verify](https://github.com/maxzhanggg/strategist-ai/actions/workflows/verify.yml/badge.svg)](https://github.com/maxzhanggg/strategist-ai/actions/workflows/verify.yml)

![Strategist AI dashboard](submission/assets/dashboard_terminal.png)

## What is included

- **Single-page trading terminal** with live positions, market clock, daily target, official competition limits, news, quant signals, Advisor chat, and order controls.
- **Manual execution boundary**: no strategy or cloud agent can place, modify, cancel, confirm, or close an order automatically.
- **Two-step order workflow**: preview → explicit confirmation, with plan fingerprints, freshness checks, price-drift rejection, and conservative daily-order reservations.
- **QQQ/SPY quant engine** that fetches fresh one-second market data only after the user clicks Analyze.
- **Qoder Cloud Agents integration** for Coordinator, Quant, Risk, and Advisor workflows, with a local rules fallback when cloud configuration is absent.
- **Episode risk budgets** that survive inventory reaching zero: cumulative entry notional, realized loss, stop counts, and cooldown state are persisted.
- **Reproducible evidence package** containing redacted API metadata, current-version end-to-end evidence, analysis data, retrospective research, and the final presentation.

## Competition results reported in the submitted materials

The project materials report **#2 by return** and **#1 by drawdown-adjusted return**. These are user-reported competition standings, not performance recomputed by this repository. Cumulative competition return is intentionally not displayed.

The presentation highlights the 2026-11-20 BE Call case: after extreme negative AI-hardware sentiment appeared substantially priced in, the thesis was that credible policy or macro good news could produce a sharp rebound around the APEC summit. The trade remained subject to thesis-level invalidation and manual execution discipline.

## Architecture

```text
Browser
  └─ Next.js single-page dashboard
       ├─ Market / account / order APIs
       │    └─ Moomoo CLI (OAuth token stored outside the repository)
       ├─ Click-triggered quant API
       │    └─ scripts/quant_core.py + fresh 1s market data
       ├─ Advisor chat API
       │    ├─ Qoder Cloud Agents Coordinator → Quant + Risk
       │    └─ Local rules engine fallback
       └─ Shared deterministic risk layer
            ├─ config/trading_policy.json
            ├─ PositionPlan
            ├─ Episode risk budget
            ├─ Daily filled-order guard
            └─ Persisted runtime store
```

The TypeScript and Python implementations share the same policy source in [`config/trading_policy.json`](config/trading_policy.json), reducing drift between the dashboard, quant signals, previews, and exports.

## Agent engineering

### Cloud path

When `QODER_PAT`, `QCA_TEMPLATE_ID`, and `QCA_IDENTITY_ID` are configured, Advisor chat creates or reuses a Forward session and polls for a completed coordinator reply.

Key reliability controls:

- Only a **top-level idle event** completes a reply; sub-agent or thread idle events are ignored.
- Interim progress messages are not presented as final answers.
- Billing and terminal session errors are surfaced instead of returning partial progress as success.
- Session reuse provides conversation memory.
- Cloud agents are read-only with respect to order execution.

The submitted current-version end-to-end evidence records a Coordinator v9 → Quant v6 + Risk v5 run with a final **WAIT / VETO** outcome and zero orders. Earlier billing failures remain preserved as historical failure evidence.

### Local fallback

Without complete QCA configuration, the Advisor route uses the deterministic local rules engine for ticker questions. Broker and cloud integrations are optional; missing credentials do not prevent the application from starting.

## Strategy portfolio

The workflow separates two decision horizons:

1. **Pre-market macro workflow** — discuss ETFs, stocks, macro news, and thesis invalidation with the Advisor; the user decides and executes manually.
2. **Post-open high-frequency workflow** — click Analyze for QQQ or SPY; the system fetches fresh one-second data, computes tick-level features, applies the shared Python quant core, and returns a signal plus a deterministic position plan.

The strategy configuration includes:

- ETF scalp targets, stops, time stops, and runner activation/trailing.
- Option partial take-profit, runner trail, disaster stop, and underlying thesis stop.
- Daily target, drawdown halt, forced-flat time, and episode loss/cooldown limits.

## Risk and execution safety

### Official Moomoo x Qoder limits

| Rule | Value |
|---|---:|
| Executed/filled orders per ET day | 200 |
| Simultaneous open positions | 100 |
| Single-stock exposure | 40% |
| Minimum stock price | $1 |
| Minimum company market cap | $500 million |
| Trading window | 04:00–20:00 ET |

There is **no official 1,000-option-contract daily cap**. Option size is governed by internal risk limits and broker buying power.

Official source: [Moomoo x Qoder challenge rules](https://moomoo-qoder-ai-trading-96f7yf4o51w.qoder.website/), verified 2026-11-27.

### Internal controls

These are project controls, not official competition rules:

- $40,000 internal stock/ETF notional cap.
- 20% NAV single-position limit.
- 80% NAV total-exposure limit.
- 15% daily target halt.
- 10% drawdown halt.
- 15:50 ET forced-flat target.
- Two stops on the same thesis trigger a 10-minute cooldown.
- Episode aggregates persist across temporary inventory zero.

### Order controls

The order route requires a previewed plan and explicit confirmation. It enforces:

- Five-minute pending-order expiry.
- Thirty-second preview freshness.
- Approximately 2% price-drift rejection.
- A fail-closed 200-filled-order ET-day guard.
- Conservative reservations that remain until broker history resolves them.
- No automatic retries for order writes.

## Quick start

### Prerequisites

- **Node.js 22 or newer**
- **npm**
- **Python 3.10 or newer**, available as `python` on PATH
- Optional: the official [Moomoo CLI](https://github.com/MoomooOpen/moomoo-cli) for live broker-backed panels
- Optional: a Qoder personal access token and your own QCA Forward template/identity

### Install and run

```bash
git clone https://github.com/maxzhanggg/strategist-ai.git
cd strategist-ai

npm ci
cp .env.example .env
npm run setup
npm run dev
```

Open **http://localhost:3000**.

On Windows PowerShell, use:

```powershell
Copy-Item .env.example .env
```

The local SQLite database and `data/runtime_state.json` are created automatically and are ignored by Git.

### Moomoo setup

1. Install and sign in to the official Moomoo CLI.
2. Set `MOOMOO_ACCOUNT_ID` in `.env` to the account you are authorized to use.
3. Set `MOOMOO_BIN` only if the executable is not on PATH.
4. Verify the CLI session:

```bash
moomoo auth status --format json
moomoo check --format json
```

Moomoo credentials remain in the CLI token store and never belong in `.env` or this repository.

### Qoder Cloud Agents setup

Create your own QCA Forward template and identity, then set:

```dotenv
QODER_PAT=your_personal_access_token
QCA_TEMPLATE_ID=your_template_id
QCA_IDENTITY_ID=your_identity_id
```

The repository intentionally contains no fallback resource IDs or PAT. If any required value is missing, the Advisor reports that cloud mode is unavailable and the local rules fallback remains available.

## Configuration

All environment variables are documented in [`.env.example`](.env.example).

The authoritative trading policy is in [`config/trading_policy.json`](config/trading_policy.json). It controls:

- Position sizing and scale factors.
- ETF and option exits.
- Official competition limits.
- Internal exposure caps.
- Daily target, drawdown halt, forced-flat time, and episode risk.

The policy version is **2.4.0**.

## Verification

Run the full local verification suite:

```bash
npm run verify
```

Individual commands:

```bash
npm run typecheck
npm test
npm run test:python
npm run build
```

Production start:

```bash
npm run build
npm start
```

The tests cover deterministic position plans, episode lifecycle and cooldown, daily-order reservations, market-clock behavior, broker error handling, quant symbols and tick features, and QCA event completion semantics.

The packaged version was also verified from a clean staged export: `npm ci`, database setup, 48 TypeScript tests, 8 Python tests, typecheck, production build, homepage HTTP 200, and the market-clock API HTTP 200 all passed. `npm audit --audit-level=high` reports zero vulnerabilities.

## Evidence and interpretation boundaries

The repository preserves evidence without rewriting historical records:

- [`evidence/qca/2026-11-25/`](evidence/qca/2026-11-25/) — redacted API-derived metadata, manifest, sessions, schedules, and historical failure evidence.
- [`evidence/qca/2026-11-26/`](evidence/qca/2026-11-26/) — current-version QCA end-to-end session and events.
- [`evidence/2026-11-25/`](evidence/2026-11-25/) — account audit, order/position snapshots, metrics, and dashboard smoke evidence.
- [`evidence/local/2026-11-25/`](evidence/local/2026-11-25/) — local runtime and resolution checks.
- [`analysis/`](analysis/) — historical one-minute K-line data, order-flow-derived legs, and intraday model review.
- [`COMPETITION_SCORECARD.md`](COMPETITION_SCORECARD.md) — historical 2026-11-25 gap analysis, retained without rewriting its original findings.
- [`CASE_REPLAY_1120_NVDA.md`](CASE_REPLAY_1120_NVDA.md) — a retrospective reconstruction using information available by the 2026-11-20 close; it is explicitly not a contemporaneous Agent log.

The historical bundled K-line files are one-minute data. The dashboard quant path fetches fresh one-second data after a user click; the repository does not claim that historical one-second data was bundled.

No credentials, OAuth tokens, PATs, callback URLs, Vault values, local runtime state, dependency folders, or build output are published.

## Project structure

```text
.
├── config/                      Shared trading policy
├── prisma/                      SQLite schema
├── scripts/
│   ├── quant_core.py            Deterministic quant core
│   ├── export_competition_evidence.py
│   └── opend_bridge.py
├── src/
│   ├── app/                     Single-page UI and API routes
│   ├── components/              Dashboard, quant, news, trade, Advisor
│   └── lib/
│       ├── moomoo/               Official CLI client and two-step orders
│       ├── quant/                Tick features and local quant engine
│       ├── risk/                 Position plan, episode, daily limits
│       ├── strategist/           QCA provider and local Advisor
│       └── store.ts              Persisted runtime state
├── tests/                       TypeScript and Python tests
├── analysis/                     Historical data and model review
├── evidence/                     Redacted API and runtime evidence
├── submission/
│   ├── Strategist_AI_Competition_Presentation.pptx
│   ├── rendered/Strategist_AI_Competition_Presentation.pdf
│   └── assets/                   Dashboard and presentation assets
└── .env.example                  Safe configuration template
```

## Presentation

- Editable deck: [`submission/Strategist_AI_Competition_Presentation.pptx`](submission/Strategist_AI_Competition_Presentation.pptx)
- Rendered PDF: [`submission/rendered/Strategist_AI_Competition_Presentation.pdf`](submission/rendered/Strategist_AI_Competition_Presentation.pdf)

The 24-slide deck covers the architecture, Agent engineering, strategy portfolio, risk controls, dashboard workflow, BE Call case, verification, evidence boundaries, and official-rule traceability.

## Safety note

This repository is research and paper-trading software. It does not provide investment advice and does not grant execution authority to an AI agent. The user remains responsible for every order and for compliance with broker and competition rules.
