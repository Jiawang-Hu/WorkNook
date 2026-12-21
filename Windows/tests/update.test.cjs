'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {checkWindowsRelease}=require('../update.cjs')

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
const assetList=(...paths)=>'<div class="Box Box--condensed"><ul>'+paths.map(href=>`<li><a href="${href}">Asset</a></li>`).join('')+'</ul></div>'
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
  assert.equal(latest.pageURL,github+'/tag/v1.24.10')
  assert.deepEqual(latest.releaseAsset,{version:'1.24.10',name:windows.name,size:1024,digest:checksum,
    url:github+'/download/v1.24.10/'+windows.name})
})

test('manual download points to the matching Windows release when its package cannot update in-app',async()=>{
  for (const installer of [asset('WorkNook-1.25.0-windows-amd64-setup.exe'),asset('WorkNook-win-x64.msi'),
    asset('WorkNook-win-x64.zip',{digest:null})]) {
    const net=feeds([release('v2.0.0',[macOS]),release('v1.25.0',[installer]),release('v1.24.9',[windows])])
    assert.deepEqual(await checkWindowsRelease(net,'1.24.9'),{
      version:'1.25.0',available:true,pageURL:github+'/tag/v1.25.0',releaseAsset:null
    })
  }
})

test('a missing Windows release and an already up-to-date installation produce no update',async()=>{
  const rows=[release('v2.0.0',[macOS]),release('v1.26.0',[asset('WorkNook-windows-arm64.zip')])]
  assert.equal(await checkWindowsRelease(feeds(rows),'1.25.0'),null)
  for (const installed of ['1.25.0','1.26.0']) {
    const net=feeds([...rows,release('1.25.0',[windows])])
    assert.deepEqual(await checkWindowsRelease(net,installed),{
      version:'1.25.0',available:false,pageURL:github+'/tag/1.25.0',releaseAsset:null
    })
  }
})

test('an unsuccessful release page cannot be reported as a completed check',async()=>{
  await assert.rejects(checkWindowsRelease(feeds([release('v1.25.0',[windows])],403),'1.24.0'),/暂时无法检查更新/)
  await assert.rejects(checkWindowsRelease(feeds({message:'unexpected response'}),'1.24.0'),/无法读取正式版列表/)
  const redirected={fetch:async()=>({ok:true,url:'https://example.test/releases'})}
  await assert.rejects(checkWindowsRelease(redirected,'1.24.0'),/暂时无法检查更新/)
})

test('a rate-limited API falls back to the latest Windows release across public pages',async()=>{
  const net=githubSite(primaryLimit,
    ['',htmlList(card('v2.0.0'),card('v1.30.0','Pre-release'),card('v1.29.0','Draft'),card('v1.28.0-beta.1'),card('v1.24.9'),
      `<a rel="next" href="${repoPath}?page=2">Next</a>`)],
    ['?page=2',htmlList(card('v1.24.10'),card('v1.24.8'))],
    ['/expanded_assets/v2.0.0',assetList(repoPath+'/download/v2.0.0/'+macOS.name,
      'https://example.test'+repoPath+'/download/v2.0.0/'+windows.name,repoPath+'/download/v1.24.9/'+windows.name)],
    ['/expanded_assets/v1.24.10',assetList(github+'/download/v1.24.10/'+windows.name)])
  const electron={async fetch(...args){return {...await net.fetch(...args),url:''}}}
  assert.deepEqual(await checkWindowsRelease(electron,'1.24.9'),{
    version:'1.24.10',available:true,pageURL:github+'/tag/v1.24.10',releaseAsset:null
  })
  assert.equal(net.apiCalls,1)
  assert.equal(net.pageCalls,4)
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
