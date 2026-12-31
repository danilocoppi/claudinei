let sample:{server:number;at:number}|undefined
export function syncPhoneClock(server?:number){
  sample=server!=null&&Number.isFinite(server)?{server,at:performance.now()}:undefined
}
export function phoneNow(){
  return sample?Math.floor(sample.server+Math.max(0,performance.now()-sample.at)):Date.now()
}
