"""Exercise three test mailboxes on a single local origin. No real mail accounts."""
import http.server
import os
import subprocess
import sys
import threading
import tempfile
import time
import uuid


class Inbox(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle(self):
        # Setup intentionally closes one tab and quits with navigations in flight.
        setup = self.server.phase == 'startup-setup'
        if self.server.phase == 'connections':
            # Each click gets its own cut-off. Memory pressure between the
            # clicks deliberately discards and rebuilds the mailbox hints.
            self.server.socket_times[self.client_address] = time.monotonic()
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError):
            # Releasing unused hints may reset a socket before any request.
            if not setup and not (self.server.phase == 'connections' and not getattr(self, 'raw_requestline', b'')):
                raise

    def recovery(self, method):
        name = self.path[1:]
        if name == 'favicon.ico':
            self.send_error(404)
            return
        with self.server.arrivals_lock:
            log = self.server.arrivals.setdefault((method, name), [])
            log.append(time.monotonic())
            count = len(log)
        if name == 'redirect':
            self.send_response(302)
            self.send_header('Location', '/login?state=mock')
            self.end_headers()
            return
        if name == 'interrupt' and count == 1:
            return
        if name in ('mail','account','project'):
            time.sleep({'mail':8,'account':14,'project':32}[name])
        if name in ('stuck','silent','return','offline','away','changed','menu-bar','pending-switch','closed','replaced') and count == 1:
            self.server.release.wait(timeout=40)
            return
        if name in ('login?state=mock', 'protected?token=mock', 'submit', 'preview'):
            time.sleep(6)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Cache-Control', 'no-store')
        if name == 'seed':
            self.send_header('Set-Cookie', 'session=mock; HttpOnly; SameSite=Strict; Path=/')
        self.end_headers()
        if name in ('mail','return') and self.headers.get('Cookie') != 'session=mock':
            name = 'lost session'
        if name == 'form':
            self.wfile.write(b'<form method="post" action="/submit"></form><script>document.forms[0].submit()</script>')
        elif name == 'draft':
            self.wfile.write(b'<title>draft</title><input id="typing"><img src="/slow-image">')
        elif name == 'slow-image':
            time.sleep(6)
        else:
            self.wfile.write(f'<title>{name}</title>'.encode())

    def do_POST(self):
        if self.server.phase != 'recovery':
            self.send_error(405)
            return
        self.recovery('POST')

    def do_GET(self):
        if self.server.phase == 'recovery':
            self.recovery('GET')
            return
        name = self.path[1:]
        if self.server.phase == 'connections':
            self.server.requests.append(name)
            if name in ('before-open','before-mail'):
                self.server.click_time = time.monotonic()
            elif name.startswith('connection-'):
                early = self.server.socket_times[self.client_address] < self.server.click_time
                print(name.split('?')[0], 'used a socket established before click:', early, flush=True)
            self.send_response(200)
            script = "document.title='connected'"
        elif name in ('obsolete', 'first-load?fixture=1'):
            self.server.first_loads.append(name)
            self.send_response(200)
            script = "document.title='first load'"
        elif name in ('A', 'B', 'C', 'logout'):
            self.send_response(200)
            age = 0 if name == 'logout' else 3600
            lifetime = '' if name == 'C' else f'; Max-Age={age}'
            self.send_header('Set-Cookie', f'fixture={name}; Path=/; HttpOnly{lifetime}')
            script = f"localStorage.test='{name}'; location.replace('/')"
        elif name == 'release-startup':
            self.server.release.set()
            self.send_response(204)
            self.end_headers()
            return
        elif name.startswith(('startup-account', 'startup-project', 'project-should-not-load', 'account-should-not-load')):
            self.server.requests.append(name)
            self.send_error(404, 'Unexpected embedded navigation')
            return
        elif name.startswith('startup-mail') and name[8:].isalnum():
            if self.server.phase == 'startup-timing':
                time.sleep(1)
            elif self.server.phase == 'startup-restore':
                # No response can free a loading slot before all 9 requests arrive.
                with self.server.arrivals_lock:
                    arrivals = self.server.arrivals
                    arrivals.setdefault(name, time.monotonic())
                    if len(arrivals) == 9:
                        spread = max(arrivals.values()) - min(arrivals.values())
                        print(f'9 requests in flight before first response, spread {spread:.3f}s', flush=True)
                        self.server.all_started.set()
                if not self.server.all_started.wait(timeout=6):
                    self.send_error(503, 'Startup requests were serialized')
                    return
                if name in ('startup-mail0','startup-mail1'):
                    self.server.release.wait(timeout=12)
            self.send_response(200)
            script = f"document.title='{name}'; addEventListener('load',()=>window.readyAt=Date.now())"
        elif name == 'retry-ready':
            self.server.ready = True
            self.send_response(204)
            self.end_headers()
            return
        elif name == 'retry':
            # WebKit can retry an interrupted GET on its own. Stay offline
            # until the failure controls have appeared in the app.
            if not getattr(self.server, 'ready', False):
                time.sleep(0.55)
                return
            self.send_response(200)
            script = "document.title='retry succeeded'"
        elif name == 'scroll':
            self.send_response(200)
            script = """
            window.addEventListener('load', () => {
              const list = document.createElement('main')
              for(let i=0; i<1200; ++i) {
                const item = document.createElement('div')
                item.style.cssText = 'padding:16px;border-bottom:1px solid #ccc;display:flex;gap:24px'
                item.innerHTML = '<b>Sender '+i+'</b><span>Inbox fixture &middot; mail preview</span>'
                list.appendChild(item)
              }
              document.body.appendChild(list)
              const marker = document.createElement('button')
              marker.style.cssText = 'position:fixed;top:0;left:0;width:64px;height:64px;border:none;background:black'
              let clicks = 0
              marker.onclick = () => {
                marker.style.background = marker.style.background === 'black' ? 'white' : 'black'
                document.title = 'clicked '+(++clicks)
              }
              document.body.appendChild(marker)
              document.title = 'native ready'
              if (document.hidden) return
              let start, previous, gaps = []
              function frame(t) {
                if (start === undefined) start=t
                if (previous !== undefined) gaps.push(t-previous)
                previous=t
                window.scrollTo(0, (t-start)*5)
                if(t-start < 2000) return requestAnimationFrame(frame)
                gaps.sort((a,b) => a-b)
                document.title = 'Scroll ' + JSON.stringify({
                    visibility:document.visibilityState, frames:gaps.length,
                    p95ms:gaps[Math.floor(gaps.length*0.95)], over33ms:gaps.filter(x=>x>33.4).length,
                    distance:scrollY
                })
              }
              requestAnimationFrame(frame)
            })
            """
        elif name in ('signin-both', 'signin-new'):
            self.send_response(200)
            script = """
            window.addEventListener('load', () => {
              document.title='combined'
              document.body.insertAdjacentHTML('beforeend','<input type="email" autocomplete="username"><input type="password" autocomplete="current-password">')
              document.querySelector('input[type=email]').style.cssText='position:fixed;left:80px;top:80px;width:250px;height:40px'
              document.addEventListener('input', () => {
                if(document.querySelector('input[type=email]').value==='demo@example.com' &&
                   document.querySelector('input[type=password]').value==='demo-test') document.title='both filled'
              })
            })
            """
            if name == 'signin-new':
                script = script.replace('demo@example.com', 'new@example.com').replace('demo-test', 'new-test')
        elif name == 'signin-frame':
            self.send_response(200)
            script = """
            addEventListener('load',()=>{
              const frame=document.createElement('iframe')
              frame.style.cssText='width:420px;height:230px;display:block'
              frame.src='/signin-auto'
              frame.onload=()=>{
                const child=frame.contentDocument
                child.querySelector('input').focus()
                child.addEventListener('input',()=>{
                  if(child.title==='automatic suggestion chosen')document.title='frame chosen'
                })
                document.title='framed'
              }
              document.body.append(frame)
            })
            """
        elif name in ('signin-auto', 'login/conflict'):
            self.send_response(200)
            script = """
            addEventListener('DOMContentLoaded',()=>{
              document.body.innerHTML='<h1>Sign in</h1><form><input autofocus autocomplete="username"><input type="password" autocomplete="current-password"><button>Sign in</button></form>'
              document.title='autofocus'
              const form=document.forms[0]
              form.addEventListener('input',()=>{
                if(form.elements[0].value==='demo@example.com'&&form.elements[1].value==='demo-test')document.title='automatic suggestion chosen'
              })
              form.onsubmit=e=>{e.preventDefault();document.title='unexpected submit'}
            })
            """
            if name == 'login/conflict':
                script = script.replace('current-password', 'new-password')
        elif name == 'signin-late':
            self.send_response(200)
            script = """
            addEventListener('load',()=>setTimeout(()=>{
              document.body.innerHTML='<div role="dialog"><label id="who">Email address</label><input aria-labelledby="who" readonly></div>'
              const field=document.querySelector('input')
              field.focus()
              setTimeout(()=>{
                field.readOnly=false
                field.insertAdjacentHTML('afterend','<button>Continue</button>')
                document.title='late component'
              },1900)
            },180))
            """
        elif name == 'signin-email-first':
            self.send_response(200)
            script = """
            window.addEventListener('load', () => {
              document.title='continue'
              document.body.innerHTML='<h1>Welcome</h1><form><input type="email" autocomplete="email" placeholder="Enter your email"><button>Continue</button></form>'
              const field=document.querySelector('input')
              field.style.cssText='position:fixed;left:80px;top:80px;width:250px;height:40px'
              field.oninput=()=>document.title=field.value==='demo@example.com'?'email only filled':'unexpected'
              field.form.onsubmit=e=>{e.preventDefault();document.title='unexpected submit'}
            })
            """
        elif name == 'signin-proof':
            self.send_response(200)
            script = """
            window.addEventListener('load', () => {
              document.title='verify'
              document.body.insertAdjacentHTML('beforeend','<h1>Verify your email</h1><input type="email" id="iProofEmail" autocomplete="email">')
              const field=document.querySelector('input[type=email]')
              field.style.cssText='position:fixed;left:80px;top:80px;width:250px;height:40px'
              field.oninput=()=>document.title=field.value==='a'?'typed manually':'wrong input'
            })
            """
        elif name == 'inbox-image' and self.server.phase == 'mail-sync':
            time.sleep(10)
            self.send_response(204)
            self.end_headers()
            return
        elif name == 'inbox?slow' and self.server.phase == 'mail-sync':
            self.send_response(200)
            script = """
            document.write('<main>Inbox</main><img src="/inbox-image">')
            document.title='Inbox - other@example.com - Gmail'
            """
        elif name == 'inbox' and self.server.phase == 'mail-sync':
            self.send_response(200)
            script = "document.title='Inbox - other@example.com - Gmail'"
        elif name == 'signin-other-account':
            self.send_response(200)
            script = """
            window.addEventListener('load', () => {
              document.title='another account'
              document.body.innerHTML='<form><input type="hidden" name="identifier" value="other@example.com"><input type="password" autocomplete="current-password"><button>Sign in</button></form>'
              const [account, password] = document.querySelectorAll('input')
              password.style.cssText='position:fixed;left:80px;top:80px;width:250px;height:40px'
              password.oninput=()=>document.title=account.value==='other@example.com'&&password.value==='demo-test'?'other account password filled':'wrong credentials'
              password.form.onsubmit=e=>{e.preventDefault();document.title='unexpected submit'}
              password.focus()
            })
            """
        elif name in ('signin', 'signin-password', 'signin-otp'):
            self.send_response(200)
            kind, autocomplete, title, value, done = {
                'signin': ('email', 'username', 'sign in', 'demo@example.com', 'username filled'),
                'signin-password': ('password', 'current-password', 'password', 'demo-test', 'password filled'),
                'signin-otp': ('text', 'one-time-code', 'OTP', '', 'unexpected')
            }[name]
            script = f"""
            window.addEventListener('load', () => {{
              document.title = '{title}'
              const field = document.createElement('input')
              field.type = '{kind}'
              field.autocomplete = '{autocomplete}'
              field.name = 'username'
              field.oninput = () => document.title = field.value === '{value}' ? '{done}' : 'wrong field'
              document.body.append(field)
              field.focus()
            }})
            """
        elif name == 'preference':
            self.send_response(200)
            script = """
            const timer = setInterval(() => {
              const stay = document.getElementById('stay')
              if (!stay?.checked) return
              clearInterval(timer)
              stay.click()
              setTimeout(() => {
                if (!stay.checked && !document.getElementById('trust').checked &&
                    !document.getElementById('news').checked) document.title = 'preferences ok'
              },500)
            },50)
            """
        elif name in ('', 'sent', 'archive'):
            self.send_response(200)
            mark = self.headers.get('Cookie', '')
            folder = name or 'inbox'
            script = ("document.title='" + folder + " " + mark[-1] + " '+localStorage.test"
                      if mark in ('fixture=A', 'fixture=B', 'fixture=C') else "document.title='signed out'")
        else:
            self.send_error(404)
            return
        self.send_header('Content-Type', 'text/html')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        # Keep the memory fixture idle until the test explicitly types into a page.
        stay_checked = ' checked' if self.server.phase == 'memory' else ''
        self.wfile.write((f'<script>{script}</script>'
                          '<label><input type="checkbox" id="trust">Trust this device</label>'
                          f'<label><input type="checkbox" id="stay"{stay_checked}>Stay signed in</label>'
                          '<label><input type="checkbox" id="news">Newsletter</label>').encode())


