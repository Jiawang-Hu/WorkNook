// Build the Windows core from pinned module sources. Never edit the Go cache.
import fs from 'node:fs/promises'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const here=path.dirname(fileURLToPath(import.meta.url))
const version='v1.19.35'
const toolchain='go1.27.5'
const singVersion='v0.4.30'
const env={...process.env,GOOS:'windows',GOARCH:'amd64',GOAMD64:'v1',CGO_ENABLED:'0',
 GOWORK:'off',GOFLAGS:'',GOTOOLCHAIN:toolchain}
function go(cwd,...args){
 return execFileSync(process.env.WORKNOOK_GO||'go',args,{cwd,env,windowsHide:true,encoding:'utf8',timeout:600000}).trim()
}
async function patch(dir,file,changes){
 const dest=path.join(dir,file)
 let body=(await fs.readFile(dest,'utf8')).replaceAll('\r','')
 for(const [before,after] of changes){
  if(!body.includes(before))throw Error('内核源码与预期不符 '+file)
  body=body.replace(before,after)
 }
 await fs.chmod(dest,0o600)
 await fs.writeFile(dest,body)
}

export async function compileWindowsCore(cache){
 const stage=await fs.mkdtemp(path.join(cache,'compile-'))
 async function dependency(name,tag,expected){
  const pkg='github.com/metacubex/'+name
  const info=JSON.parse(go(stage,'mod','download','-json',pkg+'@'+tag))
  if(info.Sum!==expected||info.Version!==tag||info.Path!==pkg)throw Error(name+' 模块校验失败')
  const dir=path.join(stage,name)
  await fs.cp(info.Dir,dir,{recursive:true})
  return dir
 }
 try{
  const core=await dependency('mihomo',version,'h1:rXnZaSUqbnq4DJ30zrYkatcN+y25HvyuRJJHy/OJKU0=')
  const tun=await dependency('sing-tun',singVersion,'h1:I2uduvwspsREhnEJ3PAOZKE/tIYgwy2TN/ipPWTBjNA=')
  await patch(core,'go.mod', [['module github.com/metacubex/mihomo','module github.com/metacubex/mihomo\n\nreplace github.com/metacubex/sing-tun => ../sing-tun']])
  await patch(core,'main.go', [
   ['import (','import (\n wntun "github.com/metacubex/sing-tun"'],
   ['var options []hub.Option','wntun.PrepareWorkNookDevice()\n defer wntun.ReleaseWorkNookDevice()\n var options []hub.Option']
  ])
  // The upstream controller detaches delay probes from the HTTP request.
  // Cancel losing probes and reject unexpected responses (e.g. login pages).
  await patch(core,'hub/route/proxies.go',[
   ['context.WithTimeout(context.Background(), time.Millisecond*time.Duration(timeout))','context.WithTimeout(r.Context(), time.Millisecond*time.Duration(timeout))']
  ])
  await fs.writeFile(path.join(core,'tunnel/worknook_windows.go'),(await fs.readFile(path.join(here,'tun-channel.go.in'),'utf8')).replaceAll('\r',''))
  await patch(core,'tunnel/tunnel.go',[
   ['remoteConn, err = proxy.DialContext(ctx, dialMetadata)','remoteConn, err = dialWorkNook(ctx, proxy, dialMetadata)']
  ])
  await patch(core,'hub/route/configs.go',[
   ['listener.ReCreateTun(pointerOrDefaultTun',`if general.Tun!=nil {
     if general.Tun.Enable {tunnel.PrimeWorkNookChannel(r.Header.Get("X-WorkNook-Probe"))} else {defer tunnel.ResetWorkNookChannel()}
    }
    listener.ReCreateTun(pointerOrDefaultTun`],
   ['func updateConfigs(w http.ResponseWriter, r *http.Request) {','func updateConfigs(w http.ResponseWriter, r *http.Request) {\n tunnel.ResetWorkNookChannel()']
  ])
  await patch(core,'adapter/adapter.go',[
   ['t = uint16(time.Since(start) / time.Millisecond)',
    'if !satisfied && expectedStatus != nil { return 0, fmt.Errorf("unexpected delay probe status") }\n t = uint16(time.Since(start) / time.Millisecond)']
  ])
  await patch(tun,'tun_windows.go',[
   ['\n\t"net"\n','\n'],
   ['net.InterfaceByName(t.options.Name)','winipcfg.LUID(t.adapter.LUID()).Interface()'],
   ['uint32(netInterface.Index)','netInterface.InterfaceIndex'],
   ['inetIf.ForwardingEnabled = true','prior4 := *inetIf\n inetIf.ForwardingEnabled = true'],
   ['err = inetIf.Set()', 'err = setWorkNookInterface(prior4,inetIf)'],
   ['inet6If.RouterDiscoveryBehavior =','prior6 := *inet6If\n inet6If.RouterDiscoveryBehavior ='],
   ['err = inet6If.Set()', 'err = setWorkNookInterface(prior6,inet6If)'],
   ['wintun.CreateAdapter(options.Name, TunnelType, generateGUIDByDeviceName(options.Name))','acquireWorkNookDevice(options.Name)'],
   ['t.adapter.Close()\n\t\tif t.fwpmSession != 0 {\n\t\t\twinsys.FwpmEngineClose0(t.fwpmSession)\n\t\t}', 't.parkWorkNookDevice()'],
   ['_ = luid.DisableDNSRegistration()', 'if !workNookRegistrationDisabled(t.adapter) { _ = luid.DisableDNSRegistration() }'],
   // Each address family has independent IP Helper configuration.
   ['luid := winipcfg.LUID(t.adapter.LUID())','luid := winipcfg.LUID(t.adapter.LUID())\n if err:=parallelNetworkChanges(func()error{'],
   ['if len(t.options.Inet6Address) > 0 {','return nil},func()error{\n if len(t.options.Inet6Address) > 0 {'],
   // The WFP rules depend on the adapter index, not its assigned addresses.
   // Join all three operations before adding the first public route.
   ['if len(t.options.Inet4Address) > 0 ||','return nil}, t.installWorkNookFilters);err!=nil{return err}\n if len(t.options.Inet4Address) > 0 ||'],
   ['if t.options.AutoRoute && t.options.StrictRoute {',
    'return nil\n}\nfunc (t *NativeTun) installWorkNookFilters() error {\n if t.options.AutoRoute && t.options.StrictRoute {'],
   ['err = luid.AddRoute(routeRange, gateway6, 0)\n\t\t\t}', 'err = luid.AddRoute(routeRange, gateway6, 0)\n }\n if err!=nil{return err}'],
   // Commit all original strict-route and DNS filters together.
   ['t.fwpmSession = engine',`t.fwpmSession = engine
    if err:=filterOperation(beginFilters,engine,0);err!=nil{return err}
    committed:=false
    defer func(){if !committed{_ = filterOperation(abortFilters,engine)}}()`],
   ['\n\t}\n\n\treturn nil\n}\n\nfunc (t *NativeTun) Read(',`
    if err:=filterOperation(commitFilters,engine);err!=nil{return err}
    committed=true
   }
   return nil
  }

func (t *NativeTun) Read(`],
   ['session.End()\n\t\tadapter.Close()', 'session.End()\n\t\tif nativeTun.fwpmSession != 0 { winsys.FwpmEngineClose0(nativeTun.fwpmSession) }\n\t\tadapter.Close()'],
   ['session, err := adapter.StartSession(0x800000)\n\tif err != nil {','session, err := adapter.StartSession(0x800000)\n\tif err != nil { adapter.Close()']
  ])
  await fs.writeFile(path.join(tun,'worknook_windows.go'),(await fs.readFile(path.join(here,'tun-idle.go.in'),'utf8')).replaceAll('\r',''))
  const target=path.join(stage,'mihomo.exe')
  go(core,'build','-mod=readonly','-trimpath','-buildvcs=false','-tags','with_gvisor','-ldflags',
   '-s -w -buildid= -X github.com/metacubex/mihomo/constant.Version='+version+'-worknook','-o',target,'.')
  return {binary:await fs.readFile(target),license:await fs.readFile(path.join(tun,'LICENSE'))}
 }finally{
  await fs.rm(stage,{recursive:true,force:true,maxRetries:3})
 }
}
