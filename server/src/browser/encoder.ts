import type {Page} from 'playwright-core'
import {hidden,protectFields} from './privacy.js'

// Contexto separado, sem rede, opener, cookies ou scripts da aba. Somente JPEG
// e retângulos numéricos atravessam a fronteira. O pkg precisa de texto literal.
const setup=String.raw`(async(width,height)=>{
 const c=document.createElement('canvas')
 c.width=width;c.height=height
 const ctx=c.getContext('2d',{alpha:false})
 const stream=c.captureStream(10)
 const mimeType=['video/mp4;codecs=avc1.42001f','video/webm;codecs=vp8','video/webm'].find(t=>MediaRecorder.isTypeSupported(t))
 const r=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:1000000})
 // start() agenda a captura. Parar antes do primeiro quadro codificado
 // pode produzir zero bytes mesmo que o canvas já tenha sido desenhado.
 const ready=new Promise(resolve=>r.onstart=()=>resolve())
 let chain=Promise.resolve(),started=false
 r.ondataavailable=e=>{
   if(!e.data.size)return
   chain=chain.then(async()=>{
     const buf=new Uint8Array(await e.data.arrayBuffer())
     let str=''
     for(let i=0;i<buf.length;i+=16384)str+=String.fromCharCode(...buf.subarray(i,i+16384))
     await window.savePart(btoa(str))
   })
 }
 const thumb=document.createElement('canvas')
 thumb.width=16;thumb.height=12
 const tc=thumb.getContext('2d',{willReadFrequently:true})
 let previous
 window.draw=async(src,mask)=>{
   const img=await createImageBitmap(new Blob([Uint8Array.fromBase64(src)],{type:'image/jpeg'}))
   const [w,h,boxes]=mask
   ctx.fillStyle='#222'
   ctx.fillRect(0,0,width,height)
   const scale=Math.min(width/w,height/h),dw=w*scale,dh=h*scale
   ctx.drawImage(img,0,0,dw,dh)
   img.close()
   ctx.fillStyle='#444'
   for(const [x,y,a,b] of boxes)ctx.fillRect(x*scale-8,y*scale-8,a*scale+16,b*scale+16)
   if(!started){r.start(1000);started=true;setInterval(()=>ctx.drawImage(c,0,0,1,1,0,0,1,1),500)}
   stream.getVideoTracks()[0].requestFrame()
   tc.drawImage(c,0,0,16,12)
   const pixels=tc.getImageData(0,0,16,12).data
   const change=!previous||pixels.reduce((s,v,i)=>s+Math.abs(v-previous[i]),0)>23040
   previous=pixels
   return change
 }
 window.keyframe=()=>c.toDataURL('image/jpeg',0.7).split(',')[1]
 window.finish=async()=>{
   if(!started)return
   await Promise.race([ready,new Promise(resolve=>setTimeout(resolve,700))])
   await new Promise(resolve=>{r.onstop=resolve;r.stop()})
   await chain
   stream.getTracks().forEach(t=>t.stop())
 }
 return r.mimeType.startsWith('video/mp4')?'mp4':'webm'
})`

// Não há sincronia atômica entre o CDP e o DOM. Em caso de leitura incompleta
// omitimos o quadro. Quadros internos são cobertos integralmente.
const masks=`(() => {
 const boxes=[]
 function scan(root){
   for(const el of root.querySelectorAll(${JSON.stringify(hidden+',iframe,frame')})){
     const {x,y,width,height}=el.getBoundingClientRect()
     if(width&&height)boxes.push([x,y,width,height])
   }
   for(const el of root.querySelectorAll('*'))if(el.shadowRoot)scan(el.shadowRoot)
 }
 scan(document)
 if(boxes.length>256)return [innerWidth,innerHeight,[[0,0,innerWidth,innerHeight]]]
 return [innerWidth,innerHeight,boxes]
})()`

export async function encoder(source:Page,write:(part:Buffer)=>void){
  const browser=source.context().browser()
  if(!browser)throw Error('browser unavailable')
  const isolated=await browser.newContext({offline:true,serviceWorkers:'block',acceptDownloads:false})
  try {
    await isolated.route('**/*',r=>r.abort())
    const page=await isolated.newPage()
    // Uma expressão constante evita compilar e reter um script por JPEG.
    let pending:unknown
    await page.exposeFunction('nextImage',()=>pending)
    await page.exposeFunction('savePart',(s:string)=>write(Buffer.from(s,'base64')))
    const {width,height}=source.viewportSize()??{width:1280,height:800}
    const ext=await page.evaluate(`${setup}(${width+width%2},${height+height%2})`) as 'mp4'|'webm'
    let drawing=false,previous:number[][]=[]
    const keyframe=async()=>Buffer.from(await page.evaluate('keyframe()') as string,'base64')
    return {
      ext,keyframe,close:()=>isolated.close(),
      async frame(p:Page,jpeg:Buffer,save:(photo:Buffer)=>void){
        if(drawing)return
        drawing=true
        try{
          await protectFields(p)
          const mask=await p.evaluate(masks) as [number,number,number[][]]|null
          if(!mask||!Array.isArray(mask[2])||mask[2].some(r=>!Array.isArray(r)||r.length!==4||!r.every(Number.isFinite)))return
          const [w,h,boxes]=mask
          if(w!==p.viewportSize()?.width||h!==p.viewportSize()?.height)return
          pending=[jpeg.toString('base64'),[w,h,[...previous,...boxes]]]
          const changed=await page.evaluate('nextImage().then(args=>draw(...args))')
          previous=boxes
          if(changed)save(await keyframe())
        } finally {drawing=false;pending=undefined}
      },
      async finish(){await page.evaluate('finish()')},
    }
  } catch(e){await isolated.close().catch(()=>{});throw e}
}
