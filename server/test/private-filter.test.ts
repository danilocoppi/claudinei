import {expect,it} from 'vitest'
import {filteredOutput} from '../src/private-command.js'

const secret='qVjy'+'5fTk9X'+'+/ =aHnBXgLk1WLm72'+'aBrzNqWX'
const filter=(s:string)=>filteredOutput(Buffer.from(s),[secret]).output
const bytes=Buffer.from(secret)
const forms=[secret,bytes.toString('base64'),bytes.toString('base64url'),bytes.toString('hex'),bytes.toString('hex').toUpperCase(),encodeURIComponent(secret),bytes.toString('hex').replace(/../g,'%$&')]
it('cobre cada janela de 12 caracteres, inclusive sobreposta e cortada no fim',()=>{
  for(const v of forms){
    const chunks=Array.from({length:v.length-11},(_,i)=>v.slice(i,i+12))
    expect(filter(chunks.join('\n'))).not.toMatch(/[a-z0-9%]/i)
    expect(filter('prefix '+v.slice(0,16)+' depois')).not.toContain(v.slice(0,8))
  }
})
it('remove as colunas hex e texto de hexdump -C sem remover a mensagem seguinte',()=>{
  const lines=[]
  for(let i=0;i<bytes.length;i+=16){
    const b=bytes.subarray(i,i+16),hex=b.toString('hex').replace(/../g,'$& ').padEnd(48)
    lines.push(i.toString(16).padStart(8,'0')+'  '+hex.slice(0,24)+' '+hex.slice(24)+' |'+b.toString()+'|')
  }
  const result=filter('antes\n'+lines.join('\n')+'\ndepois')
  expect(result).toContain('antes')
  expect(result).toContain('depois')
  expect(result).not.toMatch(/71 56|qVj|6d 37|NqWX/)
})
it('prefixos por linha e continuadores não expõem fragmentos curtos',()=>{
  for(const v of forms)for(const tag of ['INFO: ','[debug] ','> ','stdout | ','app:']){
    const lines=v.match(/.{1,5}/g)!.map(s=>tag+s)
    expect(filter(lines.join('\n'))).not.toContain(v.slice(0,5))
  }
})
it('amostra sintética de registros comuns, sem mascarar datas, hash, JSON e resposta HTTP',()=>{
  let changes=0
  const start=performance.now()
  for(let j=0;j<250;j++){
    const rows=Array.from({length:40},(_,i)=>{
      const id=j*40+i
      return '[info] '+new Date(1780000000000+id).toISOString()+' GET /build/'+id+' 200 '+(id%180)+'ms '+JSON.stringify({id,sha:Math.imul(id,467331).toString(16)})
    })
    const original=rows.join('\n')
    changes+=filter(original).split('\n').filter((line,i)=>line!==rows[i]).length
  }
  console.info({lines:10000,changes,ms:performance.now()-start})
  expect(changes).toBe(0)
})
