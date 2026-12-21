'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {createHash}=require('node:crypto')
const {checkWindowsRelease,updateDownloadSession,saveUpdateArchive,prepareUpdate,handoff,cleanupUpdate}=require('../update.cjs')
const {createPackage}=require('@electron/asar')
const {execFileSync,spawn}=require('node:child_process')
const {once}=require('node:events')

const api='https://api.github.com/repos/Jiawang-Hu/WorkNook/releases'
const github='https://github.com/Jiawang-Hu/WorkNook/releases'
const checksum='a'.repeat(64)
const asset=(name,fields={})=>({name,state:'uploaded',size:1024,digest:'sha256:'+checksum,...fields})
const release=(tag,assets,fields={})=>({tag_name:tag,draft:false,prerelease:false,assets,...fields})
const windows=asset('WorkNook-win-x64.zip')
const macOS=asset('WorkNook-2.0.0-macos-arm64.zip')

function feeds(...pages) {
  let calls=0
  return {get calls(){return calls},async fetch(url,options) {
    if (url===github) return {ok:false,status:503,url}
    assert.equal(url,api+'?per_page=100&page='+(calls+1))
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    const rows=pages[calls++]
    assert.notEqual(rows,undefined,'unexpected page request')
    const headers=new Headers()
    if (calls<pages.length) headers.set('link',`<https://api.github.com/repositories/1/releases?per_page=100&page=${calls+1}>; rel="next"`)
    const status=rows===403?403:200
    return {ok:status===200,status,url,headers,json:async()=>rows}
  }}
}

function githubSite(apiResponse,...pages) {
  let apiCalls=0, pageCalls=0
  return {get apiCalls(){return apiCalls},get pageCalls(){return pageCalls},async fetch(url,options) {
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    if (url===api+'?per_page=100&page=1') {
      apiCalls++
      return {...apiResponse,url,json:async()=>apiResponse.body}
    }
    const page=pages[pageCalls++]
    assert.ok(page,'unexpected public page request '+url)
    const [suffix,body,status=200]=page
    assert.equal(url,github+suffix)
    return {ok:status===200,status,url,headers:new Headers({'content-type':'text/html; charset=utf-8'}),text:async()=>body}
  }}
}

const htmlList=(...entries)=>'<div id="repo-content-pjax-container">'+entries.join('')+'</div>'
const card=(tag,badge='')=>`<section data-release-anchor="release-${tag}"><span class="Label Label--warning">${badge}</span></section>`
const assetList=(...rows)=>'<div class="Box Box--condensed"><ul>'+rows.map(row=>{
  const [href,digest]=Array.isArray(row)?row:[row]
  const checksum=digest?'<clipboard-copy value="sha256:'+digest+'"></clipboard-copy>':''
  return '<li><a href="'+href+'">Asset</a>'+checksum+'</li>'
}).join('')+'</ul></div>'
const repoPath='/Jiawang-Hu/WorkNook/releases'
const primaryLimit={ok:false,status:403,headers:new Headers({'x-ratelimit-remaining':'0'})}

test('newer Mac releases and Windows previews do not hide the latest Windows release',async()=>{
  const net=feeds([
    release('v2.0.0',[macOS,asset('WorkNook-2.0.0-darwin-arm64.zip')]),
    release('v1.30.2',[windows],{draft:true}),
    release('v1.30.1',[windows],{prerelease:true}),
    release('v1.30.0-beta.1',[windows]),
    release('v1.25.0',[asset('WorkNook-win-x64.zip',{state:'new'})]),
    release('v1.24.9',[windows])
  ],[
    release('v1.24.10',[windows]),
    release('v1.24.8',[windows])
  ])
  const latest=await checkWindowsRelease(net,'1.24.9')
  assert.equal(net.calls,2)
  assert.equal(latest.version,'1.24.10')
  assert.equal(latest.available,true)
  assert.deepEqual(latest.releaseAsset,{version:'1.24.10',name:windows.name,size:1024,digest:checksum,
    url:github+'/download/v1.24.10/'+windows.name})
})

