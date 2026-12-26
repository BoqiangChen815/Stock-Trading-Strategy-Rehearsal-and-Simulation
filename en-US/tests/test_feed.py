"""Offline only: deny real SDK imports and sockets before loading the module under test."""

import sys


def offline(event, args):
    if (event.startswith('socket.') or event in ('subprocess.Popen', 'os.system') or
            (event == 'import' and args[0].split('.')[0] in {'moomoo', 'futu', 'worker'})):
        raise AssertionError('Offline test boundary')


sys.addaudithook(offline)
assert 'moomoo' not in sys.modules

import contextlib
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
import logging
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zoneinfo


SCRIPT = Path(__file__).resolve().parents[1] / 'feed' / 'read_quotes.py'
try:
    zoneinfo.ZoneInfo('America/New_York')
except zoneinfo.ZoneInfoNotFoundError:
    # Bare Windows Python may lack the IANA database. Only the tzif data file
    # is used here, without placing any SDK or venv package on sys.path.
    tz = Path(os.environ['LOCALAPPDATA']) / 'TradingSys/opend-venv/Lib/site-packages/tzdata/zoneinfo'
    zoneinfo.reset_tzpath([str(tz)])

spec = importlib.util.spec_from_file_location('lab_feed', SCRIPT)
feed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feed)


def epoch(text, utc_offset=-5):
    d = datetime.fromisoformat(text).replace(tzinfo=timezone(timedelta(hours=utc_offset)))
    return int(d.timestamp() * 1000)


NIGHT = '2026-12-15 22:10:30'
CODE = 'US.SOXL'


def tick(text=NIGHT, **changes):
    return dict(code=CODE, type='T', price=12.5, time=text, volume=1, sequence=128) | changes


def bar(text='2026-12-15 22:11:00', **changes):
    return dict(code=CODE, time_key=text, open=12, high=13, low=11, close=12.5) | changes


class Frame(list):
    def to_dict(self, mode):
        assert mode == 'records'
        return list(self)


class FakeQuotes:
    """Narrow fake API. No SDK package or network dispatcher behind this object."""
    def __init__(self, *, host, port):
        self.address = host, port
        self.closed = 0
        self.states = [dict(code=CODE, market_state='OVERNIGHT')]
        self.bars = [bar()]
        self.ticks = [tick()]
        self.calls = []
        self.subscriptions = []

    def get_market_state(self, codes):
        self.calls.append(('state', codes))
        return 0, Frame(self.states)

    def subscribe(self, codes, types, *, is_first_push, subscribe_push, extended_time, session):
        self.subscriptions.append((codes, types, is_first_push, subscribe_push, extended_time, session))
        return 0, None

    def get_rt_ticker(self, code, *, num):
        self.calls.append(('ticker', code, num))
        return 0, Frame(self.ticks)

    def get_cur_kline(self, code, *, num, ktype, autype):
        self.calls.append(('minute', code, num, ktype, autype))
        return 0, Frame(self.bars)

    def close(self):
        self.closed += 1


def module(quote_type):
    return SimpleNamespace(OpenQuoteContext=quote_type, RET_OK=0, AuType=SimpleNamespace(NONE='None'),
                           KLType=SimpleNamespace(K_1M='K_1M'), SubType=SimpleNamespace(K_1M='K_1M', TICKER='TICKER'),
                           Session=SimpleNamespace(ALL='ALL', ETH='ETH', RTH='RTH'))


