import Fastify from 'fastify'
import {it,expect} from 'vitest'
import {BrowserLogins} from '../src/browser/login.js'
import {loginOrigin} from '../src/browser/login-fields.js'
it('aceita login somente em HTTPS e em loopback, mantendo esquema e porta',()=>{
  expect(loginOrigin('https://café.example:9090/f')).toBe('https://xn--caf-dma.example:9090')
  expect(loginOrigin('http://127.0.0.1:35176')).toBe('http://127.0.0.1:35176')
  for(const raw of ['http://example.org','http://localhost.example','https://u:p@example.org','about:blank','file:///x'])
    expect(()=>loginOrigin(raw)).toThrow('origin')
})
it('o cartão exige administrador presente, acesso vigente, origem própria e transporte seguro',async()=>{
  const app=Fastify()
  app.addHook('onRequest',async r=>{
    const role=r.headers.test
    if(role!=='remote')r.authUser=role==='service'?{kind:'service'}:{kind:'user',id:1,isAdmin:role!=='guest',username:'test',projectIds:[1]}
    r.accessAllowed=()=>role!=='expired'
  })
  const broker=new BrowserLogins({secure:true,isAdmin:()=>true,sessions:()=>[]},()=>true,()=>{})
  broker.register(app)
  const list=(test:string,origin='https://example.test')=>app.inject({method:'POST',url:'/api/browser-login',
    headers:{origin,host:'example.test',test},payload:{action:'list'}})
  try{
    expect((await list('user')).statusCode).toBe(200)
    for(const role of ['service','guest','remote','expired'])expect((await list(role)).statusCode).toBe(403)
    for(const origin of ['http://example.test','https://other.test'])expect((await list('user',origin)).statusCode).toBe(403)
  }finally{await app.close()}
})
