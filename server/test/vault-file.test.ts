import {it,expect} from 'vitest'
import {mkdtempSync,readFileSync,writeFileSync,statSync,chmodSync,renameSync,symlinkSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import Database from 'better-sqlite3'
import {randomUUID} from 'node:crypto'
import {VaultFile,seal,unseal} from '../src/vault-file.js'

const fixture=()=>{
  const db=new Database(join(mkdtempSync(join(tmpdir(),'box-')),'demo.db'))
  const password=()=>Buffer.from('três folhas de papel '+db.name.length)
  return {db,password,store:new VaultFile(db)}
}
it('S5 liga o valor a todos os campos públicos e gera um novo nonce',()=>{
  const k=Buffer.alloc(32,7),buf=Buffer.from(randomUUID())
  const meta={id:'abc',name:'abc',projects:[1],uses:[],revision:1}
  const box=seal(k,buf,meta)
  expect(seal(k,buf,meta).nonce).not.toBe(box.nonce)
  expect(unseal(k,box,meta)).toEqual(buf)
  for(const patch of [{projects:[2]},{id:'b'},{name:'b'},{uses:['other']},{revision:2}])
    expect(()=>unseal(k,box,{...meta,...patch})).toThrow()
  expect(()=>unseal(k,{...box,tag:Buffer.alloc(16).toString('base64')},meta)).toThrow()
})
it('S5 troca só o embrulho, apaga chaves e detecta restauração, truncamento, troca e edição',async()=>{
  const {store,db,password}=fixture()
  await store.create(password())
  const k=store.key(),original=Buffer.from(k),payload=Buffer.from(randomUUID())
  const row={meta:{id:'id'} as any,box:seal(k,payload,{id:'id'})}
  store.write([row])
  const first=readFileSync(store.path)
  expect(first.includes(payload)).toBe(false)
  expect(first.includes(password())).toBe(false)
  expect(statSync(store.path).mode&511).toBe(384)
  expect(statSync(store.directory).mode&511).toBe(448)
  const other=()=>Buffer.from('minha nova frase de ensaio')
  await store.rewrap(password(),other())
  expect(store.rows()[0].box).toEqual(row.box)
  store.lock()
  expect(k.every(n=>!n)).toBe(true)
  await expect(store.unlock(password())).rejects.toThrow()
  await store.unlock(other())
  expect(store.key()).toEqual(original)
  const ok=readFileSync(store.path)
  for(const raw of [first,ok.subarray(2),Buffer.from(ok.toString().replace('"id":"id"','"id":"XX"'))]){
    writeFileSync(store.path,raw)
    expect(()=>store.rows()).toThrow()
    expect(store.open).toBe(false)
  }
  db.close()
},20000)
it('S5 não segue link nem aceita acesso extra no arquivo ou pasta',async()=>{
  const {store,db,password}=fixture()
  await store.create(password())
  for(const p of [store.path,store.directory]){
    const mode=statSync(p).mode&511
    chmodSync(p,mode|4)
    expect(()=>store.rows()).toThrow()
    chmodSync(p,mode)
    renameSync(p,p+'1');symlinkSync(p+'1',p)
    expect(()=>store.rows()).toThrow()
    unlinkSync(p);renameSync(p+'1',p)
    expect(store.rows()).toEqual([])
  }
  db.close()
})