class FeedTests(unittest.TestCase):
    def setUp(self):
        self.created = []
        created = self.created

        class Quote(FakeQuotes):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                created.append(self)

        self.sdk = module(Quote)
        mods = patch.dict(sys.modules, {'moomoo': self.sdk})
        mods.start()
        self.addCleanup(mods.stop)
        clock = patch.object(feed, 'now_ms', return_value=epoch(NIGHT))
        self.clock = clock.start()
        self.addCleanup(clock.stop)

    def run_lines(self, data=b'poll\n', args=('SOXL',)):
        out = io.BytesIO()
        feed.serve(args, io.BytesIO(data), out)
        raw = out.getvalue().decode('ascii')
        self.assertEqual(raw.count('\n'), data.count(b'\n'))
        if raw:
            self.assertTrue(raw.endswith('\n'))
        return [json.loads(line) for line in raw.splitlines()]

    def poll_fake(self, ctx):
        with patch.object(feed, 'open_quotes', return_value=ctx):
            return self.run_lines()[0]

    def assert_error(self, data):
        self.assertEqual(set(data), {'ok', 'error'})
        self.assertIs(data['ok'], False)
        self.assertRegex(data['error'], r'^[A-Z][ -~]*[.]$')
        self.assertNotIn('PRIVATE', data['error'])

    def test_eof_invalid_or_partial_line_never_opens(self):
        lines = b'\npoll \n poll\nPOLL\n\xff\npoll\0\npoll\r\r\n' + b'a' * 20000 + b'poll\npoll'
        for result in self.run_lines(lines):
            self.assert_error(result)
        self.assertEqual(self.run_lines(b''), [])
        self.assertFalse(self.created)

    def test_invalid_symbols(self):
        for args in [(), ('',), ('US.SOXL',), ('soxl',), ('SOXL\n',), ('SOXL', 'US'), ('S1',), ('ABCDEF',), ('K',)]:
            with self.subTest(args=args):
                self.assert_error(self.run_lines(args=args)[0])
        self.assertFalse(self.created)

    def test_protocol_subscription_and_close(self):
        with patch.dict(os.environ, {'MOOMOO_OPEND_PORT': '9999'}):
            one, bad, two = self.run_lines(b'poll\r\nhelp\npoll\n')
        self.assert_error(bad)
        self.assertEqual(one, two)
        self.assertEqual(one, dict(ok=True, symbol='SOXL', phase='OVERNIGHT', observedAt=epoch(NIGHT),
                                   price=12.5, tradeTime=epoch(NIGHT), rows=[dict(open=12, high=13, low=11,
                                      close=12.5, start=epoch('2026-12-15 22:10:00'), complete=False)]))
        ctx, = self.created
        self.assertEqual(ctx.address, ('127.0.0.1', 11111))
        self.assertEqual(ctx.closed, 1)
        self.assertEqual(ctx.subscriptions, [([CODE], ['TICKER', 'K_1M'], False, False, False, 'ALL')])
        self.assertEqual(ctx.calls, [('state', [CODE]), ('ticker', CODE, 100), ('minute', CODE, 180, 'K_1M', 'None')] * 2)

    def test_invalid_component_never_connects(self):
        self.sdk.Session.ALL = 'OVERNIGHT'
        self.assert_error(self.run_lines()[0])
        self.assertFalse(self.created)

    def test_automatic_sessions_and_boundaries(self):
        ctx = FakeQuotes(host='', port=0)
        ctx.bars = []
        reader = feed.Feed('SOXL')
        with patch.object(feed, 'open_quotes', return_value=ctx):
            for moment, state, phase, kind in [
                    ('03:59:59', 'OVERNIGHT', 'OVERNIGHT', 'T'),
                    ('04:00:00', 'PRE_MARKET_BEGIN', 'PRE', 'EXTENDED_TRADING_HOURS'),
                    ('09:30:00', 'MORNING', 'RTH', 'MARKET_CENTER_OPENING'),
                    ('15:59:59', 'AFTERNOON', 'RTH', 'AUTO_MATCH'),
                    ('16:00:00', 'AFTER_HOURS_BEGIN', 'POST', 'ODD_LOT'),
                    ('20:00:00', 'OVERNIGHT', 'OVERNIGHT', 'T')]:
                text = '2026-12-15 ' + moment
                self.clock.return_value = epoch(text)
                ctx.states[0]['market_state'] = state
                ctx.ticks = [tick(text, type=kind)]
                got = reader.poll()
                self.assertEqual((got['phase'], got['tradeTime'], got['rows']), (phase, epoch(text), []))
        self.assertEqual([s[-1] for s in ctx.subscriptions], ['ALL', 'ETH', 'RTH', 'ETH', 'ALL'])

    def test_calendar_early_close_and_summer_time(self):
        for text, offset, state, phase in [('2026-12-24 13:00:00', -5, 'AFTER_HOURS_BEGIN', 'POST'),
                                          ('2026-07-06 09:30:00', -4, 'MORNING', 'RTH'),
                                          ('2026-07-05 20:00:00', -4, 'OVERNIGHT', 'OVERNIGHT')]:
            self.clock.return_value = epoch(text, offset)
            ctx = FakeQuotes(host='', port=0)
            ctx.states[0]['market_state'] = state
            ctx.ticks, ctx.bars = [tick(text, type='AUTO_MATCH')], []
            got = self.poll_fake(ctx)
            self.assertEqual((got['phase'], got['tradeTime']), (phase, epoch(text, offset)))

    def test_closed_dates_and_unreviewed_year(self):
        for text in ['2026-12-24 20:00:00', '2026-12-25 09:59:00', '2026-12-19 03:00:00',
                     '2026-12-18 20:01:00', '2029-01-03 09:59:00']:
            self.clock.return_value = epoch(text)
            self.assert_error(self.run_lines()[0])
        self.assertFalse(self.created)

    def test_midnight_uses_one_overnight_window(self):
        self.clock.return_value = epoch('2026-12-16 00:00:05')
        ctx = FakeQuotes(host='', port=0)
        ctx.ticks = [tick('2026-12-15 23:59:59.500')]
        ctx.bars = [bar('2026-12-16 00:01:00'), bar('2026-12-15 20:00:00'), bar('2026-12-16 00:00:00'),
                    bar('2026-12-15 00:01:00'), bar('2026-12-15 20:01:00'), bar('2026-12-16 00:00:00')]
        got = self.poll_fake(ctx)
        self.assertEqual(got['tradeTime'], epoch('2026-12-15 23:59:59.500'))
        self.assertEqual([(r['start'], r['complete']) for r in got['rows']], [
            (epoch('2026-12-15 20:00:00'), True), (epoch('2026-12-15 23:59:00'), True),
            (epoch('2026-12-16 00:00:00'), False)])

    def test_at_open_excludes_previous_session_even_within_15_seconds(self):
        self.clock.return_value = epoch('2026-12-15 09:30:03')
        ctx = FakeQuotes(host='', port=0)
        ctx.states[0]['market_state'] = 'MORNING'
        ctx.ticks = [tick('2026-12-15 09:29:59', type='AUTO_MATCH'), tick('2026-12-15 09:30:02', type='T')]
        ctx.bars = [bar('2026-12-15 09:30:00'), bar('2026-12-14 09:31:00')]
        data = self.poll_fake(ctx)
        self.assertEqual((data['tradeTime'], data['price'], data['rows']), (None, None, []))

    def test_expiry_exclusions_and_missing_trade(self):
        ctx = FakeQuotes(host='', port=0)
        for ticks in [[], [tick('2026-12-15 22:10:14.999')], [tick('2026-12-14 22:10:30')],
                      [tick(type=k) for k in ('LATE', 'DELAY', 'MARKET_CENTER_OPENING', 'UNKNOWN', 'AVERAGE_PRICE')]]:
            ctx.ticks = ticks
            data = self.poll_fake(ctx)
            self.assertEqual((data['tradeTime'], data['price']), (None, None))
            self.assertEqual(len(data['rows']), 1)
        ctx.ticks = [tick('2026-12-15 22:10:15')]
        self.assertEqual(self.poll_fake(ctx)['tradeTime'], epoch('2026-12-15 22:10:15'))

    def test_full_180_minutes_sorted_and_not_synthesized(self):
        text = '2026-12-16 02:00:30'
        self.clock.return_value = epoch(text)
        ctx = FakeQuotes(host='', port=0)
        ctx.ticks = [tick(text)]
        end = datetime.fromisoformat('2026-12-16 02:01:00')
        ctx.bars = [bar(str(end - timedelta(minutes=i))) for i in range(180)]
        result = self.poll_fake(ctx)
        self.assertEqual([row['start'] for row in result['rows']],
                         [epoch('2026-12-15 23:01:00') + 60_000 * i for i in range(180)])
        self.assertEqual([row['complete'] for row in result['rows']], [True] * 179 + [False])

    def test_subscription_failure_neither_fetches_nor_marks_subscribed(self):
        ctx = FakeQuotes(host='', port=0)
        with patch.object(feed, 'open_quotes', return_value=ctx), patch.object(ctx, 'subscribe',
                side_effect=[(-1, 'PRIVATE'), (0, None)]) as sub:
            bad, good, again = self.run_lines(b'poll\n' * 3)
            self.assert_error(bad)
            self.assertEqual(good, again)
            self.assertTrue(good['ok'])
            self.assertEqual(sub.call_count, 2)
            self.assertEqual([k[0] for k in ctx.calls], ['state', 'state', 'ticker', 'minute', 'state', 'ticker', 'minute'])

    def test_clock_crosses_session_and_monotonic_timeout(self):
        t = epoch('2026-12-16 03:59:59')
        self.clock.side_effect = [t, t, t, t + 1000]
        self.assert_error(self.run_lines()[0])
        self.clock.side_effect = None
        with patch.object(feed.time, 'monotonic_ns', side_effect=[10, 5_000_000_011]):
            self.assert_error(self.run_lines()[0])

    def test_sequence_is_signed_exact_int64_not_a_float(self):
        ctx = FakeQuotes(host='', port=0)
        ctx.ticks = [tick(sequence=2**62 + 1, price=13), tick(sequence=2**62, price=11),
                     tick('2026-12-15 22:10:29', sequence=2**63 - 1, price=12)]
        self.assertEqual(self.poll_fake(ctx)['price'], 13)
        for bad in [2**63, -(2**63)-1, 1.0, True, '1', None]:
            ctx.ticks = [tick(sequence=bad)]
            self.assert_error(self.poll_fake(ctx))

    def test_invalid_state_blocks_all_data_queries(self):
        ctx = FakeQuotes(host='', port=0)
        for states in [[], ctx.states * 2, [dict(code=CODE, market_state='MORNING')],
                       [dict(code=CODE, market_state='CLOSED')], [dict(code='HK.SOXL', market_state='OVERNIGHT')],
                       [dict(code=CODE, market_state='OVERNIGHT', environment='unexpected')]]:
            ctx.states = states
            self.assert_error(self.poll_fake(ctx))
        self.assertFalse(ctx.subscriptions)
        self.assertTrue(all(c[0] == 'state' for c in ctx.calls))

    def test_corrupt_ticks_bars_and_mixed_symbols(self):
        for ticks in [[tick(code='US.SOXS')], [tick(), tick(price=14)], [tick('2026-12-15 22:10:30.001')],
                      [tick('2026-11-01 01:30:00')], [tick('2026-03-08 02:30:00')], [tick('22:10:30')],
                      [tick(price=float('nan'))], [tick(price=True)], [tick(price='12')], [tick(volume=0)], [tick()] * 101]:
            ctx = FakeQuotes(host='', port=0)
            ctx.ticks = ticks
            self.assert_error(self.poll_fake(ctx))
        for bars in [[bar(code='US.SOXS')], [bar(), bar(low=10)], [bar('2026-12-15 22:12:00')],
                     [bar('2026-12-15 22:11:00.000001')], [bar('2026-12-15 22:11:01')], [bar(high=11.5)],
                     [bar(low=0)], [bar(close=float('inf'))], [bar(high=False)], [bar()] * 181]:
            ctx = FakeQuotes(host='', port=0)
            ctx.bars = bars
            self.assert_error(self.poll_fake(ctx))

    def test_timing_at_completion_and_bad_clock(self):
        t = epoch(NIGHT)
        for times in [[t, t, t, t + 5001], [t, t, t, t - 1], [t, t, t - 1, t],
                      [t, t, t, epoch('2026-12-16 04:00:00')]]:
            self.clock.side_effect = times
            self.assert_error(self.run_lines()[0])
        self.clock.side_effect = [t, t, t, t + 1]
        ctx = FakeQuotes(host='', port=0)
        ctx.ticks = [tick('2026-12-15 22:10:15')]
        got = self.poll_fake(ctx)
        self.assertEqual((got['tradeTime'], got['price']), (None, None))

    def test_minute_crossing_during_read_not_promoted_to_closed(self):
        t = epoch('2026-12-15 22:10:59')
        self.clock.side_effect = [t, t, t, t + 1000]
        got = self.run_lines()[0]
        self.assertIs(got['rows'][0]['complete'], False)
        self.assertEqual(got['observedAt'], t)

    def test_errors_do_not_leak_and_no_last_good_snapshot(self):
        ctx = FakeQuotes(host='', port=0)
        with patch.object(feed, 'open_quotes', return_value=ctx), patch.object(ctx, 'get_rt_ticker', side_effect=[
                (0, Frame(ctx.ticks)), (-1, 'PRIVATE'), (False, Frame(ctx.ticks)), RuntimeError('PRIVATE')]):
            valid, *errors = self.run_lines(b'poll\n' * 4)
            self.assertTrue(valid['ok'])
            for e in errors:
                self.assert_error(e)
            self.assertEqual(ctx.closed, 1)

    def test_broken_pipe_releases_context(self):
        out = io.BytesIO()
        with patch.object(out, 'write', side_effect=BrokenPipeError), self.assertRaises(BrokenPipeError):
            feed.serve(['SOXL'], io.BytesIO(b'poll\n'), out)
        self.assertEqual(self.created[0].closed, 1)

    def test_main_silences_sdk_stdout_stderr_and_cleans_log_root(self):
        roots = []
        base = self.sdk.OpenQuoteContext

        class Noisy(base):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                print('PRIVATE', flush=True)
                os.write(sys.stdout.fileno(), b'PRIVATE\n')
                os.write(sys.stderr.fileno(), b'PRIVATE\n')
                root = Path(os.environ['APPDATA' if os.name == 'nt' else 'HOME'])
                if root.parent != SCRIPT.parent or not root.name.startswith('TradingSys-lab-preview10-'):
                    raise AssertionError('unexpected temp location')
                roots.append(root)
                logger = logging.getLogger('FTFileLog')
                logger.addHandler(logging.FileHandler(root / 'fake.log'))
                logger.error('PRIVATE')

            def close(self):
                print('PRIVATE', flush=True)
                super().close()

        self.sdk.OpenQuoteContext = Noisy
        temp = tempfile.TemporaryDirectory
        with contextlib.ExitStack() as stack:
            # Exercise the real descriptor redirection without replacing the test runner's FDs.
            files = [stack.enter_context(tempfile.TemporaryFile(dir=SCRIPT.parent)) for _ in range(2)]
            for stream, file in zip(('stdout', 'stderr'), files):
                target = stack.enter_context(os.fdopen(os.dup(file.fileno()), 'w'))
                stack.enter_context(patch.object(sys, stream, target))
            stack.enter_context(patch.dict(os.environ))
            stack.enter_context(patch.object(tempfile, 'TemporaryDirectory', side_effect=lambda **k: temp(dir=SCRIPT.parent, **k)))
            stack.enter_context(patch.object(sys, 'argv', ['test', 'SOXL']))
            stack.enter_context(patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(b'poll\n'))))
            feed.main()
            for file in files:
                file.seek(0)
            raw = files[0].read().decode('ascii')
            self.assertTrue(json.loads(raw)['ok'])
            self.assertEqual(raw.count('\n'), 1)
            self.assertNotIn('PRIVATE', raw)
            self.assertEqual(files[1].read(), b'')
            self.assertEqual(self.created[0].closed, 1)
            self.assertEqual(len(roots), 1)
            self.assertFalse(roots[0].exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