test('a Windows release without a verifiable ZIP is detected without offering a download',async()=>{
  for (const installer of [asset('WorkNook-1.25.0-windows-amd64-setup.exe'),asset('WorkNook-win-x64.msi'),
    asset('WorkNook-win-x64.zip',{digest:null})]) {
    const net=feeds([release('v2.0.0',[macOS]),release('v1.25.0',[installer]),release('v1.24.9',[windows])])
    assert.deepEqual(await checkWindowsRelease(net,'1.24.9'),{
      version:'1.25.0',available:true,releaseAsset:null
    })
  }
})

test('a missing Windows release and an already up-to-date installation produce no update',async()=>{
  const rows=[release('v2.0.0',[macOS]),release('v1.26.0',[asset('WorkNook-windows-arm64.zip')])]
  assert.equal(await checkWindowsRelease(feeds(rows),'1.25.0'),null)
  for (const installed of ['1.25.0','1.26.0']) {
    const net=feeds([...rows,release('1.25.0',[windows])])
    assert.deepEqual(await checkWindowsRelease(net,installed),{
      version:'1.25.0',available:false,releaseAsset:null
    })
  }
})

test('two unsuccessful sources cannot be reported as a completed check',async()=>{
  await assert.rejects(checkWindowsRelease(feeds([release('v1.25.0',[windows])],403),'1.24.0'),/无法读取 GitHub 发布页/)
  await assert.rejects(checkWindowsRelease(feeds({message:'unexpected response'}),'1.24.0'),/无法读取 GitHub 发布页/)
  const redirected={fetch:async()=>({ok:true,url:'https://example.test/releases'})}
  await assert.rejects(checkWindowsRelease(redirected,'1.24.0'),/无法读取 GitHub 发布页/)
})

test('the GitHub API can win and cancel the pending public page',async()=>{
  const feed=feeds([release('v1.25.0',[windows])])
  let pageSignal
  const net={fetch(url,options) {
    if (url!==github) return feed.fetch(url,options)
    pageSignal=options.signal
    return new Promise((_,reject)=>pageSignal.addEventListener('abort',()=>reject(pageSignal.reason),{once:true}))
  }}
  const result=await checkWindowsRelease(net,'1.24.0')
  assert.equal(result.version,'1.25.0')
  assert.equal(result.releaseAsset.size,1024)
  assert.ok(pageSignal?.aborted)
})

test('the public page can win and cancel the pending GitHub API',async()=>{
  const page=githubSite(primaryLimit,['',htmlList(card('v1.25.0'))],
    ['/expanded_assets/v1.25.0',assetList([repoPath+'/download/v1.25.0/'+windows.name,checksum])])
  let apiSignal
  const net={fetch(url,options) {
    if (!url.startsWith(api)) return page.fetch(url,options)
    apiSignal=options.signal
    return new Promise((_,reject)=>apiSignal.addEventListener('abort',()=>reject(apiSignal.reason),{once:true}))
  }}
  const result=await checkWindowsRelease(net,'1.24.0')
  assert.equal(result.version,'1.25.0')
  assert.equal(result.releaseAsset.size,null)
  assert.ok(apiSignal?.aborted)
})

test('a fast invalid API response cannot win over a valid public result',async()=>{
  const invalid={ok:true,status:200,headers:new Headers(),body:{message:'unexpected response'}}
  const net=githubSite(invalid,['',htmlList(card('v1.25.0'))],
    ['/expanded_assets/v1.25.0',assetList([repoPath+'/download/v1.25.0/'+windows.name,checksum])])
  assert.equal((await checkWindowsRelease(net,'1.24.0')).version,'1.25.0')
})

