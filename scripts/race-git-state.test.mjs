import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {gitState} from './race-git-state.mjs'

test('a prova do Race detecta config, refs, stash, conteúdo e modo de hooks',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'race-git-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const env={HOME:cwd,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1'}
  const git=(_,args)=>execFileSync('git',args,{cwd,env})
  git(cwd,['init','-q'])
  git(cwd,['config','user.name','Teste'])
  git(cwd,['config','user.email','test@example.invalid'])
  git(cwd,['commit','-qm','início','--allow-empty'])
  let prior=gitState(cwd,git)
  const changed=k=>{
    const next=gitState(cwd,git)
    assert.notEqual(next[k],prior[k])
    prior=next
  }
  git(cwd,['config','race.prova','sim'])
  changed('config')
  git(cwd,['branch','outra'])
  changed('refs')
  writeFileSync(join(cwd,'item'),'exemplo')
  git(cwd,['stash','push','-u','-q'])
  changed('stash')
  const hook=join(cwd,'.git/hooks/pre-commit')
  writeFileSync(hook,'#!/bin/sh')
  changed('hooks')
  chmodSync(hook,0o755)
  changed('hooks')
  assert.deepEqual(gitState(cwd,git),prior)
})
