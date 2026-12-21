'use strict'
const fs=require('node:fs')
const io=fs.promises
const path=require('node:path')
const crypto=require('node:crypto')
const {execFile,spawn}=require('node:child_process')
const {parse}=require('parse5')
const releaseFeed='https://api.github.com/repos/Jiawang-Hu/WorkNook/releases'
const github='https://github.com'
const releasePath='/Jiawang-Hu/WorkNook/releases'
const releasePages=github+releasePath
const stableTag=/^v?\d+\.\d+\.\d+$/
const versionOrder=new Intl.Collator('en',{numeric:true})
const apiRetryAfter=new WeakMap()
const maxArchive=512*1024*1024
const allowedHosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'])
const stagePattern=/^\.WorkNook-update-[0-9a-f-]{36}$/i
const packagePattern=/^WorkNook(?:-\d+\.\d+\.\d+)?-win(?:dows)?-x64(?:-[a-z0-9-]+)?\.zip$/i
const windowsAssetPattern=/^WorkNook(?:[-_.]\d+\.\d+\.\d+)?[-_.]win(?:dows)?(?:[-_.]?(?:x64|amd64)(?:[-_.][a-z0-9-]+)?|[-_.](?:setup|installer))?\.(?:zip|exe|msi)$/i
const folderPattern=/^WorkNook-win-x64(?:-[a-z0-9-]+)?$/i
const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe')

function uploadedAsset(asset) {
  return asset?.state==='uploaded' && typeof asset.name==='string' && Number.isSafeInteger(asset.size) && asset.size>0
}

function releasePackage(release) {
  const tag=release.tag_name
  if (typeof tag!=='string' || !stableTag.test(tag)) return null
  const asset=release.assets?.find(a=>uploadedAsset(a) && packagePattern.test(a.name) &&
    a.size<=maxArchive && /^sha256:[a-f0-9]{64}$/i.test(a.digest||''))
  if (!asset) return null
  return {version:tag.replace(/^v/,''),name:asset.name,size:asset.size,digest:asset.digest.slice(7).toLowerCase(),
    url:releasePages+'/download/'+encodeURIComponent(tag)+'/'+encodeURIComponent(asset.name)}
}

function releaseNotice(tag,installed,release) {
  const version=tag.replace(/^v/,'')
  const available=versionOrder.compare(version,installed)>0
  return {version,available,pageURL:releasePages+'/tag/'+encodeURIComponent(tag),
    releaseAsset:available&&release?releasePackage(release):null}
}

function* elements(node) {
  for (const child of node.childNodes||[]) {
    if (child.tagName) yield child
    yield* elements(child)
  }
}

const attribute=(node,name)=>node.attrs?.find(attr=>attr.name===name)?.value||''
const hasClass=(node,name)=>attribute(node,'class').split(/\s+/).includes(name)
const textContent=node=>node.value??(node.childNodes||[]).map(textContent).join('')
const githubPath=link=>link.startsWith(github+'/')?link.slice(github.length):link

async function publicPage(net,url,signal) {
  const response=await net.fetch(url,{signal,redirect:'error',credentials:'omit',cache:'no-cache',
    headers:{Accept:'text/html','Accept-Language':'en'}})
  if (!response.ok || (response.url && response.url!==url) || !/^text\/(?:html|fragment\+html)\b/i.test(response.headers.get('content-type')||'')) {
    throw Error('暂时无法读取 GitHub 发布页，请稍后重试。')
  }
  return parse(await response.text())
}