test('a rate-limited API does not block finding the latest Windows release across public pages',async()=>{
  const net=githubSite(primaryLimit,
    ['',htmlList(card('v2.0.0'),card('v1.30.0','Pre-release'),card('v1.29.0','Draft'),card('v1.28.0-beta.1'),card('v1.24.9'),
      `<a rel="next" href="${repoPath}?page=2">Next</a>`)],
    ['?page=2',htmlList(card('v1.24.10'),card('v1.24.8'))],
    ['/expanded_assets/v2.0.0',assetList(repoPath+'/download/v2.0.0/'+macOS.name,
      'https://example.test'+repoPath+'/download/v2.0.0/'+windows.name,repoPath+'/download/v1.24.9/'+windows.name)],
    ['/expanded_assets/v1.24.10',assetList([github+'/download/v1.24.10/'+windows.name,checksum])],
    ['/expanded_assets/v1.24.9',assetList([github+'/download/v1.24.9/'+windows.name,checksum])])
  const electron={async fetch(...args){
    const result=await net.fetch(...args)
    if (args[0].endsWith('/expanded_assets/v1.24.10')) await new Promise(resolve=>setTimeout(resolve,20))
    return {...result,url:''}
  }}
  assert.deepEqual(await checkWindowsRelease(electron,'1.24.9'),{
    version:'1.24.10',available:true,releaseAsset:{version:'1.24.10',name:windows.name,
      size:null,digest:checksum,url:github+'/download/v1.24.10/'+windows.name}
  })
  assert.equal(net.apiCalls,1)
  assert.equal(net.pageCalls,5)
})

test('an API timeout lets the public check finish and pauses API requests briefly',async t=>{
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal,'timeout',delay=>delay===15000?AbortSignal.abort(new DOMException('test timeout','TimeoutError')):timeout(delay))
  const pages=[['',htmlList(card('v1.25.0'))],
    ['/expanded_assets/v1.25.0',assetList([repoPath+'/download/v1.25.0/'+windows.name,checksum])]]
  const publicNet=githubSite(primaryLimit,...pages,...pages)
  let waits=0
  const net={async fetch(url,options) {
    if (url.startsWith(api)) {
      waits++
      options.signal.throwIfAborted()
    }
    return publicNet.fetch(url,options)
  }}
  assert.equal((await checkWindowsRelease(net,'1.24.0')).version,'1.25.0')
  assert.equal((await checkWindowsRelease(net,'1.24.0')).version,'1.25.0')
  assert.equal(waits,1)
})

test('public checking reports no Windows release and respects the API retry window',async()=>{
  const pages=[['',htmlList(card('v2.0.0'))],['/expanded_assets/v2.0.0',assetList(repoPath+'/download/v2.0.0/'+macOS.name)]]
  const limited={ok:false,status:429,headers:new Headers({'retry-after':'60'})}
  const net=githubSite(limited,...pages,...pages)
  assert.equal(await checkWindowsRelease(net,'1.24.0'),null)
  assert.equal(await checkWindowsRelease(net,'1.24.0'),null)
  assert.equal(net.apiCalls,1)
  assert.equal(net.pageCalls,4)
})

test('unavailable or unrecognized public pages surface a check failure',async()=>{
  const secondaryLimit={ok:false,status:403,headers:new Headers(),body:{message:'You have exceeded a secondary rate limit.'}}
  await assert.rejects(checkWindowsRelease(githubSite(secondaryLimit,['','Unavailable',503]),'1.24.0'),/无法读取 GitHub 发布页/)
  await assert.rejects(checkWindowsRelease(githubSite(primaryLimit,['',htmlList('<p>Unexpected page</p>')]),'1.24.0'),/无法识别 GitHub 发布列表/)
  const assetsUnavailable=githubSite(primaryLimit,['',htmlList(card('v1.25.0'))],['/expanded_assets/v1.25.0','<main>Unexpected assets</main>'])
  await assert.rejects(checkWindowsRelease(assetsUnavailable,'1.24.0'),/无法识别 GitHub 发布资产/)
})

test('a public release only uses the digest in the Windows package row',async()=>{
  const base=repoPath+'/download/v1.25.0/'
  const net=githubSite(primaryLimit,['',htmlList(card('v1.25.0'))],
    ['/expanded_assets/v1.25.0',assetList(base+windows.name,[base+macOS.name,checksum])])
  assert.deepEqual(await checkWindowsRelease(net,'1.24.0'),{
    version:'1.25.0',available:true,releaseAsset:null
  })
})

