"""WorkNook JSON pipe for the pinned Static Exit Manager backend (macOS)."""
import concurrent.futures
import datetime
import hashlib
import ipaddress
import itertools
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sys
import threading
import time
import urllib.parse

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import backend as b
import settings

MAX_MESSAGE = 64 << 20


class NetworkChannel:
    """Frame concurrent XPC responses independently of the WebKit request pipe."""
    def __init__(self, channel):
        self.channel = channel
        self.pending = {}
        self.lock = threading.Lock()
        self.ids = itertools.count(1)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        try:
            with self.channel.makefile('rb') as stream:
                for line in stream:
                    reply = json.loads(line)
                    with self.lock:
                        future = self.pending.pop(reply['id'], None)
                    if future:
                        future.set_result(reply['body'])
        finally:
            with self.lock:
                self.channel.close()
                for future in self.pending.values():
                    future.set_exception(RuntimeError('网络服务连接已中断。'))
                self.pending.clear()

    def request(self, body, timeout):
        key = next(self.ids)
        encoded = json.dumps({'id': key, 'body': body}, ensure_ascii=False, separators=(',', ':')).encode()
        if len(encoded) >= 4_000_000:
            raise ValueError('网络服务配置过大，请减少订阅节点。')
        future = concurrent.futures.Future()
        try:
            with self.lock:
                self.pending[key] = future
                self.channel.sendall(encoded + b'\n')
            return future.result(timeout=timeout)
        except (TimeoutError, OSError):
            raise RuntimeError('网络服务响应超时或已断开，请检查连接状态。') from None
        finally:
            with self.lock:
                self.pending.pop(key, None)

    def latency_ready(self):
        # Only a wake-up. The ordinary request pipe still owns the batch,
        # including cancellation, validation, cache writes and error handling.
        with self.lock:
            try:
                self.channel.sendall(b'{"event":"latencyReady"}\n')
            except OSError:
                pass


def document(text):
    if not isinstance(text, str) or len(text.encode()) > b.MAX_SUBSCRIPTION_BYTES:
        raise ValueError('文件格式无效或超过 16 MB。')
    return text.lstrip('\ufeff')


def mapping(text):
    # Parse user-selected contents only. A Verge filename never becomes a local path.
    text = document(text)
    # Stored subscriptions are compact JSON. Avoid scanning every node again
    # with the pure Python YAML parser on each connect, preflight and test.
    if text.lstrip().startswith('{'):
        try:
            value = json.loads(text)
            if isinstance(value, dict):
                return value
        except (ValueError, RecursionError):
            pass
    try:
        value = b.yaml.safe_load(text)
        if isinstance(value, dict):
            return value
    except (b.yaml.YAMLError, RecursionError):
        pass
    raise ValueError('无法读取配置，请检查 YAML 或 JSON 格式。')


def nodes(text):
    config = b.normalize_subscription(mapping(text))
    names = set(b.available_nodes(config))
    config['proxies'] = [node for node in config['proxies'] if node['name'] in names]
    reserved = {'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'}
    if (not names or len(names) > 2999 or names & reserved
            or any(not name.strip() or len(name.encode()) > 512 for name in names)):
        raise ValueError('请检查订阅的节点名称及数量。')
    return config


def quota(raw):
    usage = b.public_subscription_usage(raw)
    if usage['status'] == 'unknown':
        return None
    return {'used': usage['used_bytes'] if usage['used_bytes'] is not None else -1,
            'total': usage['total_bytes'] or 0, 'until': usage['expires_at'] or 0}


def subscription_url(url):
    value = urllib.parse.urlsplit(url)
    if (value.scheme not in ('http', 'https') or not value.hostname or value.username is not None
            or value.fragment or value.port == 0):
        raise ValueError('请填写有效的 HTTP 或 HTTPS 订阅链接。')
    return url


def subscription(req, usage_only=False):
    usage, metadata = {}, {}
    text = req.get('text', '')
    if req.get('url') or usage_only:
        text = b.fetch_subscription(subscription_url(req.get('url', '')), usage,
                                    headers_only=usage_only, metadata_out=metadata)
    if usage_only:
        return {'usage': quota(usage)}
    config = nodes(text)
    # JSON is a YAML subset and preserves string-valued passwords on subsequent reads.
    encoded = document(json.dumps(config, ensure_ascii=False, allow_nan=False, separators=(',', ':')))
    b.validate_subscription(config)
    return {'name': metadata.get('name') or b.clean_subscription_name(req.get('filename', '')),
            'text': encoded, 'usage': quota(usage),
            'nodes': [{'name': p['name'], 'type': p['type']} for p in config['proxies']]}


