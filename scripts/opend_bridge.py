# -*- coding: utf-8 -*-
"""
opend_bridge.py — OpenD实时推送桥接器
连接本地OpenD网关(127.0.0.1:11111)，订阅行情推送(毫秒级)，
持仓/资金走持久连接本地RPC(1秒刷新，无CLI进程开销)。
状态原子写入 data/realtime_state.json，dashboard读取该文件实现近零延迟。

用法: python scripts/opend_bridge.py [--discover]
  --discover: 仅列出交易账户(找比赛账户acc_id)后退出
前提: OpenD已启动并登录。
"""
import json
import os
import sys
import time
import threading
from datetime import datetime, timezone

from moomoo import (
    OpenQuoteContext, OpenSecTradeContext, SubType, RET_OK,
    TrdMarket, TrdEnv, SecurityFirm, StockQuoteHandlerBase,
)

HOST = os.environ.get('OPEND_HOST', '127.0.0.1')
PORT = int(os.environ.get('OPEND_PORT', '11111'))
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_PATH = os.path.join(BASE, 'data', 'realtime_state.json')
COMPETITION_CARD = '5857187'  # 比赛账户短号，用于匹配acc_id

WATCHLIST = ['US.QQQ', 'US.SPY', 'US.TQQQ', 'US.SQQQ', 'US.SPXL', 'US.SPXS',
             'US.SOXL', 'US.BE', 'US.SNDK', 'US.MU', 'US.ASST', 'US.COIN',
             'US.GS', 'US.AMD', 'US.RKLB', 'US.CONL', 'US.ANT', 'US.BEX',
             'US.AMDL', 'US.ASSX', 'US.SNXX', 'US.SNDQ']

state = {
    'updated': None,
    'quotes_updated': None,
    'account_updated': None,
    'quotes': {},          # symbol -> {last_price, change_rate, volume, ...}
    'positions': [],
    'funds': {},
    'connected': False,
    'quote_connected': False,
    'account_connected': False,
    'last_quote_error': None,
    'last_account_error': None,
    'push_count': 0,
}
lock = threading.Lock()
_last_write = [0.0]


def write_state(force=False):
    now = time.time()
    if not force and now - _last_write[0] < 0.2:  # throttle 200ms
        return
    _last_write[0] = now
    with lock:
        state['updated'] = datetime.now(timezone.utc).isoformat()
        tmp = STATE_PATH + '.tmp'
        os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False)
        os.replace(tmp, STATE_PATH)


class QuoteHandler(StockQuoteHandlerBase):
    def on_recv_rsp(self, rsp_pb):
        ret, data = super().on_recv_rsp(rsp_pb)
        if ret != RET_OK:
            return ret, data
        with lock:
            for _, row in data.iterrows():
                sym = row['code']
                state['quotes'][sym] = {
                    'last_price': float(row['last_price']),
                    'open': float(row.get('open_price', 0)),
                    'high': float(row.get('high_price', 0)),
                    'low': float(row.get('low_price', 0)),
                    'prev_close': float(row.get('prev_close_price', 0)),
                    'volume': float(row.get('volume', 0)),
                    'turnover': float(row.get('turnover', 0)),
                    'amplitude': float(row.get('amplitude', 0)),
                    'change_rate': float(row.get('change_rate', 0)),
                    'sec_status': str(row.get('sec_status', '')),
                    'update_time': str(row.get('update_time', '')),
                }
            state['push_count'] += 1
            state['quotes_updated'] = datetime.now(timezone.utc).isoformat()
            state['quote_connected'] = True
            state['last_quote_error'] = None
            state['connected'] = state['quote_connected'] and state['account_connected']
        write_state()
        return ret, data


def find_competition_account(trade_ctx):
    ret, data = trade_ctx.accinfo_query(trd_env=TrdEnv.SIMULATE)
    if ret != RET_OK:
        print('accinfo_query failed:', data)
        return None
    print('模拟账户列表:')
    for _, row in data.iterrows():
        print(' ', dict(row))
    # match by card_num / acc_id containing competition short number
    for _, row in data.iterrows():
        vals = ' '.join(str(v) for v in row.values)
        if COMPETITION_CARD in vals:
            return int(row['acc_id'])
    return None