test('the isolated download session filters every requested URL',()=>{
  let filter
  const isolated={webRequest:{onBeforeRequest(callback){filter=callback}}}
  assert.equal(updateDownloadSession({fromPartition(name){
    assert.equal(name,'worknook-update-download')
    return isolated
  }}),isolated)
  for (const url of [github,'https://release-assets.githubusercontent.com/asset']) {
    filter({url},result=>assert.equal(result.cancel,false))
  }
  for (const url of ['https://example.test/asset','http://github.com/asset','https://github.com:8443/asset']) {
    filter({url},result=>assert.equal(result.cancel,true))
  }
})

test('a downloaded ZIP is saved only after checking its digest and size',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'worknook-update-test-'))
  t.after(()=>fs.rm(folder,{recursive:true,force:true}))
  const target=path.join(folder,windows.name)
  const content=Buffer.from('mock update ZIP')
  const digest=createHash('sha256').update(content).digest('hex')
  const update={url:github+'/download/v1.25.0/'+windows.name,digest,size:null}
  const net={async fetch(url,options){
    assert.equal(url,update.url)
    assert.equal(options.redirect,'follow')
    assert.equal(options.credentials,'omit')
    return new Response(content)
  }}
  const reported=[]
  await saveUpdateArchive(net,update,target,value=>reported.push(value))
  assert.deepEqual(reported,[null])
  assert.deepEqual(await fs.readFile(target),content)
  await assert.rejects(saveUpdateArchive(net,{...update,digest:checksum},target,()=>{}),/SHA256/)
  await assert.rejects(saveUpdateArchive(net,{...update,size:content.length-1},target,()=>{}),/大小/)
  await assert.rejects(saveUpdateArchive(net,{...update,url:'https://example.test/mock'},target,()=>{}),/下载地址无效/)
  assert.deepEqual(await fs.readFile(target),content)
  assert.deepEqual(await fs.readdir(folder),[windows.name])
})

test('an unsigned ZIP can be prepared for installation after digest and version validation',
  {skip:process.platform!=='win32'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'worknook-update-prepare-test-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const folder=path.join(root,'WorkNook-win-x64-fixture'),installation=path.join(root,'installed')
  const app=path.join(root,'fixture-app'),resources=path.join(folder,'resources')
  await fs.mkdir(installation)
  await fs.mkdir(app)
  await fs.mkdir(resources,{recursive:true})
  await fs.writeFile(path.join(app,'package.json'),JSON.stringify({name:'worknook',version:'1.25.0'}))
  await createPackage(app,path.join(resources,'app.asar'))
  await fs.writeFile(path.join(folder,'WorkNook.exe'),'mock program')
  await fs.writeFile(path.join(resources,'MaterialPicker.exe'),'mock helper')
  const zip=path.join(root,'fixture.zip')
  execFileSync('tar.exe',['-a','-cf',zip,'-C',root,path.basename(folder)],{windowsHide:true})
  const bytes=await fs.readFile(zip),digest=createHash('sha256').update(bytes).digest('hex')
  const options={net:{async fetch(){return new Response(bytes)}},installation,progress(){},verifying(){},
    release:{version:'1.25.0',name:'WorkNook-win-x64.zip',size:bytes.length,digest,
      url:github+'/download/v1.25.0/WorkNook-win-x64.zip'}}
  const prepared=await prepareUpdate(options).catch(error=>{throw Error(error.cause||error.message)})
  assert.match(prepared.catalogDigest,/^[a-f0-9]{64}$/)
  assert.equal(await fs.readFile(path.join(prepared.candidate,'WorkNook.exe'),'utf8'),'mock program')
  assert.equal((await fs.stat(path.join(prepared.stage,'candidate.cat'))).isFile(),true)
  await assert.rejects(prepareUpdate({...options,release:{...options.release,version:'1.26.0'}}),/版本无效/)
  await assert.rejects(prepareUpdate({...options,release:{...options.release,digest:checksum}}),/SHA256/)
})

