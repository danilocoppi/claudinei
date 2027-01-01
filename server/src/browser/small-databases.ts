import type {BrowserContext} from 'playwright-core'

// A estimativa de espaço do Chromium não basta: uma cadeia muito
// repetitiva pode ocupar poucos bytes no disco e dezenas de MB em JSON.
// Leia por cursor, num mundo isolado, sem transportar bancos grandes.
const collect=`(async()=>{
  const result=[], encoder=new TextEncoder()
  let remaining=1048576
  const check=x=>{
    const json=JSON.stringify(x,(_,v)=>{
      if(typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype)throw Error()
      return v
    })
    if(json.length>remaining||(remaining-=encoder.encode(json).length)<0)throw Error()
  }
  const get=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=reject})
  const path=o=>Array.isArray(o.keyPath)?{keyPathArray:o.keyPath}:{keyPath:o.keyPath??undefined}
  try{
    for(const {name,version} of await indexedDB.databases()){
      const req=indexedDB.open(name)
      req.onupgradeneeded=()=>req.transaction.abort()
      const db=await get(req)
      try{
        const stores=[]
        for(const n of db.objectStoreNames){
          const store=db.transaction(n).objectStore(n)
          const indexes=[...store.indexNames].map(name=>{
            const i=store.index(name)
            return {name,...path(i),unique:i.unique,multiEntry:i.multiEntry}
          })
          const records=[]
          const cursor=store.openCursor()
          for(let c=await get(cursor);c;){
            const record=store.keyPath===null?{key:c.key,value:c.value}:{value:c.value}
            check(record)
            records.push(record)
            c.continue()
            c=await get(cursor)
          }
          stores.push({name:n,...path(store),autoIncrement:store.autoIncrement,indexes,records})
        }
        result.push({name,version,stores})
      }finally{db.close()}
    }
    return result
  }catch{return null}
})()`

export async function smallDatabases(ctx:BrowserContext){
  const results=new Map<string,unknown[]|null>()
  for(const page of ctx.pages?.()??[]){
    const url=new URL(page.url())
    if(!/^https?:$/.test(url.protocol)||results.has(url.origin))continue
    const client=await ctx.newCDPSession(page)
    try{
      const {frameTree:{frame}}=await client.send('Page.getFrameTree')
      if(new URL(frame.url).origin!==url.origin)continue
      const {executionContextId:contextId}=await client.send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'site-storage'})
      const {result}=await client.send('Runtime.evaluate',{expression:collect,contextId,awaitPromise:true,returnByValue:true,timeout:1000})
      if(result.value===null||Array.isArray(result.value))results.set(url.origin,result.value)
    }finally{await client.detach().catch(()=>{})}
  }
  return results
}