async function checkReleasePages(net,installed) {
  const signal=AbortSignal.timeout(30000)
  const releases=new Map()
  for (let page=1;;page++) {
    const url=page===1?releasePages:releasePages+'?page='+page
    const document=await publicPage(net,url,signal)
    const content=[...elements(document)].find(node=>attribute(node,'id')==='repo-content-pjax-container')
    if (!content) throw Error('无法识别 GitHub 发布列表。')
    const nodes=[...elements(content)]
    const cards=nodes.filter(node=>node.tagName==='section' && attribute(node,'data-release-anchor').startsWith('release-'))
    if (!cards.length && !nodes.some(node=>hasClass(node,'blankslate') && /aren.t any releases here/i.test(textContent(node)))) {
      throw Error('无法识别 GitHub 发布列表。')
    }
    for (const card of cards) {
      const tag=attribute(card,'data-release-anchor').slice('release-'.length)
      if (!stableTag.test(tag)) continue
      const preview=[...elements(card)].some(node=>hasClass(node,'Label') && /^(?:Pre-release|Draft)$/i.test(textContent(node).trim()))
      if (!preview) releases.set(tag,tag.replace(/^v/,''))
    }
    const next=nodes.some(node=>node.tagName==='a' && attribute(node,'rel')==='next' &&
      githubPath(attribute(node,'href'))===releasePath+'?page='+(page+1))
    if (!next) break
  }
  const ordered=[...releases].sort((a,b)=>versionOrder.compare(b[1],a[1]))
  for (const [tag] of ordered) {
    const assets=await publicPage(net,releasePages+'/expanded_assets/'+encodeURIComponent(tag),signal)
    const box=[...elements(assets)].find(node=>hasClass(node,'Box--condensed'))
    const list=box && [...elements(box)].find(node=>node.tagName==='ul')
    if (!list) throw Error('无法识别 GitHub 发布资产。')
    const prefix=releasePath+'/download/'+encodeURIComponent(tag)+'/'
    const hasWindows=[...elements(list)].some(node=>{
      if (node.tagName!=='a') return false
      const href=githubPath(attribute(node,'href'))
      return href.startsWith(prefix) && windowsAssetPattern.test(href.slice(prefix.length))
    })
    if (hasWindows) return releaseNotice(tag,installed)
  }
  return null
}

async function rateLimited(response) {
  if (response.status===429) return true
  if (response.status!==403) return false
  if (response.headers.get('x-ratelimit-remaining')==='0' || response.headers.has('retry-after')) return true
  const body=await response.json().catch(()=>null)
  return typeof body?.message==='string' && /\brate limit\b/i.test(body.message)
}

