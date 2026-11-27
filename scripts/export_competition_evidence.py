"""Export and reconstruct read-only competition trading evidence.

Reads simulated-order history for the configured account (default 5857187) with
the moomoo CLI, then writes raw fills, FIFO realized matches, daily statistics,
and a reconciliation. This script never places, modifies, or cancels an order.
"""

from __future__ import annotations

import csv
import json
import os
import re
import shutil
import subprocess
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "evidence" / "2026-11-25"
ACCOUNT = os.environ.get("MOOMOO_ACCOUNT_ID", "5857187")
START_US = 1794873600000000  # 2026-11-17T00:00:00Z
END_US = 1795651200000000    # 2026-11-26T00:00:00Z
ET = ZoneInfo("America/New_York")
MOOMOO_CLI = os.environ.get("MOOMOO_BIN") or shutil.which("moomoo") or shutil.which("moomoo.cmd")
if not MOOMOO_CLI:
    raise RuntimeError("Moomoo CLI not found; install it or set MOOMOO_BIN")


def run_cli_json(args: list[str]) -> dict | list:
    result = subprocess.run(
        [MOOMOO_CLI, "-f", "json", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    return json.loads(result.stdout)


def fetch_snapshot() -> tuple[dict, list[dict], str]:
    observed_at = datetime.now(timezone.utc).isoformat()
    funds = run_cli_json(["sim", "account", "funds", "-a", ACCOUNT])
    position_payload = run_cli_json(["sim", "position", "-a", ACCOUNT, "-m", "US"])
    positions = position_payload.get("positions", []) if isinstance(position_payload, dict) else position_payload
    if not isinstance(funds, dict) or not isinstance(positions, list):
        raise RuntimeError("Unexpected account snapshot response structure")
    return funds, positions, observed_at


def fetch_all(market: str) -> tuple[list[dict], list[dict]]:
    orders: list[dict] = []
    pages: list[dict] = []
    next_key = ""
    seen_cursors: set[str] = set()
    for _ in range(100):
        cmd = [
            MOOMOO_CLI, "-f", "json", "sim", "order", "history",
            "-a", ACCOUNT, "-m", market,
            "--start", str(START_US), "--end", str(END_US),
            "--page-size", "50",
        ]
        if next_key:
            cmd += ["--next-key", next_key]
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
        )
        payload = json.loads(result.stdout)
        page = payload["data"]["orders"]
        pagination = payload.get("pagination", {})
        orders.extend(page)
        pages.append({
            "requested_market": market,
            "next_key_sent": next_key,
            "count": len(page),
            "has_more": pagination.get("has_more"),
            "next_key_received": pagination.get("next_key"),
        })
        if not pagination.get("has_more"):
            break
        cursor = str(pagination.get("next_key") or "")
        if not cursor or cursor in seen_cursors:
            raise RuntimeError(f"Pagination made no progress for {market}: {cursor!r}")
        seen_cursors.add(cursor)
        next_key = cursor
    else:
        raise RuntimeError(f"Pagination exceeded 100 pages for {market}")
    return orders, pages


def iso_from_us(value: str | int) -> str:
    return datetime.fromtimestamp(int(value) / 1_000_000, tz=timezone.utc).isoformat()


def et_day(value: str | int) -> str:
    return datetime.fromtimestamp(int(value) / 1_000_000, tz=timezone.utc).astimezone(ET).date().isoformat()


def kind_and_multiplier(symbol: str) -> tuple[str, int]:
    if re.fullmatch(r"[A-Z]+\d{6}[CP]\d+", symbol):
        return "OPTION", 100
    return "STOCK_ETF", 1


def reconstruct(orders: list[dict]) -> tuple[list[dict], dict, list[dict]]:
    lots: dict[str, list[dict]] = defaultdict(list)
    matches: list[dict] = []
    daily: dict[str, dict] = defaultdict(lambda: {
        "realized_pnl": 0.0,
        "closed_lots": 0,
        "wins": 0,
        "losses": 0,
        "scratch": 0,
        "gross_notional": 0.0,
        "orders": 0,
    })
    symbols: dict[str, dict] = defaultdict(lambda: {
        "kind": "", "multiplier": 1, "realized_pnl": 0.0,
        "closed_lots": 0, "wins": 0, "losses": 0, "gross_notional": 0.0,
    })

    for order in sorted(orders, key=lambda x: (int(x["create_time"]), int(x["order_id"]))):
        symbol = order["symbol"]
        qty = float(order["cum_qty"])
        price = float(order["avg_fill_price"])
        side = int(order["side"])
        if qty <= 0 or price <= 0:
            continue
        kind, mult = kind_and_multiplier(symbol)
        sign = 1 if side == 1 else -1
        day = et_day(order["update_time"])
        gross_notional = qty * price * mult
        daily[day]["gross_notional"] += gross_notional
        daily[day]["orders"] += 1
        symbols[symbol].update(kind=kind, multiplier=mult)
        symbols[symbol]["gross_notional"] += gross_notional

        remaining = qty
        while remaining > 1e-9:
            opposite = [lot for lot in lots[symbol] if (lot["qty"] > 0) != (sign > 0)]
            if not opposite:
                same_sign = [lot for lot in lots[symbol] if (lot["qty"] > 0) == (sign > 0)]
                if same_sign:
                    lot = same_sign[0]
                    lot["qty"] += sign * remaining
                else:
                    lots[symbol].append({
                        "qty": sign * remaining,
                        "price": price,
                        "entry_order_id": order["order_id"],
                        "entry_time": order["create_time"],
                        "entry_day": et_day(order["create_time"]),
                    })
                remaining = 0
                continue

            lot = opposite[0]
            close_qty = min(remaining, abs(lot["qty"]))
            if sign > 0:  # buy closes a short
                pnl = (lot["price"] - price) * close_qty * mult
            else:        # sell closes a long
                pnl = (price - lot["price"]) * close_qty * mult
            outcome = "WIN" if pnl > 1e-9 else "LOSS" if pnl < -1e-9 else "SCRATCH"
            match = {
                "symbol": symbol,
                "kind": kind,
                "multiplier": mult,
                "entry_order_id": lot["entry_order_id"],
                "exit_order_id": order["order_id"],
                "entry_time_us": lot["entry_time"],
                "exit_time_us": order["update_time"],
                "entry_time": iso_from_us(lot["entry_time"]),
                "exit_time": iso_from_us(order["update_time"]),
                "holding_days": (int(order["update_time"]) - int(lot["entry_time"])) / 86_400_000_000,
                "direction": "SHORT" if sign > 0 else "LONG",
                "quantity": close_qty,
                "entry_price": lot["price"],
                "exit_price": price,
                "gross_notional": close_qty * price * mult,
                "realized_pnl_gross": pnl,
                "return_pct_on_notional": pnl / (lot["price"] * close_qty * mult) * 100,
                "outcome": outcome,
                "exit_day_et": day,
            }
            matches.append(match)
            daily[day]["realized_pnl"] += pnl
            daily[day]["closed_lots"] += 1
            daily[day][{"WIN": "wins", "LOSS": "losses", "SCRATCH": "scratch"}[outcome]] += 1
            symbols[symbol]["realized_pnl"] += pnl
            symbols[symbol]["closed_lots"] += 1
            if outcome == "WIN":
                symbols[symbol]["wins"] += 1
            elif outcome == "LOSS":
                symbols[symbol]["losses"] += 1
            lot["qty"] -= (1 if lot["qty"] > 0 else -1) * close_qty
            remaining -= close_qty
            lots[symbol] = [item for item in lots[symbol] if abs(item["qty"]) > 1e-9]

    open_lots = [
        {"symbol": symbol, **lot, "kind": kind_and_multiplier(symbol)[0], "multiplier": kind_and_multiplier(symbol)[1]}
        for symbol, items in lots.items() for lot in items if abs(lot["qty"]) > 1e-9
    ]
    return matches, {"daily": dict(sorted(daily.items())), "symbols": dict(sorted(symbols.items()))}, open_lots


def official_limit_history_proxies(orders: list[dict]) -> dict:
    """History-only proxies; pending orders and mark-to-market are unavailable."""
    inventory: dict[str, float] = defaultdict(float)
    stock_notional: dict[str, float] = defaultdict(float)
    filled_by_day: dict[str, int] = defaultdict(int)
    option_peak: dict[str, float] = defaultdict(float)
    stock_peak: dict[str, float] = defaultdict(float)
    max_simultaneous_symbols = 0
    outside_window_orders = 0
    outside_window_details: list[dict] = []
    fills_outside_window = 0
    min_stock_fill_price: float | None = None

    for order in sorted(orders, key=lambda x: (int(x["create_time"]), int(x["order_id"]))):
        qty = float(order["cum_qty"])
        price = float(order["avg_fill_price"])
        if qty <= 0 or price <= 0:
            continue
        symbol = order["symbol"]
        kind, _ = kind_and_multiplier(symbol)
        sign = 1 if int(order["side"]) == 1 else -1
        created_et = datetime.fromtimestamp(int(order["create_time"]) / 1_000_000, tz=timezone.utc).astimezone(ET)
        updated_et = datetime.fromtimestamp(int(order["update_time"]) / 1_000_000, tz=timezone.utc).astimezone(ET)
        open_time = created_et.replace(hour=4, minute=0, second=0, microsecond=0).time()
        close_time = created_et.replace(hour=20, minute=0, second=0, microsecond=0).time()
        filled_by_day[updated_et.date().isoformat()] += 1
        if created_et.weekday() >= 5 or not open_time <= created_et.time() <= close_time:
            outside_window_orders += 1
            outside_window_details.append({
                "order_id": order["order_id"],
                "symbol": symbol,
                "created_at_et": created_et.isoformat(),
                "updated_at_et": updated_et.isoformat(),
                "fill_inside_window": updated_et.weekday() < 5 and open_time <= updated_et.time() <= close_time,
            })
        if updated_et.weekday() >= 5 or not open_time <= updated_et.time() <= close_time:
            fills_outside_window += 1

        inventory[symbol] += sign * qty
        if abs(inventory[symbol]) < 1e-9:
            inventory[symbol] = 0.0
        if kind == "OPTION":
            option_peak[symbol] = max(option_peak[symbol], abs(inventory[symbol]))
        else:
            min_stock_fill_price = price if min_stock_fill_price is None else min(min_stock_fill_price, price)
            stock_notional[symbol] = abs(inventory[symbol]) * price
            stock_peak[symbol] = max(stock_peak[symbol], stock_notional[symbol])
        max_simultaneous_symbols = max(max_simultaneous_symbols, sum(1 for value in inventory.values() if abs(value) > 1e-9))

    peak_option_symbol = max(option_peak, key=option_peak.get) if option_peak else None
    peak_stock_symbol = max(stock_peak, key=stock_peak.get) if stock_peak else None
    peak_day = max(filled_by_day, key=filled_by_day.get) if filled_by_day else None
    peak_option_qty = option_peak[peak_option_symbol] if peak_option_symbol else 0.0
    peak_stock_notional = stock_peak[peak_stock_symbol] if peak_stock_symbol else 0.0
    peak_daily_orders = filled_by_day[peak_day] if peak_day else 0

    return {
        "basis": "returned filled-order history only; no pending orders, expiry/exercise ledger, or continuous mark-to-market",
        "official_initial_assets_usd": 100000.0,
        "daily_executed_order_limit": 200,
        "observed_max_filled_orders_per_et_day": peak_daily_orders,
        "observed_peak_order_day_et": peak_day,
        "daily_order_limit_proxy_status": "PASS_PROXY" if peak_daily_orders <= 200 else "REVIEW",
        "observed_max_abs_option_contracts": peak_option_qty,
        "observed_peak_option_symbol": peak_option_symbol,
        "official_option_contract_cap": None,
        "option_contract_cap_note": "No official daily option-contract cap was found; option size is governed by internal risk and broker buying power.",
        "internal_stock_etf_notional_cap_usd": 40000.0,
        "observed_max_stock_etf_inventory_fill_price_notional_usd": peak_stock_notional,
        "observed_peak_stock_etf_symbol": peak_stock_symbol,
        "stock_etf_exposure_limit_proxy_status": "PASS_PROXY" if peak_stock_notional <= 40000.0 else "REVIEW",
        "official_max_open_positions": 100,
        "observed_max_simultaneous_symbols_from_order_flow": max_simultaneous_symbols,
        "simultaneous_position_limit_proxy_status": "PASS_PROXY" if max_simultaneous_symbols <= 100 else "REVIEW",
        "stock_minimum_price_usd": 1.0,
        "observed_min_stock_etf_fill_price_usd": min_stock_fill_price,
        "stock_price_limit_proxy_status": "PASS_PROXY" if min_stock_fill_price is not None and min_stock_fill_price >= 1.0 else "REVIEW",
        "company_minimum_market_cap_usd": 500000000.0,
        "market_cap_eligibility_verified": False,
        "trading_window_et": "04:00-20:00",
        "observed_filled_orders_created_outside_window_or_weekend": outside_window_orders,
        "outside_window_order_details": outside_window_details,
        "observed_fills_updated_outside_window_or_weekend": fills_outside_window,
        "trading_window_proxy_status": "PASS_PROXY" if outside_window_orders == 0 and fills_outside_window == 0 else "REVIEW",
        "caveats": [
            "No official daily option-contract cap was found; pending open orders are therefore not tested against a 1,000-contract rule.",
            "Stock/ETF exposure is inventory multiplied by each fill price, not continuous market value.",
            "Symbols inferred from order flow may differ from platform position records after expiry, exercise, assignment, or forced liquidation.",
            "Market capitalization and corporate-action eligibility require an independent instrument-level check.",
        ],
    }


def summarize(matches: list[dict], grouped: dict, orders: list[dict], open_lots: list[dict], account_nav: float) -> dict:
    pnl_values = [m["realized_pnl_gross"] for m in matches]
    wins = [v for v in pnl_values if v > 1e-9]
    losses = [v for v in pnl_values if v < -1e-9]
    gross_profit = sum(wins)
    gross_loss = -sum(losses)
    net_pnl = sum(pnl_values)
    daily_values = [v["realized_pnl"] for v in grouped["daily"].values()]
    return {
        "document_status": "ORDER_ONLY_DIAGNOSTICS_UNRECONCILED",
        "performance_claim_approved": False,
        "account_id": ACCOUNT,
        "source": "moomoo CLI simulated order history (read-only)",
        "range_utc": [iso_from_us(START_US), iso_from_us(END_US)],
        "starting_capital_assumption_usd": 100000.0,
        "account_nav_snapshot_usd": account_nav,
        "orders_returned_unique": len(orders),
        "filled_orders": sum(1 for o in orders if int(o["status"]) == 4 and float(o["cum_qty"]) > 0),
        "unfilled_or_cancelled_orders": sum(1 for o in orders if int(o["status"]) != 4 or float(o["cum_qty"]) <= 0),
        "closed_lot_matches": len(matches),
        "winning_closed_lots": len(wins),
        "losing_closed_lots": len(losses),
        "scratch_closed_lots": sum(1 for v in pnl_values if abs(v) <= 1e-9),
        "win_rate_closed_lot_pct": len(wins) / len(matches) * 100 if matches else None,
        "gross_profit_usd": gross_profit,
        "gross_loss_usd": gross_loss,
        "net_realized_pnl_gross_usd": net_pnl,
        "profit_factor": gross_profit / gross_loss if gross_loss else None,
        "average_win_usd": gross_profit / len(wins) if wins else None,
        "average_loss_usd": gross_loss / len(losses) if losses else None,
        "payoff_ratio": (gross_profit / len(wins)) / (gross_loss / len(losses)) if wins and losses else None,
        "largest_win_usd": max(wins) if wins else None,
        "largest_loss_usd": min(losses) if losses else None,
        "daily_realized_pnl_et": grouped["daily"],
        "positive_days": sum(1 for v in daily_values if v > 1e-9),
        "negative_days": sum(1 for v in daily_values if v < -1e-9),
        "flat_days": sum(1 for v in daily_values if abs(v) <= 1e-9),
        "best_day_gross_pnl_usd": max(daily_values) if daily_values else None,
        "worst_day_gross_pnl_usd": min(daily_values) if daily_values else None,
        "daily_stddev_gross_pnl_usd": None,
        "gross_notional_traded_usd": sum(v["gross_notional"] for v in grouped["daily"].values()),
        "nav_change_vs_official_initial_capital_usd": account_nav - 100000.0,
        "nav_change_vs_official_initial_capital_pct": (account_nav / 100000.0 - 1) * 100,
        "reconciliation_gap_usd_nav_minus_start_minus_reconstructed_pnl": account_nav - 100000.0 - net_pnl,
        "open_lots_at_end": open_lots,
        "not_computed": {
            "risk_adjusted_return": "Requires a reconciled NAV/equity curve.",
            "maximum_drawdown": "Requires intraday mark-to-market NAV; daily FIFO P&L is not an equity curve.",
            "sharpe_ratio": "Requires verified periodic returns and a return-frequency convention.",
            "sortino_ratio": "Requires verified periodic returns and downside deviations.",
        },
        "caveats": [
            "These FIFO figures are diagnostics only and are not account performance.",
            "Order history does not expose all expiry, exercise, assignment, forced-liquidation, fee, or cash-flow events.",
            "Closed-lot win rate uses FIFO lot matching, not a manually grouped trade-session definition.",
            "The $100,000 starting capital is the official challenge assumption; external cash flows were not independently reconstructed.",
            "A current NAV snapshot minus official starting capital is not a risk-adjusted return calculation.",
        ],
    }


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    combined: dict[str, dict] = {}
    pages: list[dict] = []
    for market in ("US_OPTION", "US"):
        fetched, page_meta = fetch_all(market)
        pages.extend(page_meta)
        for order in fetched:
            combined[str(order["order_id"])] = order
    orders = sorted(combined.values(), key=lambda x: (int(x["create_time"]), int(x["order_id"])))
    matches, grouped, open_lots = reconstruct(orders)
    funds, positions, observed_at = fetch_snapshot()
    account_nav = float(funds.get("total_asset") or 0)
    nonzero_positions = [p for p in positions if abs(float(p.get("qty") or 0)) > 1e-9]
    summary = summarize(matches, grouped, orders, open_lots, account_nav)
    daily = summary["daily_realized_pnl_et"]
    if daily:
        mean = sum(v["realized_pnl"] for v in daily.values()) / len(daily)
        variance = sum((v["realized_pnl"] - mean) ** 2 for v in daily.values()) / len(daily)
        summary["daily_stddev_gross_pnl_usd"] = variance ** 0.5

    net_fill_cash_flow = 0.0
    for order in orders:
        qty = float(order["cum_qty"])
        price = float(order["avg_fill_price"])
        if qty <= 0 or price <= 0:
            continue
        _, multiplier = kind_and_multiplier(order["symbol"])
        notional = qty * price * multiplier
        net_fill_cash_flow += notional if int(order["side"]) == 2 else -notional
    open_long_cost = sum(lot["qty"] * lot["price"] * lot["multiplier"] for lot in open_lots if lot["qty"] > 0)
    open_short_proceeds = sum(-lot["qty"] * lot["price"] * lot["multiplier"] for lot in open_lots if lot["qty"] < 0)
    limit_proxies = official_limit_history_proxies(orders)

    exported_at = datetime.now(timezone.utc).isoformat()
    raw_path = OUT / "orders_raw.json"
    raw_path.write_text(json.dumps({
        "account_id": ACCOUNT,
        "exported_at_utc": exported_at,
        "pagination": pages,
        "orders": orders,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    write_csv(OUT / "orders.csv", orders)
    write_csv(OUT / "fifo_realized_matches.csv", matches)
    diagnostics_path = OUT / "order_only_diagnostics_UNRECONCILED.json"
    diagnostics_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "metrics.json").write_text(json.dumps({
        "document_status": "SUPERSEDED_DO_NOT_USE_AS_ACCOUNT_PERFORMANCE",
        "reason": "The former metrics file could be mistaken for reconciled account performance.",
        "replacement": diagnostics_path.name,
        "performance_claim_approved": False,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    account_snapshot = {
        "account_id": ACCOUNT,
        "observed_at_utc": observed_at,
        "source": "moomoo CLI sim account funds (read-only)",
        "funds": funds,
        "positions_record_count": len(positions),
        "nonzero_position_count": len(nonzero_positions),
        "nonzero_positions": nonzero_positions,
    }
    (OUT / "account_snapshot.json").write_text(json.dumps(account_snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "positions_snapshot.json").write_text(json.dumps({
        "account_id": ACCOUNT,
        "observed_at_utc": observed_at,
        "source": "moomoo CLI sim position (read-only)",
        "positions": positions,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    audit = {
        "schema_version": "1.0",
        "account_id": ACCOUNT,
        "generated_at_utc": exported_at,
        "scope": {
            "current_competition_account_only": True,
            "old_account_position_or_order_details_included": False,
            "useful_kline_caches_retained": True,
            "trading_or_account_writes_performed": False,
        },
        "verified_account_snapshot": account_snapshot,
        "official_starting_capital_assumption_usd": 100000.0,
        "actual_account_opening_cash_verified": False,
        "external_cash_flows_verified": False,
        "snapshot_only_comparison": {
            "nav_change_usd": account_nav - 100000.0,
            "nav_change_pct": (account_nav / 100000.0 - 1) * 100,
            "interpretation": "Snapshot difference only. Not risk-adjusted return; not a reconciled trading result.",
            "performance_claim_approved": False,
        },
        "returned_order_history": {
            "unique_orders": len(orders),
            "filled_orders": summary["filled_orders"],
            "unfilled_or_cancelled_orders": summary["unfilled_or_cancelled_orders"],
            "filled_orders_by_et_day": {day: values["orders"] for day, values in daily.items()},
            "pagination_page_counts": pages,
        },
        "official_limit_history_proxies": limit_proxies,
        "unreconciled_order_only_diagnostics": {
            "document_status": "ORDER_ONLY_DIAGNOSTICS_UNRECONCILED",
            "closed_lot_matches": len(matches),
            "winning_closed_lots": summary["winning_closed_lots"],
            "losing_closed_lots": summary["losing_closed_lots"],
            "win_rate_closed_lot_pct": summary["win_rate_closed_lot_pct"],
            "gross_profit_usd": summary["gross_profit_usd"],
            "gross_loss_usd": summary["gross_loss_usd"],
            "net_realized_pnl_gross_usd": summary["net_realized_pnl_gross_usd"],
            "profit_factor": summary["profit_factor"],
            "net_cash_flow_from_returned_fills_usd": net_fill_cash_flow,
            "open_lot_count_from_order_reconstruction": len(open_lots),
            "open_long_cost_from_order_reconstruction_usd": open_long_cost,
            "open_short_proceeds_from_order_reconstruction_usd": open_short_proceeds,
            "current_platform_nonzero_position_count": len(nonzero_positions),
            "reconciliation_gap_usd_nav_minus_start_minus_reconstructed_pnl": account_nav - 100000.0 - summary["net_realized_pnl_gross_usd"],
            "reconciled": False,
            "performance_claim_approved": False,
        },
        "missing_evidence_for_risk_adjusted_scoring": [
            "Complete official fill/cash-flow ledger including fees.",
            "Expiry, exercise, assignment, corporate-action, and forced-liquidation records.",
            "Intraday mark-to-market NAV history and a verified equity curve.",
            "Reconciled maximum drawdown, Sharpe/Sortino, and return-frequency methodology.",
            "Complete coordinator decisions.jsonl, risk_audit.jsonl, and quant_signals.jsonl exports.",
            "End-to-end cloud-agent session evidence tied to the same decisions.",
            "Backtest/walk-forward report and tick-level strategy-model report.",
        ],
        "submission_ready": False,
        "integrity_note": "No evidence, run record, fill, or agent conversation has been fabricated.",
    }
    (OUT / "new_account_audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({
        "output_directory": str(OUT),
        "observed_at_utc": observed_at,
        "nav_snapshot_usd": account_nav,
        "nonzero_positions": len(nonzero_positions),
        "unique_orders": len(orders),
        "filled_orders": summary["filled_orders"],
        "closed_lot_matches": len(matches),
        "win_rate_pct": summary["win_rate_closed_lot_pct"],
        "net_realized_pnl_gross_usd": summary["net_realized_pnl_gross_usd"],
        "profit_factor": summary["profit_factor"],
        "nav_change_usd": summary["nav_change_vs_official_initial_capital_usd"],
        "reconciliation_gap_usd": summary["reconciliation_gap_usd_nav_minus_start_minus_reconstructed_pnl"],
        "open_lots": len(open_lots),
        "official_limit_history_proxies": limit_proxies,
        "performance_claim_approved": False,
        "submission_ready": False,
        "files": [p.name for p in sorted(OUT.iterdir())],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
