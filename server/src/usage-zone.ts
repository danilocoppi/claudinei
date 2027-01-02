// O deslocamento informado pelo navegador é o de agora. Um nome IANA
// permite consultar o deslocamento de cada instante, inclusive na hora repetida.
export function localClock(zone:unknown,offset=0){
  const fixed = (ms:number)=>ms-offset*60000
  if(typeof zone!=='string'||!zone||zone.length>100)return fixed
  try{
    const fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'longOffset'})
    const offsets=new Map<number,number>()
    return (ms:number)=>{
      const key=Math.floor(ms/60000)
      let delta=offsets.get(key)
      if(delta===undefined){
        const value=fmt.formatToParts(ms).find(p=>p.type==='timeZoneName')?.value
        const m=value?.match(/^GMT([+-])(\d+):(\d+)$/)
        delta=m?(m[1]==='-'?-1:1)*(+m[2]*60 + +m[3])*60000:0
        offsets.set(key,delta)
      }
      return ms+delta
    }
  }catch{return fixed}
}

export function midnightMinute(now:Date,zone:string){
  const local=localClock(zone)
  const day=Math.floor(local(+now)/86400000)
  let right=Math.floor(+now/60000),left=right-36*60
  while(left<right){
    const mid=Math.floor((left+right)/2)
    if(Math.floor(local(mid*60000)/86400000)<day)left=mid+1
    else right=mid
  }
  return right
}