const picker=path.resolve(__dirname,'../../.build/windows-assets/MaterialPicker.exe')

test('detached installer returns a readable validation error without a console',{skip:process.platform!=='win32'},async t=>{
  const stage=await fs.mkdtemp(path.join(os.tmpdir(),'worknook-pipes-'))
  t.after(()=>fs.rm(stage,{recursive:true,force:true,maxRetries:5}))
  await assert.rejects(handoff({stage},picker),/更新请求信息无效/)
})

// The old process exits only after READY. A short-lived new process exercises rollback.
for (const fail of [false,true]) {
  test('detached installer '+(fail?'restores and restarts the old version':'replaces and restarts the app'),
    {skip:process.platform!=='win32',timeout:60000},async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'worknook 更新-'))
    t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}))
    const installation=path.join(root,'installed')
    const stage=path.join(root,'.WorkNook-update-'+require('node:crypto').randomUUID())
    const candidate=path.join(stage,'WorkNook-win-x64')
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
    const source=path.join(root,'fixture.cs')
    for (const [folder,version] of [[installation,'1.0.0'],[candidate,'1.0.1']]) {
      await fs.mkdir(folder,{recursive:true})
      await fs.writeFile(source,`
        using System.IO;
        [assembly: System.Reflection.AssemblyVersion("${version}.0")]
        class Fixture {
          static void Main(string[] args) {
            if (args.Length == 0) { System.Console.ReadLine(); return; }
            if (${fail} && args[0].StartsWith("--worknook-update-complete=")) return;
            File.WriteAllText("launched", "${version} " + args[0]);
            System.Threading.Thread.Sleep(2300);
          }
        }`)
      execFileSync(compiler,['/nologo','/platform:x64','/out:'+path.join(folder,'WorkNook.exe'),source],{windowsHide:true})
    }
    const catalog=path.join(stage,'candidate.cat')
    const env={...process.env,WORKNOOK_TEST_DIR:candidate,WORKNOOK_TEST_CAT:catalog}
    delete env.PSModulePath
    execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; New-FileCatalog -Path $env:WORKNOOK_TEST_DIR -CatalogFilePath $env:WORKNOOK_TEST_CAT -CatalogVersion 2.0 | Out-Null"],
      {windowsHide:true,env})
    const catalogDigest=createHash('sha256').update(await fs.readFile(catalog)).digest('hex')
    const helper=path.join(stage,'UpdateHelper.exe')
    await fs.copyFile(picker,helper)
    const old=spawn(path.join(installation,'WorkNook.exe'),[],{windowsHide:true,cwd:installation})
    const installer=spawn(helper,['--install-update'],{windowsHide:true,cwd:stage,detached:true})
    t.after(()=>{if (installer.exitCode===null) installer.kill();if (old.exitCode===null) old.kill()})
    let out='',err=''
    installer.stderr.setEncoding('utf8').on('data',chunk=>{err+=chunk})
    installer.stdout.on('data',chunk=>{
      out+=chunk
      if (out.trim()==='READY') old.stdin.end('\n')
    })
    const closed=once(installer,'close')
    installer.stdin.end(JSON.stringify({pid:old.pid,installation,stage,candidate,catalogDigest,version:'1.0.1'}))
    assert.equal((await closed)[0],0,err)
    assert.equal(out.trim(),'READY')
    const launched=await fs.readFile(path.join(installation,'launched'),'utf8')
    assert.equal(launched,fail?'1.0.0 --worknook-update-failed':'1.0.1 --worknook-update-complete='+stage)
    if (fail) await assert.rejects(fs.stat(path.join(stage,'installed.ok')),{code:'ENOENT'})
    else {
      await cleanupUpdate(stage,installation)
      await assert.rejects(fs.stat(stage),{code:'ENOENT'})
    }
  })
}
