"""Preview.10: one authorized US symbol, one read-only quote stream over stdio."""

from datetime import datetime, timedelta
import inspect
import json
import logging
import math
import os
import re
import sys
import tempfile
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


# Reviewed US dates only. A matching live OpenD state is independently required.
HOLIDAYS = {
    2026: '0101 0119 0216 0403 0525 0619 0703 0907 1126 1225'.split(),
    2027: '0101 0118 0215 0326 0531 0618 0705 0906 1125 1224'.split(),
    2028: '0117 0221 0414 0529 0619 0704 0904 1123 1225'.split(),
}
HALF_DAYS = {'2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24'}
SESSIONS = {'PRE': 'ETH', 'POST': 'ETH', 'RTH': 'RTH', 'OVERNIGHT': 'ALL'}
STATES = {'PRE': {'PRE_MARKET_BEGIN'}, 'POST': {'AFTER_HOURS_BEGIN'},
          'RTH': {'MORNING', 'AFTERNOON'}, 'OVERNIGHT': {'OVERNIGHT'}}
COMMON_TYPES = {'AUTO_MATCH', 'NON_AUTO_MATCH', 'INTER_AUTO_MATCH', 'INTER_NON_AUTO_MATCH',
                'ODD_LOT', 'CROSS_MARKET', 'ODD_LOT_CROSS_MARKET'}
REGULAR = COMMON_TYPES | {'MARKET_CENTER_OPENING', 'MARKET_CENTER_OPEN_PRICE'}
EXTENDED = COMMON_TYPES | {'T', 'EXTENDED_TRADING_HOURS'}
STATE_FIELDS = {'code', 'stock_name', 'market_state'}
TICK_FIELDS = {'code', 'name', 'time', 'price', 'volume', 'turnover', 'ticker_direction', 'sequence', 'type'}
BAR_FIELDS = {'code', 'name', 'time_key', 'open', 'high', 'low', 'close', 'volume', 'turnover',
              'pe_ratio', 'turnover_rate', 'last_close'}
TIME = re.compile(r'\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,6})?', re.ASCII)
INVALID = 'Invalid market data. Try again later.'


class Rejected(Exception):
    """Only fixed, local messages may be sent to the parent."""


def now_ms():
    return time.time_ns() // 1_000_000


def window(now, zone):
    local = datetime.fromtimestamp(now / 1000, zone)
    minute = local.hour * 60 + local.minute
    day = local.date() + timedelta(days=int(minute >= 1200))
    if day.year not in HOLIDAYS:
        raise Rejected('The US trading calendar for this year has not been verified.')
    if day.weekday() >= 5 or day.strftime('%m%d') in HOLIDAYS[day.year]:
        raise Rejected('US markets are closed. No quotes are available for this session.')
    close = 780 if day.isoformat() in HALF_DAYS else 960
    if minute >= 1200 or minute < 240:
        phase, start, end = 'OVERNIGHT', -240, 240
    elif minute < 570:
        phase, start, end = 'PRE', 240, 570
    elif minute < close:
        phase, start, end = 'RTH', 570, close
    else:
        phase, start, end = 'POST', close, 1200
    midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
    return (phase, *(int((midnight + timedelta(minutes=m)).timestamp()) * 1000 for m in (start, end)))


def timestamp(text, zone, *, minute=False):
    if not isinstance(text, str) or not TIME.fullmatch(text):
        raise Rejected(INVALID)
    try:
        d = datetime.fromisoformat(text).replace(tzinfo=zone)
        # Neither missing nor ambiguous Eastern wall times have a unique interpretation.
        if d.utcoffset() != d.replace(fold=1).utcoffset() or (minute and (d.second or d.microsecond)):
            raise Rejected(INVALID)
        return int(d.replace(microsecond=0).timestamp()) * 1000 + d.microsecond // 1000
    except (ValueError, OverflowError, OSError):
        raise Rejected(INVALID) from None


def positive(value):
    if type(value) not in (int, float) or not 0 < value < 2**53 or not math.isfinite(value):
        raise Rejected(INVALID)
    return value


def checked(reply):
    if not isinstance(reply, tuple) or len(reply) != 2 or type(reply[0]) is not int or reply[0] != 0:
        raise Rejected('Quote request failed. Check your local OpenD connection and market data permissions.')
    return reply[1]


def records(reply, code, fields, limit):
    frame = checked(reply)
    if len(frame) > limit:
        raise Rejected(INVALID)
    rows = frame.to_dict('records')
    if not isinstance(rows, list) or len(rows) != len(frame):
        raise Rejected(INVALID)
    for row in rows:
        if not isinstance(row, dict) or row.get('code') != code or row.keys() - fields:
            raise Rejected(INVALID)
    return rows


def latest(rows, span, observed, zone):
    phase, start, end = span
    ticks = {}
    for row in rows:
        if row.get('type') not in (REGULAR if phase == 'RTH' else EXTENDED):
            continue
        stamp = timestamp(row.get('time'), zone)
        if stamp > observed:
            raise Rejected('Trade timestamp is in the future. Check the system clock.')
        if not start <= stamp < end or observed - stamp > 15_000:
            continue
        sequence = row.get('sequence')
        if type(sequence) is not int or not -(2**63) <= sequence < 2**63:
            raise Rejected(INVALID)
        key = stamp, sequence
        price = positive(row.get('price'))
        positive(row.get('volume'))
        if key in ticks and ticks[key] != price:
            raise Rejected(INVALID)
        ticks[key] = price
    if not ticks:
        return None, None
    key = max(ticks)
    return key[0], ticks[key]


