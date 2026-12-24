'use strict'
const {execFile}=require('node:child_process')
const path=require('node:path')

// Use the installed Windows OCR language packs. Only fixed code goes on the
// command line. Pass image bytes over stdin and keep plaintext off disk.
const script=String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
function Wait-Result($operation,[Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null,@($operation))
  $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (!$engine) { throw 'OCR unavailable' }
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$output = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($stream)
[Console]::OpenStandardInput().CopyTo($output)
$output.Flush()
$stream.Seek(0)
$decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$rows = foreach ($line in $result.Lines) {
  if (!$line.Words.Count) { continue }
  $l=$bitmap.PixelWidth; $t=$bitmap.PixelHeight; $r=0; $b=0
  foreach ($word in $line.Words) {
    $box=$word.BoundingRect
    $l=[Math]::Min([double]$l,$box.X); $t=[Math]::Min([double]$t,$box.Y)
    $r=[Math]::Max([double]$r,$box.X+$box.Width); $b=[Math]::Max([double]$b,$box.Y+$box.Height)
  }
  $x=100/$bitmap.PixelWidth; $y=100/$bitmap.PixelHeight
  @{text=$line.Text;rect=@(($l*$x),($t*$y),(($r-$l)*$x),(($b-$t)*$y))}
}
[Console]::Write((ConvertTo-Json -InputObject @($rows) -Depth 4 -Compress))
`
function recognize(bytes,nativeImage) {
  let image=nativeImage.createFromBuffer(bytes)
  const {width,height}=image.getSize()
  if (Math.max(width,height)>2600) image=image.resize(width>=height?{width:2600}:{height:2600})
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {windowsHide:true,timeout:30000,maxBuffer:4194304},(error,text)=>{
        try {
          if (error) throw error
          const rows=JSON.parse(text)
          if (!Array.isArray(rows)) throw Error()
          resolve(rows)
        } catch { reject(Error('本机文字识别不可用，请检查 Windows OCR 语言包。')) }
      })
    child.stdin.on('error',reject)
    child.stdin.end(image.toPNG())
  })
}
module.exports={recognize}