app = '.build/NookTest.app'
updated = app
if '--update' in sys.argv:
    updated = '.build/NookUpdateTest.app'
    def signature(path):
        result = subprocess.check_output(['/usr/bin/codesign', '-d', '-r-', '--verbose=3', path],
                                         stderr=subprocess.STDOUT, text=True)
        requirement = next(line for line in result.splitlines() if line.startswith('designated =>'))
        digest = next(line for line in result.splitlines() if line.startswith('CDHash='))
        return requirement, digest

    old, new = signature(app), signature(updated)
    if old[0] != new[0] or old[1] == new[1] or 'certificate leaf' not in new[0]:
        raise RuntimeError('Expected distinct builds with a shared signing identity')
    helper = '/Contents/XPCServices/NookKeys.xpc'
    if signature(app + helper) != signature(updated + helper):
        raise RuntimeError('Keychain service changed across updates')
    print('Two different builds, matching designated requirements and keychain service', flush=True)

with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Inbox) as server:
    server.phase = None
    server.requests = []
    server.socket_times = {}
    server.click_time = 0
    server.first_loads = []
    server.arrivals = {}
    server.arrivals_lock = threading.Lock()
    server.all_started = threading.Event()
    server.release = threading.Event()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, NOOK_PROFILE_RUN=str(uuid.uuid4()), NOOK_TEST_PORT=str(server.server_port))
    if '--close-logout' in sys.argv:
        env['NOOK_CLOSE_LOGOUT'] = '1'
    if '--focus' in sys.argv:
        with tempfile.TemporaryDirectory() as folder:
            # LaunchServices must not need Documents-folder access to start the test.
            bundle = os.path.join(folder, 'NookTest.app')
            subprocess.run(['ditto', updated, bundle], check=True)
            output = os.path.join(folder, 'result')
            subprocess.run(['open', '-W', '--stdout', output,
                            '--env', 'NOOK_PHASE=focus', '--env', 'NOOK_PROFILE_RUN='+env['NOOK_PROFILE_RUN'],
                            '--env', 'NOOK_TEST_PORT='+str(server.server_port), bundle], check=True, timeout=180)
            with open(output) as log:
                result = log.read()
            print(result, flush=True)
            sys.exit(0 if 'PASS: foreground mailbox' in result else 1)
    phases = ('startup-setup','startup-timing','startup-restore') if '--startup' in sys.argv else ('setup', 'restore', 'check-logout')
    for phase in ('sites','scroll','memory','connections','recovery','mail-sync'):
        if '--'+phase in sys.argv:
            phases = (phase,)
            break
    for phase in phases:
        server.phase = phase
        print(phase, flush=True)
        bundle = app if phase == 'setup' else updated
        command = [bundle + '/Contents/MacOS/Nook']
        try:
            subprocess.run(command, env=dict(env, NOOK_PHASE=phase), check=True, timeout=45)
            if (phase.startswith('startup-') or phase == 'sites') and server.requests:
                raise RuntimeError(f'Unexpected embedded navigations: {server.requests}')
            if phase == 'recovery':
                server.release.set()
                counts = {key: len(values) for key, values in server.arrivals.items()}
                expected = {('GET', name): 1 for name in ('seed', 'draft', 'slow-image', 'redirect', 'login?state=mock',
                                                           'protected?token=mock', 'form', 'preview', 'closed', 'replaced', 'replacement')}
                expected.update({('GET', name): 1 for name in ('mail','account','project','changed')})
                expected.update({('GET', name): 2 for name in ('interrupt','stuck','silent','return','offline','away','menu-bar','pending-switch')})
                expected.update({('GET','new-home'): 1, ('POST', 'submit'): 1})
                if counts != expected:
                    raise RuntimeError(f'Unexpected requests: {counts}')
                for name in ('interrupt','return','silent','offline','away','menu-bar','pending-switch'):
                    first, second = server.arrivals['GET', name]
                    elapsed = second - first
                    print(name, 'retry after', round(elapsed, 2), 'seconds')
                    if ((name in ('return','menu-bar') and not 7 < elapsed < 13)
                            or (name == 'silent' and elapsed < 11.5)
                            or (name == 'interrupt' and elapsed > 3)
                            or (name == 'pending-switch' and elapsed > 11)):
                        raise RuntimeError(f'Unexpected recovery delay: {name} {elapsed}')
            if phase == 'connections' and server.requests != ['before-open','connection-0?fixture=1','before-mail','connection-6?fixture=1']:
                raise RuntimeError(f'Unexpected connection requests: {server.requests}')
            if phase == 'sites' and server.first_loads != ['first-load?fixture=1']:
                raise RuntimeError(f'Unexpected first navigations: {server.first_loads}')
        except subprocess.TimeoutExpired:
            subprocess.run(command, env=dict(env, NOOK_PHASE='cleanup'), timeout=20)
            raise
    server.shutdown()