def candles(rows, span, observed, zone):
    _, left, right = span
    selected = {}
    for row in rows:
        # OpenD labels the minute END, including a 00:00:00 close.
        end = timestamp(row.get('time_key'), zone, minute=True)
        start = end - 60_000
        if start > observed:
            raise Rejected(INVALID)
        if not left <= start < right:
            continue
        bar = {key: positive(row.get(key)) for key in ('open', 'high', 'low', 'close')}
        if not all(bar['low'] <= bar[key] <= bar['high'] for key in ('open', 'close')):
            raise Rejected(INVALID)
        bar.update(start=start, complete=end <= observed)
        if start in selected and selected[start] != bar:
            raise Rejected(INVALID)
        selected[start] = bar
    return [selected[k] for k in sorted(selected)]


def open_quotes():
    try:
        # Lazy import, after stdout and the SDK log root have been isolated.
        from moomoo import OpenQuoteContext, Session, SubType, KLType, AuType, RET_OK
        if (type(RET_OK) is not int or RET_OK != 0 or
                (Session.ALL, Session.ETH, Session.RTH, SubType.TICKER, SubType.K_1M,
                 KLType.K_1M, AuType.NONE) != ('ALL', 'ETH', 'RTH', 'TICKER', 'K_1M', 'K_1M', 'None') or
                'session' not in inspect.signature(OpenQuoteContext.subscribe).parameters):
            raise Rejected('The quote SDK does not support this trading session.')
    except (ImportError, AttributeError, SystemExit):
        raise Rejected('Quote SDK unavailable. Check your local Python environment.') from None
    return OpenQuoteContext(host='127.0.0.1', port=11111)


class Feed:
    def __init__(self, symbol):
        if not re.fullmatch('[A-Z]{1,5}', symbol):
            raise Rejected('Enter a US ticker symbol using 1 to 5 uppercase letters.')
        self.symbol, self.code = symbol, 'US.' + symbol
        self.zone = ZoneInfo('America/New_York')
        self.ctx = self.session = None

    def poll(self):
        if self.ctx is None:
            window(now_ms(), self.zone)  # reject closed dates before importing the SDK
            self.ctx = open_quotes()
        begin = time.monotonic_ns()
        before = now_ms()
        span = window(before, self.zone)
        phase, left, right = span
        state = records(self.ctx.get_market_state([self.code]), self.code, STATE_FIELDS, 1)
        if len(state) != 1 or state[0].get('market_state') not in STATES[phase]:
            raise Rejected('Market status does not match the current Eastern time session. Quotes are unavailable.')
        session = SESSIONS[phase]
        if session != self.session:
            self.session = None
            checked(self.ctx.subscribe([self.code], ['TICKER', 'K_1M'], is_first_push=False,
                                       subscribe_push=False, extended_time=False, session=session))
            self.session = session
        ticks = records(self.ctx.get_rt_ticker(self.code, num=100), self.code, TICK_FIELDS, 100)
        # Do not promote a forming bar to complete due to K-line request latency.
        observed = now_ms()
        stamp, price = latest(ticks, span, observed, self.zone)
        data = self.ctx.get_cur_kline(self.code, num=180, ktype='K_1M', autype='None')
        bars = candles(records(data, self.code, BAR_FIELDS, 180), span, observed, self.zone)
        done = now_ms()
        if (not left <= before <= observed <= done < right or done - before > 5_000 or
                time.monotonic_ns() - begin > 5_000_000_000):
            raise Rejected('The response took too long or the session changed. Request a new sample.')
        if stamp is not None and done - stamp > 15_000:
            stamp = price = None
        return dict(ok=True, symbol=self.symbol, phase=phase, observedAt=observed,
                    tradeTime=stamp, price=price, rows=bars)

    def close(self):
        if self.ctx is not None:
            self.ctx.close()


def serve(args, source, out):
    feed = None
    try:
        while True:
            line = source.readline(8)
            if not line:
                return
            try:
                if line not in (b'poll\n', b'poll\r\n'):
                    while line and not line.endswith(b'\n'):
                        line = source.readline(4096)
                    if not line:
                        return  # never act on a partial request at EOF
                    raise Rejected('Only poll requests are accepted.')
                if feed is None:
                    feed = Feed(args[0] if len(args) == 1 else '')
                result = feed.poll()
            except Rejected as e:
                result = dict(ok=False, error=str(e))
            except ZoneInfoNotFoundError:
                result = dict(ok=False, error='US Eastern time zone data is missing.')
            except (Exception, SystemExit):
                result = dict(ok=False, error='Cannot read quotes. Check your local OpenD connection.')
            out.write((json.dumps(result, ensure_ascii=True, allow_nan=False, separators=(',', ':')) + '\n').encode('ascii'))
            out.flush()
    finally:
        if feed is not None:
            feed.close()


def main():
    # Keep one private binary pipe for replies. Even SDK native writes and late
    # shutdown messages go to the null device for the rest of this child process.
    with os.fdopen(os.dup(sys.stdout.fileno()), 'wb') as out, open(os.devnull, 'wb') as sink:
        os.dup2(sink.fileno(), sys.stdout.fileno())
        os.dup2(sink.fileno(), sys.stderr.fileno())
        with tempfile.TemporaryDirectory(prefix='TradingSys-lab-preview10-') as root:
            os.environ['APPDATA' if os.name == 'nt' else 'HOME'] = root
            loggers = [logging.getLogger(name) for name in ('FTFileLog', 'FTConsoleLog')]
            for logger in loggers:
                logger.disabled = True
                logger.propagate = False
            try:
                serve(sys.argv[1:], sys.stdin.buffer, out)
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                for logger in loggers:
                    for handler in list(logger.handlers):
                        logger.removeHandler(handler)
                        handler.close()


if __name__ == '__main__':
    main()