def profile(raw, imported=False):
    raw = dict(raw)
    raw['server'] = raw.get('server', '').strip().strip('[]')
    raw['name'] = raw.get('name', '').strip()
    raw['expected'] = raw.get('expected', '').strip()
    if not raw.get('protocol'):
        raw['protocol'] = 'socks5'
        imported = True
    row = b.validated(raw)
    row.pop('id')
    row.pop('expired')
    row['password'] = raw.get('password', '')
    if (any(len(row[key].encode()) > limit for key, limit in
            [('name', 512), ('server', 253), ('username', 255), ('password', 255)])
            or any(ord(ch) < 32 for key in ('server', 'username', 'password') for ch in row[key])):
        raise ValueError('请检查代理名称、地址、账号或密码。')
    try:
        host = ipaddress.ip_address(row['server'])
    except ValueError:
        host = None
        if not re.fullmatch(r'(?i)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?', row['server']):
            raise ValueError('代理地址无效。') from None
    if row['expected']:
        row['expected'] = b.public_location_ip(row['expected'])
    elif imported and host and host.is_global and not host.is_multicast and not host.is_reserved:
        row['expected'] = str(host)
    date = (raw.get('expires') or raw.get('expired') or '').strip()
    if imported:
        date = date[:10]
    try:
        row['expires'] = datetime.date.fromisoformat(date).isoformat() if date else ''
    except ValueError:
        if not imported:
            raise ValueError('到期日应采用 YYYY-MM-DD 格式。') from None
        row['expires'] = ''
    return row


def migrate(files):
    manifest = mapping(files.get('profiles.yaml', ''))
    subscriptions = []
    seen = set()
    for item in manifest.get('items', []):
        if item.get('type') not in ('local', 'remote'):
            continue
        uid, name = item.get('uid'), item.get('file', '')
        if (not uid or uid in seen or len(seen) >= 1000 or not name or '/' in name or '\\' in name
                or name in ('.', '..') or 'profiles/' + name not in files):
            raise ValueError('Clash Verge 订阅文件缺失或标识无效。')
        seen.add(uid)
        row = subscription({'text': files['profiles/' + name]})
        usage = b.clash_subscription_usage(item)
        candidates = [entry.get('now') for entry in item.get('selected') or []]
        names = [node['name'] for node in row['nodes']]
        url = item.get('url') if item['type'] == 'remote' else ''
        try:
            url = subscription_url(url) if url else ''
        except ValueError:
            url = ''
        row.update(vergeID=uid, name=b.clean_subscription_name(item.get('name')) or '导入订阅',
                   url=url, usage=quota(usage), updated=usage.get('fetched_at') or b.now(),
                   relay=next((name for name in candidates if name in names), names[0]))
        subscriptions.append(row)
    if not subscriptions:
        raise ValueError('目录里没有可迁移的订阅。')
    return {'subscriptions': subscriptions, 'current': manifest.get('current')}


def import_current(text):
    active = mapping(text)
    summary = b.summary_proxy(active)
    if summary and summary['protocol'] in ('socks5', 'http', 'https'):
        proxy = next(p for p in active['proxies'] if p.get('name') == b.EXIT_NAME)
        return profile({**summary, 'username': proxy.get('username', ''),
                        'password': proxy.get('password', '')}, imported=True)
    raise ValueError('所选 active.json 中没有可导入的静态 IP。')


def whitelist(req):
    return b.normalize_whitelist(req.get('bypass', '').splitlines() + req.get('apps', []))


def route(req, token):
    source = nodes(req['text']) if req.get('text') else {'proxies': []}
    relay = req.get('relay', '')
    selected = profile(req['exit']) if req.get('exit') else None
    prefs = {'controller_secret': token, 'global_static': not req.get('chinaDirect', True),
             'direct_whitelist': whitelist(req)}
    config = b.generate_config(source, selected, relay, prefs)
    return config, (selected or {}).get('expected', '')


def latency_cache(uid, source, rows=None):
    if not uid:
        return []
    path = b.DATA / 'node-delays' / (hashlib.sha256(uid.encode()).hexdigest() + '.json')
    try:
        records = b.read_json(path, {})
        measured = {row['name']: row for row in rows or []}
        saved, results = {}, []
        for node in source:
            name = node['name']
            key = b.node_digest(node)
            entry = measured.get(name) or records.get(key)
            if not entry:
                continue
            saved[key] = {k: entry[k] for k in ('testedAt', 'delay', 'ok', 'timeout')}
            results.append({'name': name, **saved[key]})
        if rows is not None:
            b.put_json(path, saved)
        return results
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        return []


