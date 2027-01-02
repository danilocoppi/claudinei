import type { NormalizedUsage } from '../../../shared/usage-tokens.js'

// Bits persistidos por agregado. OR conserva qualquer lacuna ao somar pedidos.
export const gap = { input: 1, cacheRead: 2, cacheWrite: 4, output: 8, reasoning: 16, estimated: 32, legacy: 64, short: 128, above: 256,
  fast:512, us:1024, noSpeed:2048, noRegion:4096, unsupported:8192,
  measured:16384, over100:32768, over200:65536, over272:131072 } as const
// A chave horária inclui flags. Nunca juntar pedidos de faixas distintas.
// Sem bits de faixa (inclusive no legado), a dimensão do pedido é desconhecida.
// Preservar as divisas publicadas, mesmo quando um modelo vem por outro motor.
// Uma tarifa local com outra divisa não pode ser inferida de totais horários.
const bands = new Map([[100000,gap.over100],[200000,gap.over200],[272000,gap.over272]])
export const bandMask = gap.short|gap.above|gap.measured|gap.over100|gap.over200|gap.over272
export function contextFlags(n:number){
  return gap.measured | (n>100000?gap.over100:0) | (n>200000?gap.over200:0) | (n>272000?gap.over272:0)
}
export function contextBand(limit:number, flags:number, provider:string){
  if(flags & gap.measured){
    const bit=bands.get(limit)
    return !bit?'contextUnknown': flags&bit?'contextAbove':undefined
  }
  if(limit===(provider==='anthropic'?100000:272000)){
    if(flags & gap.short)return
    if(flags & gap.above)return 'contextAbove'
  }
  return 'contextUnknown'
}
export function modeFlags(speed:unknown,geo:unknown){
  return (speed==='fast'||speed==='priority'?gap.fast:
    speed==='standard'||speed==='default'?0:speed==null?gap.noSpeed:gap.unsupported) |
    (geo==='us'?gap.us:geo==='global'?0:geo==null?gap.noRegion:gap.unsupported)
}
export const incompleteInput = gap.input | gap.cacheRead | gap.cacheWrite

export function quality(flags: number, writeUnknown: number): NormalizedUsage['quality'] {
  return {
    input: flags & gap.input ? 'unknown' : 'known',
    cacheRead: flags & gap.cacheRead ? 'unknown' : 'known',
    cacheWrite: flags & gap.cacheWrite ? 'unknown' : 'known',
    output: flags & gap.output ? 'unknown' : 'known',
    reasoning: flags & gap.reasoning ? 'unknown' : 'known',
    writeLifetime: writeUnknown || flags & gap.cacheWrite ? 'unknown' : 'known',
    counting: flags & gap.estimated ? 'estimated' : 'known',
  }
}
