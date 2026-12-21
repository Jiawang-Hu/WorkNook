'use strict'
const fs=require('node:fs')
const limit=20*1024*1024
const invalid='无法读取图片，请选择或粘贴一张二维码截图。'
const oversized='图片过大，请截取二维码区域后重试。'
let engine

function barcodeEngine() {
  if (engine) return engine
  const zxing=require('zxing-wasm')
  // Provisioning secrets and images are processed entirely on this computer.
  // Supply the packaged module bytes explicitly so the library never uses a CDN.
  zxing.prepareZXingModule({overrides:{wasmBinary:fs.readFileSync(require.resolve('zxing-wasm/full/zxing_full.wasm'))}})
  engine=zxing
  return engine
}

async function renderQR(uri) {
  if (typeof uri!=='string' || !uri.startsWith('otpauth://totp/') || Buffer.byteLength(uri)>2300)
    throw Error('无法生成二维码，请使用设置密钥。')
  const {image}=await barcodeEngine().writeBarcode(uri,{format:'QRCode',scale:6,options:'ecLevel=M',addQuietZones:true})
  if (!image) throw Error('无法生成二维码，请使用设置密钥。')
  return Buffer.from(await image.arrayBuffer()).toString('base64')
}

async function decodeQR(bytes,nativeImage) {
  if (!bytes?.length) throw Error(invalid)
  if (bytes.length>limit) throw Error(oversized)
  let image=nativeImage?.createFromBuffer(bytes)
  if (image && !image.isEmpty()) {
    const {width,height}=image.getSize()
    if (Math.max(width,height)>3072) image=image.resize(width>=height?{width:3072}:{height:3072})
    bytes=image.toPNG()
  }
  let codes
  try { codes=await barcodeEngine().readBarcodes(bytes,{formats:['QRCode'],tryHarder:true,maxNumberOfSymbols:2}) }
  catch { throw Error(invalid) }
  if (codes.length>1) throw Error('图片中有多个二维码，请只截取一个。')
  if (!codes[0]?.text) throw Error('未识别到二维码，请保留完整边框，或改用密钥。')
  return codes[0].text
}

async function readQR(data,desktop,win) {
  let bytes
  if (data.source==='choose') {
    const result=await desktop.dialog.showOpenDialog(win,{title:'识别二维码',properties:['openFile'],
      filters:[{name:'图片',extensions:['png','jpg','jpeg','bmp','gif','webp','tiff','tif']}]})
    if (result.canceled) return null
    const file=await fs.promises.open(result.filePaths[0],'r')
    try {
      const {size}=await file.stat()
      if (size>limit) throw Error(oversized)
      bytes=Buffer.alloc(limit+1)
      let offset=0
      while (offset<bytes.length) {
        const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,null)
        if (!bytesRead) break
        offset+=bytesRead
      }
      bytes=bytes.subarray(0,offset)
    } finally { await file.close() }
  } else if (data.source==='paste') {
    bytes=desktop.clipboard.readImage().toPNG()
  } else if (data.source==='drop' && typeof data.value==='string') {
    if (data.value.length>Math.ceil(limit/3)*4) throw Error(oversized)
    bytes=Buffer.from(data.value,'base64')
  }
  return decodeQR(bytes,desktop.nativeImage)
}

module.exports={renderQR,decodeQR,readQR}