class Measurement:
    def __init__(self, req, session, notify=None):
        self.uid = req.get('subscriptionID', '')
        self.source = nodes(req['text'])['proxies']
        self.selected = [p for p in self.source if not req.get('relay') or p['name'] == req['relay']]
        if not 1 <= len(self.selected) <= b.NODE_DELAY_MAX_NAMES:
            raise ValueError('延迟检测需要 1–256 个不同的节点。')
        live = session.get('config')
        self.online = live is not None and self.source == [p for p in live['proxies'] if p['name'] != b.EXIT_NAME]
        wants_progress = req['action'] == 'startLatency' and len(self.selected) > 1
        self.notify = notify if wants_progress else None
        self.preview = []
        self.cancel = threading.Event()
        self.result = concurrent.futures.Future()
        self.batch = None
        # Early v5 services reject start_node_delays during policy validation.
        # Keep using their live core via node_delays without retrying real errors.
        if self.online and wants_progress and session.get('node_delay_progress'):
            # Register the batch before the caller can cancel or replace it.
            self.batch = b.service('start_node_delays', names=[p['name'] for p in self.selected])['batch']
        threading.Thread(target=self.run, daemon=True).start()

    @staticmethod
    def rows(results):
        stamp = int(time.time() * 1000)
        return [{'name': row['name'], 'ok': row['status'] == 'ok',
                 'timeout': row['status'] == 'timeout', 'delay': row.get('delay_ms', 0),
                 'testedAt': stamp} for row in results]

    def report(self, completed):
        if not self.cancel.is_set():
            # Publish an immutable snapshot. Only finish() commits a validated batch.
            self.preview = self.rows(completed)
            if self.notify:
                self.notify()

    @staticmethod
    def checked_results(response, names, partial=False):
        results = response.get('results', [])
        if any(not b.valid_node_delay(row) or not isinstance(row.get('name'), str) for row in results):
            raise RuntimeError('节点延迟结果格式不正确。')
        reported = {row['name'] for row in results}
        if len(reported) != len(results) or not reported <= names or (not partial and reported != names):
            raise RuntimeError('节点延迟结果格式不正确。')
        return results

    def live_delays(self, names):
        if self.cancel.is_set():
            raise RuntimeError('已取消测速。')
        if not self.batch:
            return b.service('node_delays', names=names)
        expected = set(names)
        deadline = time.monotonic() + b.node_delay_service_timeout(names)
        while not self.cancel.is_set() and time.monotonic() < deadline:
            response = b.service('node_delays_result', batch=self.batch)
            if not response.get('pending'):
                return response
            results = self.checked_results(response, expected, partial=True)
            if len(self.preview) < len(results) < len(names):
                self.report(results)
            self.cancel.wait(0.12)
        if self.cancel.is_set():
            raise RuntimeError('已取消测速。')
        raise RuntimeError('网络服务测速超时。')

    def run(self):
        try:
            names = [node['name'] for node in self.selected]
            response = (self.live_delays(names) if self.online
                        else b.offline_node_delays(self.selected, cancel=self.cancel,
                                                   progress=self.report if self.notify else None))
            results = self.checked_results(response, set(names))
            self.result.set_result(self.rows(results))
        except Exception as error:
            self.result.set_exception(error)

    def finish(self):
        rows = self.result.result()
        latency_cache(self.uid, self.source, rows)
        return rows


