import {looksLikePrivateKey,normalizePrivateKey} from '../../shared/vault.js'
import {it,expect} from 'vitest'
import {chmodSync,statSync,symlinkSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash,randomUUID} from 'node:crypto'
import {openDb} from '../src/db.js'
import {vaultWrite} from '../src/vault-file.js'
import {LocalVault} from '../src/local-vault.js'

const password='frase inicial de exemplo',second='segunda frase de exemplo'
const create={action:'create',password,repeat:password}
const save={action:'save',kind:'token',name:'exemplo',label:'Exemplo',projects:[1],uses:[],value:randomUUID()}
function sample(){
  const dir=mkdtempSync(join(tmpdir(),'recover-s5-'))
  const db=openDb(join(dir,'demo.db')),file=db.name+'.vault/vault.json'
  const instance=()=>new LocalVault(db,()=>true)
  const sum=()=>createHash('sha256').update(readFileSync(file)).digest('hex')
  const anchor=()=>db.prepare('SELECT current,pending FROM vault_anchor').get()
  return {db,instance,file,anchor,sum,done(){db.close();rmSync(dir,{recursive:true,force:true})}}
}
it('S5 sincroniza com FULL e devolve o nível original mesmo com erro',()=>{
  const {db,done}=sample()
  try{
    db.pragma('synchronous=NORMAL')
    expect(()=>vaultWrite(db,()=>db.transaction(()=>{
      expect(db.pragma('synchronous',{simple:true})).toBe(2)
      throw Error('fim')
    })())).toThrow('fim')
    expect(db.pragma('synchronous',{simple:true})).toBe(1)
  }finally{done()}
})
it('S5 perder cada confirmação ao criar, gravar, trocar a senha e apagar exige prova antes de reconciliar',async()=>{
  const {db,instance,anchor,sum,done}=sample()
  try{
    db.pragma('synchronous = NORMAL')
    const v=instance()
    let pass=password,prior:string|null=null
    for(const op of ['create','save','change','delete']){
      const act=op==='create'?create:op==='save'?save:op==='change'?{action:'change',current:pass,password:second,repeat:second}:
        {action:'delete',id:v.status().items[0].id,revision:1}
      await v.act(act)
      if(op==='change')pass=second
      v.lock()
      const current=sum()
      db.prepare('INSERT OR REPLACE INTO vault_anchor VALUES(1,?,?)').run(prior,current)
      await v.act({action:'unlock',password:pass})
      expect(v.open).toBe(true)
      expect(anchor()).toEqual({current,pending:null})
      v.lock()
      if(prior)db.prepare('UPDATE vault_anchor SET current=?').run(prior)
      else db.exec('DELETE FROM vault_anchor')
      const old=anchor()
      const check=await v.act({action:'unlock',password:pass})
      expect(check.open).toBe(false)
      expect(check.recovery?.count).toBe(op==='save'||op==='change'?1:0)
      expect(check.recovery?.at).toBeGreaterThan(0)
      expect(check.items).toEqual([])
      expect(anchor()).toEqual(old)
      await expect(v.act({action:'accept',ticket:check.recovery!.ticket},()=>true,7)).rejects.toThrow()
      await expect(v.act({action:'accept',ticket:randomUUID()})).rejects.toThrow()
      expect(anchor()).toEqual(old)
      expect((await v.act({action:'accept',ticket:check.recovery!.ticket})).open).toBe(true)
      expect(sum()).toBe(current)
      expect(anchor()).toEqual({current,pending:null})
      expect(db.pragma('synchronous',{simple:true})).toBe(1)
      prior=current
    }
  }finally{done()}
},45000)
it('S5 recuperação não confirma senha errada, manifesto inválido ou arquivo trocado na confirmação',async()=>{
  const {db,instance,anchor,file,done}=sample()
  try{
    const v=instance()
    await v.act(create)
    await v.act(save)
    v.lock()
    db.exec('DELETE FROM vault_anchor')
    await expect(v.act({action:'unlock',password:second})).rejects.toThrow('password')
    expect(anchor()).toBeUndefined()
    db.exec('DELETE FROM vault_throttle')
    const r=await v.act({action:'unlock',password})
    const data=JSON.parse(readFileSync(file,'utf8'))
    data.rows=[]
    writeFileSync(file,JSON.stringify(data))
    await expect(v.act({action:'accept',ticket:r.recovery!.ticket})).rejects.toThrow()
    await expect(v.act({action:'unlock',password})).rejects.toThrow('integrity')
    expect(v.open).toBe(false)
    expect(anchor()).toBeUndefined()
  }finally{done()}
},20000)
it('S5 recomeço confirma nomes e arquivo exato, revoga autorizações e também funciona sem arquivo',async()=>{
  const {instance,file,anchor,done}=sample()
  try{
    const v=instance()
    await v.act(create)
    const first=(await v.act(save)).items[0].id
    const preview=await v.act({action:'previewReset'})
    expect(preview.reset?.names).toEqual(['exemplo'])
    expect(JSON.stringify(preview)).not.toContain(save.value)
    const reset={action:'reset',ticket:preview.reset!.ticket,confirm:'APAGAR'}
    await expect(v.act(reset,()=>true,8)).rejects.toThrow()
    await expect(v.act({...reset,confirm:'OK'})).rejects.toThrow()
    await v.act({...save,name:'extra'})
    await expect(v.act(reset)).rejects.toThrow()
    v.lock()
    const check=await v.act({action:'previewReset'})
    expect((await v.act({...reset,ticket:check.reset!.ticket})).created).toBe(false)
    expect(v.open).toBe(false)
    expect(anchor()).toBeUndefined()
    await v.act(create)
    expect((await v.act(save)).items[0].id).not.toBe(first)
    rmSync(file)
    expect(v.status()).toMatchObject({open:false,missing:true})
    await expect(v.act(create)).rejects.toThrow()
    const missing=await v.act({action:'previewReset'})
    expect((await v.act({...reset,ticket:missing.reset!.ticket})).created).toBe(false)
    expect((await v.act(create)).open).toBe(true)
    v.lock()
  }finally{done()}
},25000)
it('S5 isola arquivo ilegível só com confirmação atual e guarda os bytes em 0600',async()=>{
  const {instance,file,done}=sample()
  try{
    const v=instance()
    await v.act(create)
    v.lock()
    for(const raw of ['lixo','{"header":','','{"rows":[{}]}']){
      writeFileSync(file,raw,{mode:0o600})
      const status=await v.act({action:'status'})
      expect(status).toMatchObject({open:false,damaged:true,items:[]})
      const ask=()=>v.act({action:'previewReset'},()=>true,1)
      const confirm=(ticket:string,owner=1)=>v.act({action:'reset',ticket,confirm:'APAGAR'},()=>true,owner)
      const first=(await ask()).reset!.ticket
      await expect(confirm(first,2)).rejects.toThrow('changed')
      writeFileSync(file,'outro')
      await expect(confirm(first)).rejects.toThrow()
      expect(readFileSync(file,'utf8')).toBe('outro')
      writeFileSync(file,raw)
      const result=await confirm((await ask()).reset!.ticket)
      expect(result.created).toBe(false)
      expect(result.backup).toContain('vault.json.')
      expect(readFileSync(result.backup!,'utf8')).toBe(raw)
      expect(statSync(result.backup!).mode&0o777).toBe(0o600)
    }
    await v.act(create)
    expect(v.open).toBe(true)
    v.lock()
  }finally{done()}
},15000)
it('S5 informa a permissão sem alterá-la e nunca oferece apagar por link',async()=>{
  const {instance,file,done}=sample()
  try{
    const v=instance()
    await v.act(create)
    v.lock()
    for(const dir of [false,true]){
      const target=dir?dirname(file):file
      chmodSync(target,dir?0o755:0o644)
      expect((await v.act({action:'status'})).permissions).toEqual({folder:dir,mode:dir?'0755':'0644',path:target})
      await expect(v.act({action:'previewReset'})).rejects.toThrow()
      expect(statSync(target).mode&0o777).toBe(dir?0o755:0o644)
      chmodSync(target,dir?0o700:0o600)
    }
    rmSync(file);symlinkSync('other',file)
    await expect(v.act({action:'previewReset'})).rejects.toThrow()
  }finally{done()}
},10000)
it('S5 grava chave SSH com LF e uma quebra final sem alterar outro arquivo',async()=>{
  const {instance,done}=sample()
  try{
    const v=instance()
    await v.act(create)
    const use={kind:'command' as const,program:process.execPath}
    const key=['-----BEGIN OPENSSH PRIVATE KEY-----',randomUUID(),'-----END OPENSSH PRIVATE KEY-----'].join('\n')
    for(const [name,value,expected] of [['ssh',key.replaceAll('\n','\r\n'),key+'\n'],['other','texto\r\n','texto\r\n']]){
      await v.act({...save,kind:'file',uses:[use],name,value})
      v.resolveCredential({project:1,owner:1,via:'card',name,use},x=>expect(x.value.toString()).toBe(expected))
    }
    v.lock()
  }finally{done()}
},10000)

it('reconhece recuo e quebras literais só em um envelope completo de chave privada',()=>{
  const parts=['-----BEGIN OPENSSH PRIVATE KEY-----','a1b2','c3d4','-----END OPENSSH PRIVATE KEY-----']
  for(const sep of ['\n','\r\n','\\n']){
    const value=parts.map(s=>'  '+s).join(sep)+sep
    expect(looksLikePrivateKey(value)).toBe(true)
    expect(normalizePrivateKey(value)).toBe(parts.join('\n')+'\n')
  }
  for(const other of [parts.join(' '),parts.join('\\n')+'cert',parts.join('\n').replace('END OPENSSH','END RSA'),'  a\\nb']){
    expect(looksLikePrivateKey(other)).toBe(false)
    expect(normalizePrivateKey(other)).toBe(other)
  }
})
it('rejeita em tempo linear um prefixo SSH com até 64 KiB de quebras sem sufixo',()=>{
  for(const size of [800,65536]){
    const input='-----BEGIN PRIVATE KEY-----'.padEnd(size,'\n')+'x'
    const start=performance.now()
    const result=looksLikePrivateKey(input)
    const ms=performance.now()-start
    expect(result).toBe(false)
    expect(ms).toBeLessThan(5)
  }
})