def main():
    discover = '--discover' in sys.argv
    quote_ctx = OpenQuoteContext(host=HOST, port=PORT)
    trade_ctx = OpenSecTradeContext(filter_trdmarket=TrdMarket.US, host=HOST, port=PORT,
                                  security_firm=SecurityFirm.FUTUSG)

    acc_id = find_competition_account(trade_ctx)
    if discover:
        quote_ctx.close()
        trade_ctx.close()
        return
    if acc_id is None:
        print('未找到比赛账户，退出')
        quote_ctx.close()
        trade_ctx.close()
        sys.exit(1)
    print('比赛账户 acc_id =', acc_id)

    # subscribe quotes with push
    quote_ctx.set_handler(QuoteHandler())
    ret, err = quote_ctx.subscribe(WATCHLIST, [SubType.QUOTE], subscribe_push=True)
    if ret != RET_OK:
        print('subscribe failed:', err)
        with lock:
            state['quote_connected'] = False
            state['last_quote_error'] = str(err)
            state['connected'] = False
    else:
        print('已订阅', len(WATCHLIST), '个标的行情推送')
        with lock:
            state['quote_connected'] = True
            state['last_quote_error'] = None
            state['connected'] = state['quote_connected'] and state['account_connected']
    write_state(force=True)

    # positions/funds loop via persistent connection (fast local RPC)
    def poll_account():
        while True:
            account_ok = False
            try:
                ret, pos = trade_ctx.position_list_query(trd_env=TrdEnv.SIMULATE, acc_id=acc_id)
                if ret == RET_OK:
                    rows = []
                    for _, r in pos.iterrows():
                        qty = float(r['qty'])
                        market_val = float(r.get('market_val', 0))
                        rows.append({
                            'symbol': r['code'], 'qty': qty,
                            'cost_price': float(r['cost_price']),
                            'cur_price': market_val / abs(qty) if qty else 0,
                            'market_val': market_val,
                            'pl_ratio': float(r.get('pl_ratio', 0)),
                            'pl_val': float(r.get('pl_val', 0)),
                            'position_side': str(r.get('position_side', '')),
                        })
                    with lock:
                        state['positions'] = rows
                    account_ok = True
                else:
                    with lock:
                        state['account_connected'] = False
                        state['connected'] = False
                        state['last_account_error'] = f'position_list_query: {pos}'

                ret2, funds = trade_ctx.accinfo_query(trd_env=TrdEnv.SIMULATE, acc_id=acc_id)
                if ret2 == RET_OK and len(funds):
                    f = funds.iloc[0]
                    with lock:
                        state['funds'] = {
                            'total_asset': float(f.get('total_assets', 0)),
                            'balance': float(f.get('cash', 0)),
                            'max_power_long': float(f.get('power', 0)),
                            'market_val': float(f.get('market_val', 0)),
                        }
                else:
                    account_ok = False
                    with lock:
                        state['last_account_error'] = f'accinfo_query: {funds}'

                with lock:
                    state['account_connected'] = account_ok
                    state['connected'] = state['quote_connected'] and account_ok
                    if account_ok:
                        state['account_updated'] = datetime.now(timezone.utc).isoformat()
                        state['last_account_error'] = None
                write_state()
            except Exception as e:
                print('poll error:', e)
                with lock:
                    state['account_connected'] = False
                    state['connected'] = False
                    state['last_account_error'] = str(e)
                write_state(force=True)
            time.sleep(1.0)

    t = threading.Thread(target=poll_account, daemon=True)
    t.start()
    print('桥接运行中: 行情推送 + 持仓1秒RPC →', STATE_PATH)
    try:
        while True:
            time.sleep(5)
            write_state(force=True)
    except KeyboardInterrupt:
        pass
    finally:
        quote_ctx.close()
        trade_ctx.close()


if __name__ == '__main__':
    main()