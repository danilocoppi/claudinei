import type {FastifyRequest} from 'fastify'
export const WEBHOOK='/api/hooks/:token'
// O roteador e o caminho cru têm de concordar. Nenhuma exceção por prefixo.
export const isWorkflowHook=(r:FastifyRequest)=>r.method==='POST' && r.routeOptions.url===WEBHOOK &&
  /^\/api\/hooks\/[a-f0-9]{64}$/.test(r.raw.url??'')