class Manager:
    def __init__(self, latency_ready=None):
        self.latency_ready = latency_ready
        self.token = secrets.token_urlsafe(36)
        self.session = {}
        self.measurement = None
        self.checks = None
        self.zone_warning = ''
        self.zone_lock = threading.Lock()
        self.zone_job = None
        self.zone_cancel = None
        self.preflight = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='exit-prepare')
        self.prepared = None
        self.prepared_at = 0
        self.standby_until = 0
        # Only in-memory digests. A stalled proxy must not slow unrelated routes.
        self.cold_routes = set()

    @staticmethod
    def route_key(req):
        # Include the exact subscription, credentials, routing and whitelist.
        # The transport action and the UI's follow-timezone switch are not routes.
        params = {k: v for k, v in req.items() if k not in ('action', 'followTimezone')}
        return hashlib.sha256(json.dumps(params, sort_keys=True, ensure_ascii=False,
                                         allow_nan=False, separators=(',', ':')).encode()).digest()

    def prepare_service(self, config):
        try:
            started = time.monotonic()
            b.service('prepare', config)
            self.standby_until = started + 90
        except (ValueError, RuntimeError):
            # Optional. A normal start always enforces the service policy.
            pass

    def prepare_cold(self, config):
        self.preflight.submit(self.prepare_service, config)

    def prepare(self, req):
        if self.session:
            return
        key = self.route_key(req)
        if self.prepared:
            if self.prepared[0] == key and (not self.prepared[1].done() or time.monotonic() - self.prepared_at < 60):
                return
            self.prepared[2].set()
            self.prepared[1].cancel()

        obsolete = threading.Event()

        def run():
            config, expected = route(req, self.token)
            b.validate_core(config)
            if not obsolete.is_set() and key not in self.cold_routes:
                self.prepare_service(config)
            return config, expected

        self.prepared_at = time.monotonic()
        self.prepared = (key, self.preflight.submit(run), obsolete)

    def take_route(self, req, key=None):
        ready, self.prepared = self.prepared, None
        if ready:
            prepared_key, job, obsolete = ready
            # A hint must never make the click wait for an optional service call.
            obsolete.set()
            if job.done() and prepared_key == (key or self.route_key(req)):
                try:
                    return job.result()
                except Exception:
                    # A speculative failure is not a connection verdict.
                    pass
            else:
                job.cancel()
        return route(req, self.token)

    def cancel_latency(self):
        job, self.measurement = self.measurement, None
        if job:
            job.cancel.set()
            if job.online and not job.result.done():
                try:
                    b.service('cancel_node_delays')
                except RuntimeError:
                    pass
        return True

    def cancel_checks(self):
        if self.checks and self.checks.is_alive():
            b.CANCEL_PROBES.set()
            self.checks.join()
            b.CANCEL_PROBES.clear()
        self.checks = None

    @staticmethod
    def locate(session):
        try:
            place = b.exit_location(session['ip'])['location']
            session['place'] = {'country': place.get('country_code') or place.get('country'),
                                'region': place.get('region'), 'city': place.get('city'),
                                'stale': place.get('status') == 'stale'}
        except (ValueError, RuntimeError, OSError):
            pass

    def background(self, session):
        address = session['ip']

        def verify():
            try:
                session['warning'] = b.deferred_checks(address)['deferred_checks']['message']
            except (RuntimeError, OSError, ValueError):
                session['warning'] = '连接后的补充检测未完成，请重新检测。'

        threading.Thread(target=self.locate, args=(session,), daemon=True).start()
        self.checks = threading.Thread(target=verify, daemon=True)
        self.checks.start()

    def timezone(self, enabled):
        self.cancel_zone()
        self.zone_warning = ''
        if not self.session:
            return
        self.session['follow'] = enabled
        if enabled:
            _, self.zone_warning = b.follow_exit_timezone(self.session['ip'])
        if not enabled or self.zone_warning:
            try:
                return b.service('restore_timezone')
            except RuntimeError:
                self.zone_warning = '原系统时区尚未恢复，请检查网络服务。'

    def cancel_zone(self):
        # Never join an outstanding location lookup. Serialize only the actual
        # system write, so an old result cannot apply after a switch or stop.
        with self.zone_lock:
            if self.zone_cancel:
                self.zone_cancel.set()
                self.zone_cancel = None
            self.zone_job = None

    def schedule_zone(self):
        session = self.session
        session['follow'] = True
        self.zone_warning = ''
        self.zone_cancel = cancelled = b.ProbeGroup()

        def update():
            try:
                zone = b.exit_timezone(session['ip'], cancelled=cancelled)
                warning = ''
            except b.ProbeCancelled:
                return
            except (RuntimeError, ValueError, OSError, TypeError) as error:
                warning = '时区未能跟随出口：' + str(error)
            with self.zone_lock:
                if self.zone_job is not job or self.session is not session:
                    return
                if not warning:
                    try:
                        b.service('set_timezone', timezone=zone)
                    except RuntimeError as error:
                        warning = '时区未能跟随出口：' + str(error)
                if warning:
                    try:
                        b.service('restore_timezone')
                    except RuntimeError:
                        warning = '原系统时区尚未恢复，请检查网络服务。'
                self.zone_warning = warning
                self.zone_job = None
                self.zone_cancel = None

        self.zone_job = job = threading.Thread(target=update, name='exit-timezone', daemon=True)
        job.start()

    def status(self, live=None):
        live = b.service_status() if live is None else live
        result = {'state': 'disconnected', 'chromeLanguage': settings.chrome_state(),
                  'timezoneWarning': self.zone_warning, 'networkWarning': live.get('service_error', '')}
        if live.get('service_status') == 'enabled' and live.get('state_known', True):
            result['coreStandbySupported'] = live.get('core_standby') is True
            result['coreStartReport'] = live.get('core_start_report') is True
        if not live.get('state_known', True):
            result['state'] = 'failed'
        elif not live.get('running'):
            if self.zone_job:
                self.cancel_zone()
            self.session = {}
        elif not live.get('tun') or not self.session:
            result.update(state='unverified', system=True, dns=False)
        else:
            info = self.session
            info['node_delay_progress'] = live.get('node_delay_progress') is True
            result.update(state='connected', system=True, dns=True, ip=info['ip'], timezonePending=self.zone_job is not None,
                          verifiedAt=info['verified_at'], relay=info['relay'],
                          location={**info.get('place', {}), 'timezone': live.get('timezone', '')},
                          networkWarning=info.get('warning', '') or result['networkWarning'])
        return result

    def disconnect(self):
        self.cancel_zone()
        self.cancel_latency()
        self.cancel_checks()
        # An owned session can be stopped directly. The service checks ownership
        # and returns the post-stop state after process and timezone cleanup.
        live = None if self.session else b.service_status()
        if live is None or live.get('running') or not live.get('state_known'):
            live = b.service('stop')
            if live.get('running') is not False or not live.get('state_known', True):
                raise RuntimeError('网络服务仍在运行，请重试断开连接。')
        self.session = {}
        self.zone_warning = ''
        return self.status(live)

    def start_verified(self, config, expected, candidate, key):
        started = time.monotonic()
        prepare = None if key in self.cold_routes else self.prepare_cold
        try:
            return b.transaction(config, {}, expected, session=candidate, prepare=prepare)
        except b.SystemHandshakeFailure as error:
            # Only older helpers need the recent-prepare heuristic. They
            # cannot confirm whether the actual start consumed a standby.
            if candidate or not prepare or (error.reused is not True and self.standby_until <= started):
                raise RuntimeError(str(error)) from None
            # Suppress repeated double waits for just this route, even when
            # the cold attempt also fails. Neither outcome proves causality.
            self.cold_routes.add(key)
            try:
                return b.transaction(config, {}, expected, session=candidate)
            except RuntimeError as retry_error:
                raise RuntimeError('常规启动重试仍未通过。' + str(retry_error)) from None
        finally:
            self.standby_until = 0

    def connect(self, req):
        key = self.route_key(req)
        config, expected = self.take_route(req, key)
        self.cancel_latency()
        self.cancel_checks()
        resume_zone = self.zone_job is not None
        self.cancel_zone()
        candidate = self.session.copy()
        try:
            verified = self.start_verified(config, expected, candidate, key)
        except Exception:
            # A failed rollback must never leave an unverified route marked connected.
            if self.session and not candidate:
                self.session = {}
                b.service('stop')
            elif self.session and b.service_status().get('running'):
                try:
                    b.await_core(self.session['config'], timeout=3)
                    b.verify_connection(self.session['expected'], deferred=True)
                    if resume_zone:
                        self.schedule_zone()
                except Exception:
                    self.session = {}
                    b.service('stop')
            raise
        self.session = {'config': candidate['config'], 'expected': expected, 'ip': verified['ip'],
                        'relay': req.get('relay', ''), 'verified_at': verified['verified_at']}
        self.background(self.session)
        if req.get('followTimezone'):
            self.schedule_zone()
            return self.status()
        live = self.timezone(False)
        return self.status(live)

    def verify(self):
        if not self.session or not b.known_service_status().get('tun'):
            raise RuntimeError('系统连接尚未就绪，请先重新连接。')
        self.cancel_checks()
        try:
            ip, _ = b.verify_connection(self.session['expected'])
        except RuntimeError as error:
            if '不一致' in str(error):
                self.disconnect()
            raise
        self.cancel_zone()
        self.session = {**self.session, 'ip': ip, 'verified_at': b.now(), 'place': {}, 'warning': ''}
        threading.Thread(target=self.locate, args=(self.session,), daemon=True).start()
        if self.session['follow']:
            self.timezone(True)
        return self.status()

    def handle(self, req):
        action = req['action']
        if action == 'status':
            return self.status()
        if action == 'recoverSettings':
            self.zone_warning = settings.restore_legacy_timezone()
            return self.status()
        if action == 'chromeLanguage':
            try:
                settings.chrome_language(req['enabled'])
            finally:
                if req.get('restoreChromeSession') is True:
                    settings.prepare_chrome_session_restore()
            return self.status()
        if action == 'timezone':
            self.timezone(req['enabled'])
            return self.status()
        if action == 'csv':
            return [profile(row, imported=True) for row in b.import_csv(None, content=document(req['text']))]
        if action == 'validateExit':
            return profile(req['exit'])
        if action in ('subscription', 'subscriptionUsage'):
            return subscription(req, action == 'subscriptionUsage')
        if action in ('importVerge', 'importCurrent'):
            if b.known_service_status(allow_stopped_error=True)['running']:
                raise ValueError('请先断开连接再导入。')
            if action == 'importCurrent':
                return import_current(req['text'])
            return migrate(req['files'])
        if action in ('normalizeBypass', 'validateBypass'):
            entries = whitelist(req)
            if action == 'validateBypass':
                return True
            return {'bypass': '\n'.join(v for v in entries if not v.startswith('/')),
                    'apps': [v for v in entries if v.startswith('/')]}
        if action == 'prewarm':
            self.prepare(req)
            return True
        if action == 'connect':
            return self.connect(req)
        if action == 'disconnect':
            return self.disconnect()
        if action == 'verify':
            return self.verify()
        if action == 'cancelLatency':
            return self.cancel_latency()
        if action in ('startLatency', 'startSelectionLatency', 'latency'):
            self.cancel_latency()
            self.measurement = job = Measurement(req, self.session, self.latency_ready)
            if action == 'latency':
                self.measurement = None
                return job.finish()
            if self.latency_ready:
                cancel, notify = job.cancel, self.latency_ready
                job.result.add_done_callback(lambda _: notify() if not cancel.is_set() else None)
            return {'cached': latency_cache(job.uid, job.source), 'sendsReady': bool(self.latency_ready)}
        if action == 'latencyResult':
            job = self.measurement
            if not job:
                raise RuntimeError('没有正在进行的测速。')
            if not job.result.done():
                return {'pending': True, 'preview': job.preview}
            self.measurement = None
            return {'pending': False, 'rows': job.finish()}
        raise ValueError('无效的静态出口操作。')


