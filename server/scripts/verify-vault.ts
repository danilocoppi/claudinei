// Só banco e frases sintéticos. Derruba exclusivamente o filho deste ensaio.
import {openDb} from '../src/db.js'
import {VaultFile,seal,unseal,type Meta} from '../src/vault-file.js'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const pass=(n:number)=>Buffer.from('amostra de frase descartável '+n)
async function main(){
  const [op,path]=process.argv.slice(2)
  if(op){
    const db=openDb(path),file=new VaultFile(db)
    if(op.startsWith('password')||op.startsWith('write'))await file.unlock(pass(1))
    const die=()=>process.kill(process.pid,'SIGKILL')
    if(op==='unlock')setTimeout(die,12)
    else{
      const rename=fs.renameSync
      fs.renameSync=(a,b)=>{
        if(op.endsWith('before'))die()
        rename(a,b)
        die()
      }
      syncBuiltinESMExports()
    }
    if(op==='unlock')await file.unlock(pass(2))
    else if(op.startsWith('password'))await file.rewrap(pass(1),pass(2))
    else if(op.startsWith('write')){
      const meta={id:'synthetic',name:'example',label:'demo',projects:[1],kind:'token',
        uses:[],pins:[],revision:1,created:1,updated:1} satisfies Meta
      file.write([{meta,box:seal(file.key(),Buffer.from('sample'),meta)}])
    }else await file.create(pass(1))
    throw Error('o ponto de parada não foi atingido')
  }
  const root=fs.mkdtempSync(join(tmpdir(),'vault-check-'))
  try{
    for(const point of ['before','after']){
      const path=join(root,point+'.db')
      for(const action of ['create-'+point,'write-'+point,'password-'+point,'unlock']){
        const res=spawnSync(process.execPath,['--import','tsx',process.argv[1],action,path],{stdio:'inherit',timeout:30000})
        assert.equal(res.signal,'SIGKILL')
        const db=openDb(path),file=new VaultFile(db)
        try{
          assert(!file.open&&file.created)
          await file.unlock(pass(action.startsWith('password')||action==='unlock'?2:1))
          if(!action.startsWith('create')){
            const rows=file.rows()
            assert.equal(rows.length,1)
            assert.equal(unseal(file.key(),rows[0].box,rows[0].meta).toString(),'sample')
          }
          file.lock()
          assert.equal(db.pragma('integrity_check',{simple:true}),'ok')
          console.log(action,'ok')
        }finally{db.close()}
      }
    }
  }finally{fs.rmSync(root,{recursive:true,force:true})}
}
await main()
