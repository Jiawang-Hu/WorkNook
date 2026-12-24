"""Offline integration checks against the exact packaged backend and Mihomo."""
import asyncio
import concurrent.futures
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from unittest.mock import patch

RES = Path(sys.argv.pop())
sys.path.insert(0, str(RES))
import bridge as w
from bridge import b

YAML = """proxies:
  - {name: 中转, type: socks5, server: relay.example, port: '1080', password: 'relay-secret', ip-version: ipv4}
  - {name: 剩余流量, type: http, server: info.example, port: 80}
rules: [MATCH,REJECT]
external-controller: 0.0.0.0:9090
"""
EXIT = {'name': '测试', 'protocol': 'https', 'server': 'exit.example', 'port': 443,
        'username': 'fixture', 'password': 'mock-secret', 'expected': '8.8.8.8'}
ROUTE = {'text': YAML, 'relay': '中转', 'exit': EXIT, 'chinaDirect': True,
         'bypass': 'example.cn\n10.2.3.4/24', 'apps': ['/Applications/Example.app']}


class Integration(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.manager = w.Manager()
        mocked = patch.multiple(b, LIBRARY=self.root, DATA=self.root / 'cache',
                                resources=lambda: RES, CHROME_ROOT=self.root / 'chrome',
                                CHROME_LANGUAGE_BACKUP=self.root / 'chrome-language-backup.json',
                                service_transport=self.fake_service)
        mocked.start()
        self.addCleanup(mocked.stop)
        self.running = False
        self.applied = []

    def fake_service(self, body, timeout):
        if body['op'] in ('start', 'apply'):
            self.running = True
            self.applied.append(body['config'])
        if body['op'] == 'stop':
            self.running = False
        return {'ok': True, 'running': self.running, 'tun': self.running, 'state_known': True}

    def test_existing_yaml_and_verge_selection(self):
        row = w.subscription({'text': YAML, 'filename': '测试.yaml'})
        self.assertEqual(row['name'], '测试')
        self.assertEqual(row['nodes'], [{'name': '中转', 'type': 'socks5'}])
        self.assertEqual(w.nodes(row['text']), w.nodes(YAML))
        self.assertNotIn('external-controller', row['text'])
        self.assertIn('relay-secret', row['text'])
        files = {'profiles.yaml': 'current: a\nitems: [{type: local, uid: a, file: a.yaml, selected: [{now: 备用}]}]',
                 'profiles/a.yaml': YAML.replace('rules:', '  - {name: 备用, type: socks5, server: backup.example, port: 1080}\nrules:'),
                 'clash-verge.yaml': '[broken'}
        data = self.manager.handle({'action': 'importVerge', 'files': files})
        self.assertEqual(data['current'], 'a')
        self.assertEqual(data['subscriptions'][0]['relay'], '备用')
        self.assertNotIn('exit', data)
        with self.assertRaises(ValueError):
            w.migrate({'profiles.yaml': 'items: [{type: local, uid: a, file: ../a.yaml}]'})
        with self.assertRaises(ValueError):
            w.nodes(YAML.replace('ip-version: ipv4', 'plugin: unsafe'))
        self.assertFalse(any(b'relay-secret' in p.read_bytes() for p in self.root.rglob('*') if p.is_file()))

    def test_csv_and_legacy_exit(self):
        text = 'ip:port,username,password,expired,expected\nexit.example:443,guest,"a,b",2035-06-01 01:30,8.8.4.4'
        row, = self.manager.handle({'action': 'csv', 'text': text})
        self.assertEqual((row['expires'], row['expected'], row['password']), ('2035-06-01', '8.8.4.4', 'a,b'))
        self.assertEqual(w.profile({'server': '8.8.8.8', 'port': 1080})['expected'], '8.8.8.8')
        self.assertEqual(w.profile({'server': '8.8.8.8', 'protocol': 'http', 'port': 80})['expected'], '')
        active = json.dumps({'proxies': [{'name': '静态IP出口', 'type': 'http', 'tls': True, 'server': '8.8.8.8',
                                        'port': 443, 'username': 'fixture', 'password': 'mock-secret'}]})
        imported = self.manager.handle({'action': 'importCurrent', 'text': active})
        self.assertEqual((imported['protocol'], imported['expected'], imported['password']),
                         ('https', '8.8.8.8', 'mock-secret'))
        with self.assertRaisesRegex(ValueError, '没有可迁移的订阅'):
            self.manager.handle({'action': 'importVerge', 'files': {'profiles.yaml': 'items: []',
                                                                    'clash-verge.yaml': active}})
        with self.assertRaises(ValueError):
            self.manager.handle({'action': 'csv', 'text': text + '\nbad,guest,x,, '})
        self.assertFalse(list(self.root.iterdir()))

    def test_python_swift_mihomo(self):
        shutil.copytree(RES / 'geodata', self.root / 'geodata')
        for request in [ROUTE, {**ROUTE, 'exit': None}, {'exit': EXIT}, {**ROUTE, 'chinaDirect': False}]:
            config, _ = w.route(request, 'X' * 48)
            b.validate_core(config)
            raw, normalized = self.root / 'raw.json', self.root / 'clean.json'
            b.put_json(raw, config)
            subprocess.run(['.build/exit-policy/check', '--normalize', raw, normalized], check=True)
            safe = b.read_json(normalized, {})
            self.assertEqual(safe['rules'], config['rules'])
            self.assertEqual(safe['tun']['device'], 'utun78')
            self.assertNotIn('external-controller', safe)
            subprocess.run([RES / 'mihomo', '-t', '-d', self.root / 'geodata', '-f', normalized],
                           timeout=15, capture_output=True, check=True)
        config['proxies'][0]['ip-version'] = 'unsafe'
        b.put_json(raw, config)
        self.assertNotEqual(subprocess.run(['.build/exit-policy/check', '--normalize', raw, normalized],
                                           capture_output=True).returncode, 0)

    def test_switch_failure_restores_active_without_plaintext_backup(self):
        good = ('8.8.8.8', {})
        with patch.object(b, 'verify_connection', side_effect=[good, RuntimeError('检测失败'), good]), \
             patch.object(b, 'await_core'), patch.object(self.manager, 'background'):
            info = self.manager.connect(ROUTE)
            self.assertEqual(info['state'], 'connected')
            self.assertTrue(info['dns'])
            with self.assertRaisesRegex(RuntimeError, '恢复'):
                self.manager.connect({**ROUTE, 'exit': None})
            self.assertEqual(self.applied[-1], self.applied[0])
            self.assertEqual(self.manager.status()['ip'], '8.8.8.8')
        for path in self.root.rglob('*'):
            if path.is_file():
                self.assertNotIn(b'secret', path.read_bytes())
        with patch.object(b, 'verify_connection', side_effect=RuntimeError('出口与预期不一致。')):
            with self.assertRaises(RuntimeError):
                self.manager.verify()
        self.assertFalse(self.running)

    def test_latency_isolation_and_cancel(self):
        req = {'action': 'startSelectionLatency', 'text': YAML, 'subscriptionID': 'A'}
        with patch.object(b, 'offline_node_delays', return_value={'results': [
                {'name': '中转', 'status': 'ok', 'delay_ms': 88}]}):
            self.manager.handle(req)
            self.manager.measurement.result.result(timeout=2)
            result = self.manager.handle({'action': 'latencyResult'})
        self.assertEqual(result['rows'][0]['delay'], 88)
        source = w.nodes(YAML)['proxies']
        self.assertEqual(len(w.latency_cache('A', source)), 1)
        self.assertFalse(w.latency_cache('B', source))
        self.assertFalse(w.latency_cache('A', [{**source[0], 'password': 'changed'}]))
        self.manager.handle({'action': 'cancelLatency'})
        with self.assertRaises(RuntimeError):
            self.manager.handle({'action': 'latencyResult'})

    def test_cross_subscription_measurement_and_inflight_cancel(self):
        self.manager.session = {'config': w.route(ROUTE, 'X' * 48)[0]}
        started = threading.Event()
        stopped = threading.Event()

        def offline(nodes, cancel, progress):
            self.assertEqual(nodes[0]['password'], 'other')
            started.set()
            if cancel.wait(2):
                stopped.set()
            return {'results': [{'name': '中转', 'status': 'error'}]}

        with patch.object(b, 'offline_node_delays', side_effect=offline), patch.object(b, 'service') as live:
            self.manager.handle({'action': 'startSelectionLatency', 'subscriptionID': 'B',
                                 'text': YAML.replace('relay-secret', 'other')})
            self.assertTrue(started.wait(1))
            self.manager.handle({'action': 'cancelLatency'})
            self.assertTrue(stopped.wait(1))
            self.assertIsNone(self.manager.measurement)
            live.assert_not_called()
        self.assertFalse((b.DATA / 'node-delays').exists())

    def test_json_preflight_prepares_once_and_still_verifies_each_connection(self):
        stored = w.subscription({'text': YAML})['text']
        expected = w.nodes(YAML)
        operations = []

        def service(body, timeout):
            operations.append(body['op'])
            return {**self.fake_service(body, timeout), 'core_ready': True}

        with patch.object(b.yaml, 'safe_load', side_effect=AssertionError('stored JSON parsed as YAML')), \
             patch.object(b, 'service_transport', side_effect=service), patch.object(self.manager, 'background'), \
             patch.object(b, 'verify_connection', return_value=('8.8.8.8', {})) as verify:
            self.assertEqual(w.nodes(stored), expected)
            for _ in range(2):
                self.manager.handle({**ROUTE, 'text': stored, 'action': 'prewarm'})
            self.manager.prepared[1].result(timeout=3)
            self.assertEqual(operations, ['prepare'])
            self.assertFalse(self.running)
            for _ in range(2):
                self.assertEqual(self.manager.connect({**ROUTE, 'text': stored})['state'], 'connected')
                self.assertEqual(self.manager.disconnect()['state'], 'disconnected')
            self.assertEqual(verify.call_count, 2)
        self.assertEqual(operations, ['prepare'] + ['status', 'start', 'restore_timezone', 'stop'] * 2)

    def test_warming_does_not_hold_status_or_reuse_a_changed_route(self):
        started, release = threading.Event(), threading.Event()

        def validate(config):
            started.set()
            release.wait(2)

        with patch.object(b, 'validate_core', side_effect=validate):
            self.manager.handle({**ROUTE, 'action': 'prewarm'})
            job = self.manager.prepared[1]
            try:
                self.assertTrue(started.wait(1))
                self.assertFalse(job.done())
                self.assertEqual(self.manager.status()['state'], 'disconnected')
                changed = {**ROUTE, 'exit': {**EXIT, 'password': 'replacement'}}
                config, _ = self.manager.take_route(changed)
                self.assertEqual(config['proxies'][-1]['password'], 'replacement')
                self.assertFalse(job.done())
            finally:
                release.set()
                job.result(3)
        self.assertIsNone(self.manager.prepared)
        self.assertFalse(self.running)
        for delta in ({'bypass': 'example.cn'}, {'apps': ['/Applications/Other.app']},
                      {'text': YAML + ' '}, {'relay': 'other'}, {'chinaDirect': False}):
            self.assertNotEqual(w.Manager.route_key(ROUTE), w.Manager.route_key({**ROUTE, **delta}))

    def test_failed_prepare_is_neither_a_failure_nor_a_success_at_connect(self):
        with patch.object(b, 'validate_core', side_effect=[ValueError('预检失败'), None]) as validate, \
             patch.object(b, 'verify_connection', side_effect=RuntimeError('出口不一致')), \
             patch.object(b, 'await_core'):
            self.manager.prepare(ROUTE)
            self.assertIsInstance(self.manager.prepared[1].exception(timeout=2), ValueError)
            with self.assertRaisesRegex(RuntimeError, '出口不一致'):
                self.manager.connect(ROUTE)
            self.assertEqual(validate.call_count, 2)
            self.assertFalse(self.running)

    def test_cold_preparation_overlaps_local_validation_but_cannot_start_a_failed_route(self):
        preparing = threading.Event()
        calls = []

        def service(body, timeout):
            calls.append(body['op'])
            if body['op'] == 'prepare':
                preparing.set()
            return self.fake_service(body, timeout)

        def reject(*args, **kwargs):
            self.assertTrue(preparing.wait(2))
            raise RuntimeError('模拟本地校验失败')

        with patch.object(b, 'service_transport', side_effect=service), patch.object(b, 'run', side_effect=reject):
            with self.assertRaisesRegex(ValueError, '内核配置校验失败'):
                self.manager.connect(ROUTE)
        self.assertEqual(calls, ['prepare'])
        self.assertFalse(self.running)
        self.assertFalse(self.manager.session)

    def test_unsupported_service_hint_still_uses_normal_verified_start(self):
        calls = []

        def service(body, timeout):
            calls.append(body['op'])
            if body['op'] == 'prepare':
                return {'ok': False, 'error': '不支持的操作'}
            return self.fake_service(body, timeout)

        with patch.object(b, 'service_transport', side_effect=service), patch.object(self.manager, 'background'), \
             patch.object(b, 'await_core') as ready, patch.object(b, 'verify_connection', return_value=('8.8.8.8', {})) as verify:
            self.manager.prepare(ROUTE)
            self.manager.prepared[1].result(3)
            self.assertEqual(self.manager.connect(ROUTE)['state'], 'connected')
            ready.assert_called_once()
            verify.assert_called_once_with('8.8.8.8', deferred=True)
            self.manager.disconnect()
        self.assertEqual(calls, ['prepare', 'status', 'start', 'restore_timezone', 'stop'])

    def test_single_choice_on_wire_but_one_validation_for_all_relays(self):
        source = w.nodes(YAML)
        source['proxies'].append({**source['proxies'][0], 'name': '备用'})
        request = {**ROUTE, 'text': json.dumps(source)}
        with patch.object(b, 'run', wraps=b.run) as check, patch.object(self.manager, 'background'), \
             patch.object(b, 'await_core'), patch.object(b, 'verify_connection', return_value=('8.8.8.8', {})) as verify:
            for name in ['中转', '备用', '中转']:
                self.manager.connect({**request, 'relay': name})
                self.assertEqual(self.applied[-1]['proxy-groups'][0]['proxies'], [name])
                self.assertEqual(b.validation_plan(self.applied[-1])['proxy-groups'][0]['proxies'], ['中转', '备用'])
            self.assertEqual(verify.call_count, 3)
            self.assertEqual(check.call_count, 1)
            self.manager.connect({**request, 'exit': {**EXIT, 'password': 'replacement'}})
            self.assertEqual(check.call_count, 2)
            self.manager.connect({**request, 'bypass': 'other.example'})
            self.assertEqual(check.call_count, 3)

    def test_standby_can_be_prepared_again_without_starting_a_session(self):
        with patch.object(b, 'validate_core'), patch.object(b, 'service') as service:
            self.manager.prepare(ROUTE)
            self.manager.prepared[1].result(timeout=2)
            self.manager.prepare(ROUTE)
            self.assertEqual(service.call_count, 1)
            self.manager.prepared_at -= 90
            self.manager.prepare(ROUTE)
            self.manager.prepared[1].result(timeout=2)
            self.assertEqual([c.args[0] for c in service.call_args_list], ['prepare', 'prepare'])
            self.assertFalse(self.manager.session)

    def test_tls_interruption_after_prepare_gets_one_fresh_verified_start(self):
        calls, attempts, names = [], [], []

        def service(body, timeout):
            calls.append(body['op'])
            return {**self.fake_service(body, timeout), 'core_ready': self.running, 'core_standby': True}

        def probe(args, **kwargs):
            attempts.append((len(self.applied), args[-1]))
            if len(self.applied) == 1:
                return subprocess.CompletedProcess(args, 35, '\n000', '')
            return subprocess.CompletedProcess(args, 0, '8.8.8.8\n200', '')

        with patch.object(b, 'service_transport', side_effect=service), patch.object(b, 'run_probe', side_effect=probe), \
             patch.object(b, 'resolve_system_dns', side_effect=lambda name: names.append(name) or {'198.18.0.5'}), \
             patch.object(self.manager, 'background') as background:
            self.manager.prepare(ROUTE)
            self.manager.prepared[1].result(3)
            result = self.manager.connect(ROUTE)
            self.assertEqual((result['state'], result['ip']), ('connected', '8.8.8.8'))
            self.assertEqual(calls, ['prepare', 'status', 'start', 'stop', 'status', 'start', 'restore_timezone'])
            self.assertEqual(len({url for n, url in attempts if n == 1}), 4)
            self.assertEqual(len(set(names)), 2)
            self.assertEqual(self.applied[0], self.applied[1])
            background.assert_called_once()
            self.manager.disconnect()
            self.manager.prepare(ROUTE)
            self.manager.prepared[1].result(3)
            self.assertEqual(calls.count('prepare'), 1)
            # A legacy helper supports standby but never reports what it used.
            raw = (b.DATA / 'diagnostics.jsonl').read_text()
            rows = [json.loads(line) for line in raw.splitlines()]
            self.assertEqual([r['category'] for r in rows if r['phase'] == 'core_start'], ['unknown'] * 2)

    def test_actual_core_start_and_route_scoped_recovery(self):
        source = w.nodes(YAML)
        source['proxies'].append({**source['proxies'][0], 'name': '备用'})
        req = {**ROUTE, 'text': json.dumps(source)}
        other = {**req, 'relay': '备用'}
        starts, preparations = [], []

        def service(body, timeout):
            live = self.fake_service(body, timeout)
            live.update(core_standby=True, core_start_report=True, core_ready=self.running, service_status='enabled')
            if body['op'] == 'prepare':
                preparations.append(body['config']['proxy-groups'][0]['proxies'][0])
            if body['op'] == 'start':
                starts.append(body.get('cold', False))
                live['core_start'] = 'cold' if starts[-1] else 'warm'
            return live

        def verify(*args, **kwargs):
            if len(starts) <= 2:
                raise b.SystemHandshakeFailure('模拟握手中断。')
            return '8.8.8.8', {}

        with patch.object(b, 'service_transport', side_effect=service), patch.object(b, 'validate_core'), \
             patch.object(b, 'verify_connection', side_effect=verify), patch.object(self.manager, 'background'):
            self.assertTrue(self.manager.status()['coreStartReport'])
            # An actual warm start wins over a missing or expired prepare hint.
            with self.assertRaisesRegex(RuntimeError, '常规启动重试.*换一个中转节点'):
                self.manager.connect(req)
            self.assertFalse(self.running)
            self.assertEqual(starts, [False, True])
            for choice in (req, other):
                self.manager.prepare(choice)
                self.manager.prepared[1].result(3)
            # Even with a standby from another route, force a fresh start for this one.
            self.manager.connect({**req, 'action': 'connect'})
            self.manager.disconnect()
            self.manager.prepare(other)
            self.manager.prepared[1].result(3)
            self.manager.connect(other)
            self.manager.disconnect()
        self.assertEqual(preparations, ['备用', '备用'])
        self.assertEqual(starts, [False, True, True, False])
        raw = (b.DATA / 'diagnostics.jsonl').read_text()
        rows = [json.loads(line) for line in raw.splitlines()]
        self.assertEqual([r['category'] for r in rows if r['phase'] == 'core_start'], ['warm', 'cold', 'cold', 'warm'])
        for private in ['relay-secret', 'mock-secret', '备用', '中转', 'example', '8.8.8.8']:
            self.assertNotIn(private, raw)

    def test_actual_cold_start_overrides_recent_preparation(self):
        for mode in ('cold', 'apply', None, 'unexpected-private-value'):
            with self.subTest(mode=mode):
                self.applied = []

                def service(body, timeout):
                    live = self.fake_service(body, timeout)
                    live.update(core_standby=True, core_start_report=True, core_ready=self.running)
                    if mode is not None:
                        live['core_start'] = mode
                    return live

                with patch.object(b, 'service_transport', side_effect=service), patch.object(b, 'validate_core'), \
                     patch.object(b, 'verify_connection', side_effect=b.SystemHandshakeFailure('模拟中断。')):
                    self.manager.prepare(ROUTE)
                    self.manager.prepared[1].result(3)
                    with self.assertRaisesRegex(RuntimeError, '模拟中断'):
                        self.manager.connect(ROUTE)
                self.assertEqual(len(self.applied), 1)
                self.assertFalse(self.running)
                self.assertFalse(self.manager.cold_routes)
                self.assertNotIn('unexpected-private-value', (b.DATA / 'diagnostics.jsonl').read_text())

    def test_cold_retry_limits_and_fail_closed(self):
        for case in ('persistent', 'certificate', 'mismatch', 'mixed', 'dns', 'unknown_stop',
                     'cold', 'expired', 'old_helper', 'switch', 'retry_mismatch'):
            with self.subTest(case=case):
                self.running = False
                self.applied = []
                calls = []
                manager = w.Manager()

                def service(body, timeout):
                    calls.append(body['op'])
                    live = self.fake_service(body, timeout)
                    if case == 'unknown_stop' and body['op'] == 'stop':
                        live['state_known'] = False
                    return {**live, 'core_ready': self.running, 'core_standby': case != 'old_helper'}

                def probe(args, **kwargs):
                    if case == 'switch' and len(self.applied) != 2:
                        return subprocess.CompletedProcess(args, 0, '8.8.8.8\n200', '')
                    if case == 'mismatch' or (case == 'retry_mismatch' and len(self.applied) == 2):
                        return subprocess.CompletedProcess(args, 0, '8.8.4.4\n200', '')
                    code = 60 if case == 'certificate' else 35
                    if case == 'mixed' and '1.1.1.1' in args[-1]:
                        code = 28
                    return subprocess.CompletedProcess(args, code, '\n000', '')

                with patch.object(b, 'service_transport', side_effect=service), patch.object(b, 'validate_core'), \
                     patch.object(b, 'run_probe', side_effect=probe), patch.object(manager, 'background'), \
                     patch.object(b, 'await_core'), patch.object(b, 'resolve_system_dns',
                         return_value={'192.0.2.1' if case == 'dns' else '198.18.0.5'}):
                    if case != 'cold':
                        manager.prepare(ROUTE)
                        manager.prepared[1].result(3)
                    if case == 'expired':
                        manager.standby_until = time.monotonic() - 1
                    if case == 'switch':
                        manager.connect(ROUTE)
                    with self.assertRaises(RuntimeError) as error:
                        manager.connect(ROUTE)
                    if case == 'switch':
                        self.assertEqual(calls.count('apply'), 2)
                        self.assertNotIn('stop', calls)
                        self.assertEqual(manager.status()['state'], 'connected')
                        manager.disconnect()
                    if case in ('persistent', 'retry_mismatch'):
                        self.assertIn('常规启动重试', str(error.exception))
                        self.assertEqual(calls.count('stop'), 2)
                    if case == 'retry_mismatch':
                        self.assertIn('不一致', str(error.exception))
                    self.assertEqual(calls.count('start'), 2 if case in ('persistent', 'retry_mismatch') else 1)
                    self.assertFalse(self.running)
                    self.assertFalse(manager.session)
                manager.preflight.shutdown()

    def test_stuck_first_dns_does_not_block_new_challenge_or_validate_next_connection(self):
        release, finished = threading.Event(), threading.Event()
        names = []

        def resolve(name):
            names.append(name)
            if len(names) == 1:
                release.wait(4)
                finished.set()
            elif len(names) > 2:
                release.set()
                return {'192.0.2.1'}
            return {'198.18.0.5'}

        try:
            with patch.object(b, 'resolve_system_dns', side_effect=resolve):
                started = time.monotonic()
                self.assertEqual(b.verify_system_dns(started + 5), {})
                elapsed = time.monotonic() - started
                self.assertLess(elapsed, 1)
                self.assertEqual(len(names), 2)
                self.assertFalse(finished.is_set())
                with self.assertRaisesRegex(RuntimeError, '未经过本应用的 TUN'):
                    b.verify_system_dns(time.monotonic() + 5)
                self.assertTrue(finished.wait(1))
                self.assertEqual(len(set(names)), 5)
                print(f"One stalled DNS call, second valid in {elapsed * 1000:.1f} ms")
        finally:
            release.set()

    def test_late_dns_reply_cannot_validate_a_different_random_name(self):
        release = threading.Event()
        names = []

        def resolve(name):
            names.append(name)
            if len(names) == 1:
                release.wait(2)
                return {'198.18.0.5'}
            if len(names) == 2:
                release.set()
                time.sleep(0.01)
            raise OSError()

        with patch.object(b, 'SYSTEM_DNS_SECONDS', 0.025), patch.object(b, 'resolve_system_dns', side_effect=resolve):
            with self.assertRaisesRegex(RuntimeError, '系统路径验证失败'):
                b.verify_system_dns(time.monotonic() + 1)
        self.assertEqual(len(set(names)), 3)

    def test_delayed_timezone_never_applies_after_stop_disable_or_switch(self):
        for action in ('stop', 'disable', 'switch', 'finish', 'failed'):
            started, release = threading.Event(), threading.Event()
            calls = []
            def lookup(ip, cancelled):
                started.set()
                release.wait(3)
                if action == 'failed':
                    raise RuntimeError('查询失败')
                return 'Etc/UTC'
            def service(body, timeout):
                calls.append(body['op'])
                return {**self.fake_service(body, timeout), 'core_ready': True}
            manager = w.Manager()
            with patch.object(b, 'service_transport', side_effect=service), \
                 patch.object(b, 'exit_timezone', side_effect=lookup), patch.object(manager, 'background'), \
                 patch.object(b, 'verify_connection', return_value=('8.8.8.8', {})), patch.object(b, 'validate_core'):
                status = manager.connect({**ROUTE, 'followTimezone': True})
                worker = manager.zone_job
                cancelled = manager.zone_cancel
                try:
                    self.assertTrue(started.wait(1))
                    self.assertTrue(status['timezonePending'])
                    self.assertEqual(status['state'], 'connected')
                    if action == 'stop':
                        manager.disconnect()
                    if action == 'disable':
                        manager.timezone(False)
                    if action == 'switch':
                        manager.connect({**ROUTE, 'exit': None})
                finally:
                    release.set()
                    worker.join(3)
                self.assertFalse(worker.is_alive())
                self.assertEqual(cancelled.is_set(), action in ('stop', 'disable', 'switch'))
                self.assertIsNone(manager.zone_job)
                self.assertEqual(calls.count('set_timezone'), int(action == 'finish'))
                if action == 'failed':
                    self.assertIn('查询失败', manager.zone_warning)
                    self.assertIn('restore_timezone', calls)
                manager.disconnect()

    def test_stop_cancels_only_its_own_inflight_timezone_process(self):
        started = threading.Event()
        children = []
        spawn = subprocess.Popen

        def local_child(args, **kwargs):
            self.assertEqual(args[0], '/usr/bin/curl')
            child = spawn(['/bin/sleep', '10'], **kwargs)
            children.append(child)
            started.set()
            return child

        self.manager.session = {'ip': '8.8.8.8'}
        self.running = True
        with patch.object(b.subprocess, 'Popen', side_effect=local_child):
            self.manager.schedule_zone()
            worker = self.manager.zone_job
            self.assertTrue(started.wait(2))
            self.manager.disconnect()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertLess(children[0].returncode, 0)
        self.assertFalse(b.CANCEL_PROBES.is_set())
        self.assertIsNone(self.manager.zone_job)

    def test_completion_signal_is_not_a_result_and_cancelled_jobs_stay_silent(self):
        ready, release = threading.Event(), threading.Event()
        manager = w.Manager(ready.set)
        req = {'action': 'startLatency', 'text': YAML, 'subscriptionID': 'A'}

        def complete(nodes, cancel, progress):
            release.wait(2)
            return {'results': [{'name': '中转', 'status': 'ok', 'delay_ms': 29}]}

        with patch.object(b, 'offline_node_delays', side_effect=complete):
            self.assertTrue(manager.handle(req)['sendsReady'])
            job = manager.measurement
            manager.cancel_latency()
            release.set()
            job.result.result(2)
            self.assertFalse(ready.is_set())
            manager.handle(req)
            self.assertTrue(ready.wait(2))
            self.assertFalse((b.DATA / 'node-delays').exists())
            self.assertEqual(manager.handle({'action': 'latencyResult'})['rows'][0]['delay'], 29)

    def test_preview_does_not_wait_for_slow_nodes_or_replace_complete_results(self):
        source = w.nodes(YAML)['proxies'][0]
        nodes = [{**source, 'name': name} for name in ('慢', '快', '失败')]
        req = {'action': 'startLatency', 'text': json.dumps({'proxies': nodes}), 'subscriptionID': 'A'}
        ready, release = threading.Event(), threading.Event()
        manager = w.Manager(ready.set)
        calls = []

        async def measure(name, path, secret, deadline):
            calls.append(name)
            if name == '慢':
                await asyncio.to_thread(release.wait, 2)
                return {'name': name, 'status': 'timeout'}
            if name == '失败':
                return {'name': name, 'status': 'error'}
            return {'name': name, 'status': 'ok', 'delay_ms': 42}

        def offline(nodes, cancel, progress):
            return asyncio.run(b.offline_probe_batch(nodes, None, None, time.monotonic() + 8, cancel, progress))

        with patch.object(b, 'offline_node_delays', side_effect=offline), \
             patch.object(b, 'offline_probe_node', side_effect=measure):
            for cancel in (True, False):
                ready.clear()
                release.clear()
                calls.clear()
                manager.handle(req)
                job = manager.measurement
                try:
                    self.assertTrue(ready.wait(1))
                    preview = manager.handle({'action': 'latencyResult'})
                    self.assertTrue(preview['pending'])
                    self.assertEqual([(r['name'], r['delay']) for r in preview['preview']], [('快', 42), ('失败', 0)])
                    self.assertFalse((b.DATA / 'node-delays').exists())
                    ready.clear()
                    if cancel:
                        manager.cancel_latency()
                finally:
                    release.set()
                if cancel:
                    try:
                        job.result.result(2)
                    except RuntimeError as error:
                        self.assertIn('已取消', str(error))
                    self.assertFalse(ready.is_set())
                    self.assertFalse((b.DATA / 'node-delays').exists())
                    continue
                self.assertTrue(ready.wait(2))
                final = manager.handle({'action': 'latencyResult'})
                self.assertFalse(final['pending'])
                self.assertEqual([r['name'] for r in final['rows']], ['慢', '快', '失败'])
                self.assertTrue(final['rows'][0]['timeout'])
                self.assertEqual(w.latency_cache('A', nodes), final['rows'])
                self.assertCountEqual(calls, ['慢', '快', '失败'])

    def test_local_controller_both_transports(self):
        # Both implementations see the same 256 out-of-order local replies.
        # No remote probe URL is opened, including on failure or cancellation.
        asyncio.run(self.local_controller())

    async def local_controller(self):
        names = ['../中转 ?#%', 'timeout', 'invalid', 'large'] + [f'node-{i}' for i in range(4, 256)]
        counts, controls, errors = [], [], []
        active = peak = 0
        cancelled = asyncio.Event()

        async def serve(reader, writer):
            nonlocal active, peak
            try:
                raw = await reader.readuntil(b'\r\n\r\n')
                self.assertIn(b'Authorization: Bearer fixture\r\n', raw)
                method, path, _ = raw.split(b'\r\n')[0].decode().split()
                status, response = 200, b'{}'
                if path.startswith('/proxies/'):
                    self.assertEqual(method, 'GET')
                    self.assertTrue(path.endswith('/delay?url=http%3A%2F%2Fcp.cloudflare.com%2Fgenerate_204&timeout=5000'))
                    name = urllib.parse.unquote(path.split('/')[2])
                    if name == 'cancel':
                        await reader.read()
                        cancelled.set()
                        return
                    if name == 'fast':
                        await asyncio.sleep(0.05)
                        writer.write(b'HTTP/1.1 200 Test\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{"delay":41}')
                        await writer.drain()
                        return
                    offset = names.index(name)
                    if offset == 0:
                        self.assertIn('%2E%2E%2F', path)
                    counts.append(name)
                    active += 1
                    peak = max(active, peak)
                    await asyncio.sleep(0.1 if offset % 2 else 0.08)
                    active -= 1
                    response = json.dumps({'delay': offset + 1}).encode()
                    if name == 'timeout':
                        status, response = 504, b'error'
                    elif name == 'invalid':
                        response = b'{"delay":true}'
                    elif name == 'large':
                        response += b' ' * 65536
                else:
                    controls.append((method, path))
                    if method == 'PUT':
                        self.assertEqual(await reader.readexactly(18), b'{"path":"fixture"}')
                writer.write(f'HTTP/1.1 {status} Test\r\nContent-Length: {len(response)}\r\nConnection: close\r\n\r\n'.encode() + response)
                await writer.drain()
            except Exception as error:
                errors.append(error)
            finally:
                writer.close()

        with tempfile.TemporaryDirectory(dir='/tmp') as folder:
            path = Path(folder) / 'fixture.sock'
            async with await asyncio.start_unix_server(serve, path, backlog=512):
                started = time.monotonic()
                offline = await b.offline_probe_batch([{'name': n} for n in names], path, 'fixture', started + 10, threading.Event())
                elapsed = (time.monotonic() - started) * 1000
                self.assertEqual(errors, [])
                self.assertCountEqual(counts, names)
                self.assertTrue(16 < peak <= 128, peak)
                counts.clear()
                peak = 0
                proc = await asyncio.to_thread(subprocess.run, ['.build/exit-policy/controller', path],
                                               input=json.dumps(names).encode(), capture_output=True, timeout=5, check=True)
                live = json.loads(proc.stdout)
                self.assertEqual(errors, [])
                self.assertCountEqual(counts, names)
                self.assertTrue(16 < peak <= 128, peak)
                self.assertEqual(controls, [('GET', '/configs'), ('PUT', '/configs?force=true'), ('DELETE', '/connections')])
                self.assertTrue(cancelled.is_set())
                self.assertEqual(live['rows'], offline['results'])
                self.assertEqual([row['name'] for row in live['rows']], names)
                self.assertEqual([row['status'] for row in live['rows'][:4]], ['ok', 'timeout', 'error', 'error'])
                self.assertEqual([r.get('delay_ms') for r in live['rows'][4:]], list(range(5, 257)))
                print(f"256 local fixtures, 80–100 ms each: offline {elapsed:.0f} ms, live {live['elapsed']:.0f} ms")

    def test_real_offline_core_lifecycle(self):
        # Exercise the actual socket, process and cleanup. Do not contact the remote probe URL.
        roots = []

        async def inspect(name, path, secret, deadline):
            roots.append(path.parent)
            code, status, data = await b.offline_probe_api(path, secret, '/proxies', 2)
            self.assertEqual((code, status), (0, 200))
            self.assertIn(name, data['proxies'])
            return {'name': name, 'status': 'ok', 'delay_ms': 20}

        with patch.object(b, 'physical_default_interface', return_value='en0'), \
             patch.object(b, 'offline_probe_node', side_effect=inspect):
            rows = self.manager.handle({'action': 'latency', 'text': YAML, 'subscriptionID': 'offline'})
        self.assertEqual(rows[0]['delay'], 20)
        self.assertEqual(len(roots), 1)
        self.assertFalse(roots[0].exists())

    def test_live_latency_uses_service_and_validates_response(self):
        self.manager.session = {'config': w.route(ROUTE, 'X' * 48)[0]}
        req = {'action': 'latency', 'text': YAML, 'subscriptionID': 'A'}
        with patch.object(b, 'service', return_value={'results': [{'name': '中转', 'status': 'timeout'}]}) as service:
            self.assertTrue(self.manager.handle(req)[0]['timeout'])
            service.assert_called_once_with('node_delays', names=['中转'])
            service.return_value = {'results': [{'name': 'other', 'status': 'timeout'}]}
            with self.assertRaises(RuntimeError):
                self.manager.handle(req)

    def delay_policy(self, config, request):
        data = json.dumps({'config': config, 'request': request}).encode()
        result = subprocess.run(['.build/exit-policy/controller', '--delay-policy'],
                                input=data, timeout=5, capture_output=True, check=True)
        return json.loads(result.stdout)

    def test_online_batch_uses_supported_operation_and_real_swift_policy(self):
        relay = w.nodes(YAML)['proxies'][0]
        names = [relay['name']] + [f'节点 {i}' for i in range(1, 16)]
        nodes = [{**relay, 'name': name} for name in names]
        text = json.dumps({'proxies': nodes})
        config = w.route({**ROUTE, 'text': text}, 'X' * 48)[0]
        results = [{'name': name, 'status': 'ok', 'delay_ms': 41} for name in names]
        for capability, operation in [({}, 'node_delays'), ({'node_delay_progress': True}, 'start_node_delays')]:
            with self.subTest(operation=operation):
                calls = []
                ready = threading.Event()
                manager = w.Manager(ready.set)
                manager.session = dict(config=config, ip=EXIT['expected'], relay=names[0], verified_at=b.now())
                manager.status(dict(running=True, tun=True, **capability))

                def transport(body, timeout):
                    calls.append(body['op'])
                    if body['op'] == 'node_delays_result':
                        self.assertEqual(body['batch'], 'test-batch')
                        return dict(ok=True, pending=False, results=results)
                    self.assertEqual(body['op'], operation)
                    checked = self.delay_policy(config, body)
                    self.assertEqual(checked, {'ok': True, 'names': names})
                    if operation == 'start_node_delays':
                        return dict(ok=True, batch='test-batch')
                    return dict(ok=True, results=results)

                with patch.object(b, 'service_transport', side_effect=transport), patch.object(b, 'offline_node_delays') as offline:
                    manager.handle({'action': 'startLatency', 'subscriptionID': operation, 'text': text})
                    self.assertTrue(ready.wait(5))
                    final = manager.handle({'action': 'latencyResult'})
                    self.assertEqual([r['name'] for r in final['rows']], names)
                    self.assertTrue(all(r['ok'] for r in final['rows']))
                    self.assertEqual(calls, [operation] + (['node_delays_result'] if capability else []))
                    offline.assert_not_called()

    def test_progressive_delay_policy_limits_and_scope(self):
        relay = w.nodes(YAML)['proxies'][0]
        names = [relay['name']] + [f'节点 {i}' for i in range(1, 257)]
        text = json.dumps({'proxies': [{**relay, 'name': n} for n in names]})
        config = w.route({**ROUTE, 'text': text}, 'X' * 48)[0]
        valid = {'op': 'start_node_delays', 'names': names[:256]}
        self.assertEqual(self.delay_policy(config, valid), {'ok': True, 'names': names[:256]})
        for change in ({'names': []}, {'names': names}, {'names': [names[0]] * 2}, {'names': [b.EXIT_NAME]},
                       {'names': ['其他订阅']}, {'names': [b.RELAY_NAME]}, {'url': 'https://example.test'},
                       {'op': 'node_delays_result'}, {'op': 'unknown'}):
            self.assertFalse(self.delay_policy(config, {**valid, **change})['ok'])

    def test_live_latency_publishes_preview_before_slow_node(self):
        relay = w.nodes(YAML)['proxies'][0]
        nodes = [relay, {**relay, 'name': '慢'}]
        text = json.dumps({'proxies': nodes})
        ready, release = threading.Event(), threading.Event()
        manager = w.Manager(ready.set)
        manager.session = {'config': w.route({**ROUTE, 'text': text}, 'X' * 48)[0], 'node_delay_progress': True}
        fast = {'name': relay['name'], 'status': 'ok', 'delay_ms': 41}
        slow = {'name': '慢', 'status': 'timeout'}

        def service(op, **body):
            if op == 'start_node_delays':
                self.assertEqual(body['names'], [relay['name'], '慢'])
                return {'batch': 'online-fixture'}
            self.assertEqual((op, body['batch']), ('node_delays_result', 'online-fixture'))
            if release.is_set():
                return {'pending': False, 'results': [fast, slow]}
            return {'pending': True, 'results': [fast]}

        with patch.object(b, 'service', side_effect=service), patch.object(b, 'offline_node_delays') as offline:
            manager.handle({'action': 'startLatency', 'subscriptionID': 'live', 'text': text})
            try:
                self.assertTrue(ready.wait(2))
                preview = manager.handle({'action': 'latencyResult'})
                self.assertTrue(preview['pending'])
                self.assertEqual([(row['name'], row['delay']) for row in preview['preview']], [(relay['name'], 41)])
                self.assertFalse(w.latency_cache('live', nodes))
            finally:
                ready.clear()
                release.set()
            self.assertTrue(ready.wait(2))
            final = manager.handle({'action': 'latencyResult'})
            self.assertFalse(final['pending'])
            self.assertTrue(final['rows'][-1]['timeout'])
            self.assertEqual(w.latency_cache('live', nodes), final['rows'])
            offline.assert_not_called()

    def test_subscription_quota_and_input_boundaries(self):
        def fetch(url, usage, headers_only, metadata_out):
            self.assertTrue(headers_only)
            usage.update(b.parse_subscription_userinfo('upload=2; download=3; total=100; expire=2000000000'))
        with patch.object(b, 'fetch_subscription', side_effect=fetch) as remote:
            result = self.manager.handle({'action': 'subscriptionUsage', 'url': 'https://example.com/token'})
            self.assertEqual(result['usage'], {'used': 5, 'total': 100, 'until': 2000000000})
            for url in ('file:///private/example', 'https://u:p@example.com/'):
                with self.assertRaises(ValueError):
                    self.manager.handle({'action': 'subscription', 'url': url})
            remote.assert_called_once()
        with self.assertRaises(ValueError):
            self.manager.handle({'action': 'normalizeBypass', 'bypass': '*.com'})

    def test_legacy_chrome_and_timezone(self):
        path = b.CHROME_ROOT / 'Default' / 'Preferences'
        b.put_json(path, {'intl': {'selected_languages': 'en-US,en', 'accept_languages': 'en-US,en'}})
        b.put_json(self.root / 'chrome-language.json', {'enabled': True, 'locale': ['zh-CN'],
                   'files': [{'folder': 'Default', 'original': {'intl.selected_languages': 'zh-CN',
                                                               'intl.accept_languages': None}}]})
        with patch.object(b, 'chrome_pids', return_value=[]), patch.object(w.settings, 'original_locale', return_value=['en-US']), \
             patch.object(subprocess, 'run') as run:
            w.settings.chrome_language(False)
            self.assertEqual(run.call_args.args[0][-1], 'zh-CN')
        self.assertEqual(b.read_json(path, {})['intl'], {'selected_languages': 'zh-CN'})
        self.assertEqual(w.settings.chrome_state(), 'off')
        journal = self.root / 'timezone.json'
        b.put_json(journal, {'original': 'Asia/Shanghai', 'applied': 'America/New_York'})
        with patch.object(w.settings.os, 'readlink', side_effect=['/zoneinfo/America/New_York', '/zoneinfo/Asia/Shanghai']), \
             patch.object(b, 'service') as service:
            self.assertFalse(w.settings.restore_legacy_timezone())
            service.assert_called_once_with('restore_legacy_timezone', timezone='Asia/Shanghai')
        self.assertFalse(journal.exists())

    def test_chrome_language_relaunch_prepares_session_restore(self):
        path = b.CHROME_ROOT / 'Local State'
        profile = {'show_picker_on_startup': True, 'last_active_profiles': ['Default', 'Profile 1']}
        original = {'profile': profile, 'was': {'restarted': False, 'other': 1}}
        expected = {'profile': profile, 'was': {'restarted': True, 'other': 1}}
        request = {'action': 'chromeLanguage', 'enabled': True}
        b.put_json(path, original)
        with patch.object(b, 'chrome_pids', return_value=[]), patch.object(w.settings, 'chrome_language') as change:
            self.manager.handle(request)
            self.assertEqual(b.read_json(path, {}), original)
            self.manager.handle({**request, 'restoreChromeSession': True})
            self.assertEqual(b.read_json(path, {}), expected)
            b.put_json(path, original)
            change.side_effect = RuntimeError('语言设置失败')
            with self.assertRaisesRegex(RuntimeError, '语言设置失败'):
                self.manager.handle({**request, 'enabled': False, 'restoreChromeSession': True})
            self.assertEqual(b.read_json(path, {}), expected)

    def test_chrome_session_restore_leaves_unavailable_state_alone(self):
        path = b.CHROME_ROOT / 'Local State'
        with patch.object(b, 'chrome_pids', return_value=[]):
            w.settings.prepare_chrome_session_restore()
            self.assertFalse(path.exists())
            b.write(path, '{broken')
            w.settings.prepare_chrome_session_restore()
            self.assertEqual(path.read_text(), '{broken')
            path.unlink()
            target = self.root / 'external.json'
            b.put_json(target, {'was': {'restarted': False}})
            path.symlink_to(target)
            w.settings.prepare_chrome_session_restore()
            self.assertTrue(path.is_symlink())
            self.assertEqual(b.read_json(target, {}), {'was': {'restarted': False}})
        path.unlink()
        b.put_json(path, {'was': {'restarted': False}})
        with patch.object(b, 'chrome_pids', return_value=[1]):
            w.settings.prepare_chrome_session_restore()
        self.assertEqual(b.read_json(path, {}), {'was': {'restarted': False}})

    def test_concurrent_channel_reorders_responses(self):
        parent, child = socket.socketpair()
        channel = w.NetworkChannel(child)
        with parent, parent.makefile('rb') as reader, concurrent.futures.ThreadPoolExecutor(2) as pool:
            jobs = [pool.submit(channel.request, {'op': op}, 2) for op in ('node_delays', 'status')]
            requests = [json.loads(reader.readline()) for _ in jobs]
            parent.sendall(b''.join(json.dumps(req).encode() + b'\n' for req in reversed(requests)))
            self.assertEqual([f.result()['op'] for f in jobs], ['node_delays', 'status'])

    def test_real_worker_pipe(self):
        parent, child = socket.socketpair()
        with parent, child, subprocess.Popen(
                [sys.executable, '-I', '-B', '-u', RES / 'bridge.py', b.DATA, self.root],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=child) as worker:
            child.close()
            with parent.makefile('rb') as reader:
                worker.stdin.write(b'{"action":"status"}\n')
                worker.stdin.flush()
                req = json.loads(reader.readline())
                self.assertEqual(req['body']['op'], 'status')
                parent.sendall(json.dumps({'id': req['id'], 'body': self.fake_service(req['body'], 5)}).encode() + b'\n')
                self.assertEqual(json.loads(worker.stdout.readline())['result']['state'], 'disconnected')
                worker.stdin.write(json.dumps({'action': 'subscription', 'text': YAML}).encode() + b'\n')
                worker.stdin.close()
                self.assertEqual(json.loads(worker.stdout.readline())['result']['nodes'][0]['name'], '中转')
                self.assertEqual(worker.wait(timeout=5), 0)


if __name__ == '__main__':
    unittest.main()