def main():
    os.umask(0o077)
    # fd 2 belongs to the signed parent, never to curl or the core.
    channel = socket.socket(fileno=os.dup(2))
    with open(os.devnull, 'w') as null:
        os.dup2(null.fileno(), 2)
    network = NetworkChannel(channel)
    b.service_transport = network.request
    b.DATA = Path(sys.argv[1])
    b.LIBRARY = Path(sys.argv[2])
    b.CHROME_LANGUAGE_BACKUP = b.LIBRARY / 'chrome-language-backup.json'
    b.resources = lambda: ROOT
    manager = Manager(network.latency_ready)
    try:
        for line in sys.stdin.buffer:
            try:
                if len(line) > MAX_MESSAGE:
                    raise ValueError('静态出口请求过大。')
                reply = {'result': manager.handle(json.loads(line))}
            except (RuntimeError, ValueError) as error:
                # Only forward messages deliberately raised by the backend.
                if type(error) in (RuntimeError, ValueError, b.SystemHandshakeFailure) and re.match(r'^[一-鿿]|^(CSV|Chrome|Clash Verge) ', str(error)):
                    reply = {'error': str(error)}
                else:
                    reply = {'error': '请检查静态出口配置和订阅格式。'}
            except Exception:
                reply = {'error': '静态出口操作失败，请检查输入和网络服务。'}
            encoded = json.dumps(reply, ensure_ascii=False, separators=(',', ':')).encode()
            if len(encoded) > MAX_MESSAGE:
                encoded = json.dumps({'error': '静态出口结果过大。'}).encode()
            sys.stdout.buffer.write(encoded + b'\n')
    finally:
        manager.cancel_zone()
        manager.preflight.shutdown(wait=False, cancel_futures=True)
        manager.cancel_latency()
        manager.cancel_checks()
        if manager.session:
            b.service('stop')


if __name__ == '__main__':
    main()
