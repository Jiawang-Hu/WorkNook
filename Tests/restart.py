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
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError):
            if not setup:
                raise

    def do_GET(self):
        name = self.path[1:]
        if name in ('A', 'B', 'C', 'logout'):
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
        elif name.startswith('startup-') and name[8:].isalnum():
            if self.server.phase == 'startup-timing':
                time.sleep(1)
            elif self.server.phase == 'startup-restore':
                # No response can free a loading slot before all 11 requests arrive.
                with self.server.arrivals_lock:
                    arrivals = self.server.arrivals
                    arrivals.setdefault(name, time.monotonic())
                    if len(arrivals) == 11:
                        spread = max(arrivals.values()) - min(arrivals.values())
                        print(f'11 requests in flight before first response, spread {spread:.3f}s', flush=True)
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
        self.wfile.write((f'<script>{script}</script>'
                          '<label><input type="checkbox" id="trust">Trust this device</label>'
                          '<label><input type="checkbox" id="stay">Stay signed in</label>'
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
    server.arrivals = {}
    server.arrivals_lock = threading.Lock()
    server.all_started = threading.Event()
    server.release = threading.Event()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, NOOK_PROFILE_RUN=str(uuid.uuid4()), NOOK_TEST_PORT=str(server.server_port))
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
    for phase in ('sites','scroll','memory'):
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
        except subprocess.TimeoutExpired:
            subprocess.run(command, env=dict(env, NOOK_PHASE='cleanup'), timeout=20)
            raise
    server.shutdown()