async function checkWindowsRelease(net,installed) {
  if ((apiRetryAfter.get(net)||0)>Date.now()) return checkReleasePages(net,installed)
  const signal=AbortSignal.timeout(15000)
  let latest=null
  for (let page=1;;page++) {
    const url=releaseFeed+'?per_page=100&page='+page
    const response=await net.fetch(url,{signal,redirect:'error',credentials:'omit',cache:'no-store',
      headers:{Accept:'application/vnd.github+json'}})
    // Electron can omit Response.url. The request still rejects redirects.
    if (response.url && response.url!==url) throw Error('暂时无法检查更新，请稍后重试。')
    if (!response.ok) {
      if (!await rateLimited(response)) throw Error('暂时无法检查更新，请稍后重试。')
      const reset=response.headers.get('x-ratelimit-remaining')==='0'?Number(response.headers.get('x-ratelimit-reset'))*1000:0
      const retry=Number(response.headers.get('retry-after'))*1000
      apiRetryAfter.set(net,Math.max(reset||0,Date.now()+(retry>0?retry:60000)))
      return checkReleasePages(net,installed)
    }
    const releases=await response.json()
    if (!Array.isArray(releases)) throw Error('无法读取正式版列表。')
    for (const release of releases) {
      const tag=release?.tag_name
      if (typeof tag!=='string' || !stableTag.test(tag) || release.draft || release.prerelease || !Array.isArray(release.assets)) continue
      const version=tag.replace(/^v/,'')
      if (latest && versionOrder.compare(version,latest.version)<=0) continue
      if (release.assets.some(asset=>uploadedAsset(asset) && windowsAssetPattern.test(asset.name))) latest={version,release}
    }
    if (!/;\s*rel="next"(?:\s*[,;]|$)/i.test(response.headers.get('link')||'')) break
  }
  return latest?releaseNotice(latest.release.tag_name,installed,latest.release):null
}
function power(script,value,timeout=120000) {
  return new Promise((resolve,reject)=>{
    const child=execFile(powershell,['-NoProfile','-NonInteractive','-Command',
      '[Console]::InputEncoding=[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); $ErrorActionPreference="Stop"; '+script],
      {windowsHide:true,timeout,maxBuffer:1024*1024},(error,out)=>error?reject(Error('Windows 更新校验或解压失败')):resolve(out.trim()))
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify(value))
  })
}
async function signedInstallation(installation) {
  try {
    const signature=await power(`$p=[Console]::In.ReadToEnd()|ConvertFrom-Json
      $s=Get-AuthenticodeSignature -LiteralPath (Join-Path $p 'WorkNook.exe')
      if ($s.Status -eq 'Valid' -and (Test-Path -LiteralPath (Join-Path $p 'WorkNook.cat'))) {$s.SignerCertificate.Thumbprint}`,installation,15000)
    return /^[a-f0-9]{40}$/i.test(signature)?signature.toUpperCase():null
  } catch { return null }
}
async function verifyCatalog(folder,signer) {
  const result=await power(`$d=[Console]::In.ReadToEnd()|ConvertFrom-Json
    $cat=Join-Path $d.folder 'WorkNook.cat'; $exe=Join-Path $d.folder 'WorkNook.exe'
    $s=Get-AuthenticodeSignature -LiteralPath $exe; $c=Get-AuthenticodeSignature -LiteralPath $cat
    if ($s.Status -ne 'Valid' -or $c.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne $d.signer -or $c.SignerCertificate.Thumbprint -ne $d.signer) {throw 'Signature'}
    $r=Test-FileCatalog -Path $d.folder -CatalogFilePath $cat -FilesToSkip 'WorkNook.cat' -Detailed
    if ($r.Status -ne 'Valid' -or $r.HashAlgorithm -ne 'SHA256') {throw 'Catalog'}
    'Valid'`,{folder,signer})
  if (result!=='Valid') throw Error('更新包签名或文件目录校验失败')
}
async function fetchArchive(net,release,destination,progress,signal) {
  let url=release.url,response
  for (let i=0;i<6;i++) {
    const parsed=new URL(url)
    if (parsed.protocol!=='https:' || parsed.port || parsed.username || parsed.password || !allowedHosts.has(parsed.hostname)) throw Error('更新下载地址无效')
    response=await net.fetch(url,{redirect:'manual',credentials:'omit',signal,cache:'no-store'})
    if (response.status>=300 && response.status<400) {
      const next=response.headers.get('location')
      if (!next) throw Error('更新下载地址无效')
      url=new URL(next,url).href
    } else break
  }
  if (response?.status!==200||!response.body) throw Error('无法下载更新包')
  const file=await io.open(destination,'wx'),digest=crypto.createHash('sha256')
  let written=0
  try {
    for await (const chunk of response.body) {
      signal?.throwIfAborted()
      if (written+chunk.length>release.size) throw Error('更新包大小不匹配')
      await file.writeFile(chunk)
      digest.update(chunk);written+=chunk.length
      progress(written/release.size)
    }
    await file.sync()
  } finally { await file.close() }
  if (written!==release.size || digest.digest('hex')!==release.digest) throw Error('更新包 SHA256 校验失败')
}
async function unpack(archive,stage) {
  const result=await power(`$d=[Console]::In.ReadToEnd()|ConvertFrom-Json
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip=[IO.Compression.ZipFile]::OpenRead($d.archive)
    $root=[IO.Path]::GetFullPath($d.stage)+[IO.Path]::DirectorySeparatorChar
    $names=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $top=$null; $total=[int64]0
    try {
      if ($zip.Entries.Count -gt 20000) {throw 'Entries'}
      foreach ($entry in $zip.Entries) {
        $name=$entry.FullName.Replace('\\','/').TrimEnd('/')
        $parts=$name.Split('/')
        $invalid=@($parts | Where-Object {$_ -in @('','.','..') -or $_ -match '[:*?"<>|]' -or $_ -match '^(con|nul|prn|aux|com[0-9]|lpt[0-9])(?:\.|$)' -or $_.EndsWith('.') -or $_.EndsWith(' ')})
        if (!$name -or $parts.Length -lt 1 -or $parts[0] -notmatch '^WorkNook-win-x64(?:-[a-z0-9-]+)?$' -or $invalid.Count -gt 0) {throw 'Path'}
        if ($null -eq $top) {$top=$parts[0]} elseif ($top -ne $parts[0]) {throw 'Root'}
        if (!$names.Add($name)) {throw 'Duplicate'}
        $mode=($entry.ExternalAttributes -shr 16) -band 61440
        if ($mode -eq 40960 -or ($entry.ExternalAttributes -band 1024)) {throw 'Link'}
        $total+=$entry.Length
        if ($total -gt 1610612736) {throw 'Size'}
        $target=[IO.Path]::GetFullPath((Join-Path $d.stage $name))
        if (!$target.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) {throw 'Escape'}
        if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\\')) {[IO.Directory]::CreateDirectory($target)|Out-Null}
        else {
          [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))|Out-Null
          [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target,$false)
        }
      }
      if (!$top) {throw 'Empty'}
      $top
    } finally {$zip.Dispose()}`,{archive,stage},180000)
  if (!folderPattern.test(result)) throw Error('更新包目录无效')
  return path.join(stage,result)
}
async function prepareUpdate({net,release,installation,signer,progress,verifying,signal}) {
  if (!signer) throw Error('当前安装没有有效的 Windows 签名')
  const named=path.join(path.dirname(installation),'.WorkNook-update-'+crypto.randomUUID())
  await io.mkdir(named)
  try {
    await verifyCatalog(installation,signer)
    const archive=path.join(named,'update.zip')
    await fetchArchive(net,release,archive,progress,signal)
    verifying()
    const candidate=await unpack(archive,named)
    await verifyCatalog(candidate,signer)
    signal?.throwIfAborted()
    const metadata=JSON.parse(await io.readFile(path.join(candidate,'resources','app.asar','package.json'),'utf8'))
    if (metadata.name!=='worknook'||metadata.version!==release.version||metadata.verification) throw Error('更新包版本无效')
    await io.unlink(archive)
    return {stage:named,candidate,installation,signer,version:release.version}
  } catch (error) {
    await io.rm(named,{recursive:true,force:true}).catch(()=>{})
    throw error
  }
}
async function handoff(update,picker) {
  const helper=path.join(update.stage,'UpdateHelper.exe')
  await io.copyFile(picker,helper,fs.constants.COPYFILE_EXCL)
  const child=spawn(helper,['--install-update'],{detached:true,windowsHide:true,stdio:['pipe','pipe','ignore']})
  await new Promise((resolve,reject)=>{
    let output=''
    const timer=setTimeout(()=>{child.kill();reject(Error('更新安装程序未就绪'))},180000)
    const end=error=>{clearTimeout(timer);error?reject(error):resolve()}
    child.once('error',end)
    child.once('exit',()=>end(Error('更新安装程序无法启动')))
    child.stdout.on('data',chunk=>{
      output+=chunk.toString()
      if (output.includes('READY')) end()
    })
    child.stdin.on('error',end)
    child.stdin.end(JSON.stringify({...update,pid:process.pid}))
  })
  child.stdout.destroy()
  child.unref()
}
async function cleanupUpdate(stage,installation) {
  if (typeof stage!=='string' || !stagePattern.test(path.basename(stage)) || path.dirname(path.resolve(stage))!==path.dirname(path.resolve(installation))) return
  const marker=path.join(stage,'installed.ok')
  if (await io.readFile(marker,'utf8').catch(()=>null)!==path.resolve(installation)) return
  await io.rm(stage,{recursive:true,force:true}).catch(()=>{})
}
module.exports={checkWindowsRelease,releasePackage,signedInstallation,verifyCatalog,fetchArchive,unpack,prepareUpdate,handoff,cleanupUpdate,stagePattern}
