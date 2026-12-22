"""Optional offline reproduction of simultaneous TLS failures during core startup.

A loopback TCP listener stands in for TUN ingress. The mock speaks both SOCKS5
handshakes on one socket and terminates TLS locally. It never forwards traffic.
"""
import concurrent.futures
import http.client
import json
from pathlib import Path
import shutil
import socket
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time

RES = Path(sys.argv[1])
sys.path.insert(0, str(RES))
import backend as b


class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        conn = self.request
        conn.settimeout(8)
        reader = conn.makefile('rb', buffering=0)

        def take(n):
            data = b''
            while len(data) < n:
                chunk = reader.read(n - len(data))
                if not chunk:
                    raise EOFError()
                data += chunk
            return data

        for stage, port in [('relay', 9999), ('exit', 443)]:
            assert take(1) == b'\x05'
            take(take(1)[0])
            self.server.stages.append(stage)
            if self.server.stall == stage:
                assert reader.read(1) == b''  # wait for Mihomo's own dial timeout
                return
            conn.sendall(b'\x05\x00')
            assert take(3) == b'\x05\x01\x00'
            kind = take(1)[0]
            take(4 if kind == 1 else take(1)[0])
            assert int.from_bytes(take(2), 'big') == port
            conn.sendall(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x01\x23')
        reader.close()
        with self.server.tls.wrap_socket(conn, server_side=True) as tls:
            assert tls.recv(4096).startswith(b'GET ')
            self.server.stages.append('https')
            tls.sendall(b'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nOK')


def certificate(root):
    (root / 'cert.conf').write_text('[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n'
                                    '[dn]\nCN=probe.test\n[ext]\nsubjectAltName=DNS:probe.test\n'
                                    'basicConstraints=critical,CA:TRUE\nextendedKeyUsage=serverAuth\n')
    subprocess.run(['/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'test.key',
                    '-out', 'test.crt', '-days', '1', '-config', 'cert.conf'], cwd=root, check=True, capture_output=True)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(root / 'test.crt', root / 'test.key')
    return context


def control(root, reload=False):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(3)
        sock.connect(str(root / 'controller.sock'))
        client = http.client.HTTPConnection('localhost')
        client.sock = sock
        headers = {'Authorization': 'Bearer fixture', 'Content-Type': 'application/json'}
        if reload:
            client.request('PUT', '/configs?force=true', json.dumps({'path': str(root / 'candidate.json')}), headers)
        else:
            client.request('GET', '/proxies', headers=headers)
        response = client.getresponse()
        body = response.read()
        assert response.status in (200, 204), (response.status, body[:160])
        return json.loads(body)['proxies'] if body else {}


def compare(root, server, warm):
    # No privileged helpers, public DNS, user data, or change to system routes.
    (root / 'controller.sock').unlink(missing_ok=True)
    source = 'idle.json' if warm else 'candidate.json'
    child = subprocess.Popen([RES / 'mihomo', '-d', root, '-f', root / source], stdout=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 4
        while True:
            assert child.poll() is None and time.monotonic() < deadline, 'core did not become ready'
            try:
                proxies = control(root)
            except (FileNotFoundError, ConnectionRefusedError):
                time.sleep(.005)
                continue
            if warm and b.EXIT_NAME not in proxies:
                control(root, reload=True)
            elif b.EXIT_NAME in proxies:
                assert proxies[b.RELAY_NAME]['now'] == 'fixture'
                break
            time.sleep(.005)

        with socket.socket(type=socket.SOCK_DGRAM) as dns:
            dns.settimeout(2)
            dns.sendto(bytes.fromhex('abcd01000001000000000000') + b'\x05probe\x04test\0\0\x01\0\x01',
                       ('127.0.0.1', server.dns_port))
            assert dns.recv(512)[-4:-2] == b'\xc6\x12'  # local fake IP

        def probe(index):
            if index >= 2:
                time.sleep(.12)
            start = time.monotonic()
            result = subprocess.run(['/usr/bin/curl', '-q', '-sS', '--max-time', '8', '--cacert', root / 'test.crt',
                                     '--noproxy', '*', '--proxy', '', '--resolve', f'probe.test:{server.port}:127.0.0.1',
                                     '-w', '%{http_code}', f'https://probe.test:{server.port}/'], capture_output=True, timeout=10)
            return result.returncode, result.stdout, round(time.monotonic() - start, 3)

        server.stages = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(probe, range(4)))
        print(server.stall, 'warm' if warm else 'cold', rows, flush=True)
        assert server.stages.count('relay') == 4
        assert server.stages.count('exit') == (0 if server.stall == 'relay' else 4)
        if server.stall == 'ok':
            assert server.stages.count('https') == 4 and all(row[:2] == (0, b'OK200') for row in rows)
        else:
            assert 'https' not in server.stages
            assert all(code == 35 and body == b'000' and 4.8 <= t < 7 for code, body, t in rows)
    finally:
        child.terminate()
        child.wait(timeout=4)


def run(root, server):
    shutil.copytree(RES / 'geodata', root, dirs_exist_ok=True)
    server.tls = certificate(root)
    sock = str(root / 'controller.sock')
    idle = subprocess.check_output(['.build/exit-policy/controller', '--idle-fixture', sock])
    (root / 'idle.json').write_bytes(idle)
    with socket.socket() as tcp, socket.socket(type=socket.SOCK_DGRAM) as udp:
        tcp.bind(('127.0.0.1', 0))
        udp.bind(('127.0.0.1', 0))
        server.port, server.dns_port = tcp.getsockname()[1], udp.getsockname()[1]
    relay = dict(name='fixture', type='socks5', server='127.0.0.1', port=server.server_address[1])
    profile = dict(protocol='socks5', server='127.0.0.1', port=9999, username='', password='')
    cfg = b.generate_config({'proxies': [relay]}, profile, 'fixture',
                            {'controller_secret': 'fixture', 'global_static': True, 'direct_whitelist': ['/Test.app']})
    cfg.update({'external-controller-unix': sock, 'mixed-port': 0, 'tun': {'enable': False}, 'log-level': 'silent',
                'tunnels': [f'tcp,127.0.0.1:{server.port},probe.test:443,{b.EXIT_NAME}']})
    cfg['dns']['listen'] = f'127.0.0.1:{server.dns_port}'
    for key in ('default-nameserver', 'nameserver', 'proxy-server-nameserver'):
        cfg['dns'][key] = ['127.0.0.1:1']
    (root / 'candidate.json').write_text(json.dumps(cfg))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for server.stall in ('ok', 'relay', 'exit'):
            for warm in (False, True):
                compare(root, server, warm)
    finally:
        server.shutdown()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir='/tmp') as folder, socketserver.ThreadingTCPServer(('127.0.0.1', 0), Relay) as proxy:
        run(Path(folder), proxy)
