import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync,existsSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const script=fileURLToPath(new URL('./verify-multi-tabs.mjs',import.meta.url))
function invoke(t,args){
  const dir=mkdtempSync(join(tmpdir(),'port-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  // Toda porta consultada parece ocupada. Nem um erro de escolha deve iniciar um servidor.
  writeFileSync(join(dir,'ss'),'#!/bin/sh\necho "$@" > "$TMPDIR/checked"\necho LISTEN\n',{mode:0o700})
  const {status,stderr}=spawnSync(process.execPath,[script,'finance',...args],{
    encoding:'utf8',env:{...process.env,TMPDIR:dir,HOME:dir,PATH:dir+':'+process.env.PATH},
  })
  assert.notEqual(status,0)
  const checked=join(dir,'checked')
  return {stderr,check:existsSync(checked)?readFileSync(checked,'utf8'):null}
}
test('usa a porta expressa nas duas formas e avisa antes de compilar',t=>{
  for(const args of [['--port=19461'],['--port','19461']]){
    const r=invoke(t,args)
    assert.match(r.check??'',/:19461\b/)
    assert.match(r.stderr,/19461.*ocupada/)
  }
})
test('porta reservada, repetida ou inválida nem chega à verificação de uso',t=>{
  for(const args of [['--port=9105'],['--port','09105'],['--port=abc'],['--port'],['--port=0'],['--port=65536'],['--port=19461','--port=19462']]){
    const r=invoke(t,args)
    assert.equal(r.check,null)
    assert.match(r.stderr,/porta/i)
  }
})
