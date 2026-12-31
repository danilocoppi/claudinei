import {it,expect,vi} from 'vitest'
import {join} from 'node:path'
import {mkdirSync,renameSync,rmSync,symlinkSync,existsSync} from 'node:fs'
import {makeRepo,runGit} from './helpers/git-repo.js'
import {comparison} from '../src/routes/conflicts.js'
import * as cmd from '../src/checkpoint/git.js'

const side=(root:string)=>({engine:'codex',projectId:1,localId:'a',root})
function pair(root:string,file:string,other=root){
  return {file:join(root,file),sides:[side(root),side(other)] as [ReturnType<typeof side>,ReturnType<typeof side>]}
}
it('usa o repositório do arquivo, nas duas ordens, e distingue um hífen de stdin',async()=>{
  const r=makeRepo()
  try{
    const sub=join(r.dir,'sub')
    mkdirSync(sub)
    const run=(...args:string[])=>runGit(sub,...args)
    run('init','-q')
    r.write('sub/-','antes\n')
    run('add','--','./-')
    run('-c','user.name=Teste','-c','user.email=teste@example.org','-c','commit.gpgsign=false','commit','-qm','início')
    r.write('sub/-','agora\n')
    const c=pair(r.dir,'sub/-',sub)
    for(let n=0;n<2;n++){
      expect((await comparison(c)).text).toContain('-antes\n+agora')
      c.sides.reverse()
    }
  }finally{r.cleanup()}
})
it('distingue pasta ausente, sem repositório e sem commit',async()=>{
  const r=makeRepo()
  try{
    const c=pair(r.dir,'x/y')
    await expect(comparison(c)).rejects.toThrow('missing_directory')
    mkdirSync(join(r.dir,'x'))
    rmSync(join(r.dir,'.git'),{recursive:true})
    await expect(comparison(c)).rejects.toThrow('no_repository')
    r.run('init','-q')
    await expect(comparison(c)).rejects.toThrow('no_commit')
  }finally{r.cleanup()}
})
it('recusa fora de qualquer raiz, .git, link trocado, excesso de tamanho e mudança durante o diff',async()=>{
  const r=makeRepo({'sub/x':'origem'})
  try{
    await expect(comparison(pair(r.dir,'.git/config'))).rejects.toThrow('outside')
    await expect(comparison(pair(r.dir,'sub/x',join(r.dir,'outro')))).rejects.toThrow('outside')
    r.write('enorme','z'.repeat(2097153))
    await expect(comparison(pair(r.dir,'enorme'))).rejects.toThrow()
    const c=pair(r.dir,'sub/x')
    const original=cmd.git
    const spy=vi.spyOn(cmd,'git').mockImplementation(async(cwd,args,opts)=>{
      const result=await original(cwd,args,opts)
      if(args.includes('diff')) r.write('sub/x','outra versão')
      return result
    })
    await expect(comparison(c)).rejects.toThrow('changed')
    spy.mockRestore()
    renameSync(join(r.dir,'sub'),join(r.dir,'dois'))
    symlinkSync('dois',join(r.dir,'sub'))
    await expect(comparison(c)).rejects.toThrow('changed')
  }finally{vi.restoreAllMocks();r.cleanup()}
})
it('compara arquivo novo, limita a prévia, inclui HEAD e não aciona integrações de diff',async()=>{
  const r=makeRepo({'x':'antes\n'})
  try{
    const c=pair(r.dir,'novo')
    r.write('novo','linha\n'.repeat(3000))
    const result=await comparison(c)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain('+linha')
    expect(result.text.trim().split('\n').length).toBeLessThanOrEqual(1200)
    const before=await comparison(pair(r.dir,'x'))
    r.run('commit','--allow-empty','-qm','outro')
    expect((await comparison(pair(r.dir,'x'))).version).not.toBe(before.version)
    r.write('x','editado\n')
    r.write('.gitattributes','x diff=example\n')
    r.run('config','diff.example.textconv','touch teste')
    r.run('config','diff.example.command','touch teste')
    const spy=vi.spyOn(cmd,'git')
    expect((await comparison(pair(r.dir,'x'))).text).toContain('+editado')
    expect(existsSync(join(r.dir,'teste'))).toBe(false)
    for(const [,args] of spy.mock.calls){
      expect(args).toEqual(expect.arrayContaining(['core.fsmonitor=false','core.hooksPath=/dev/null']))
      if(args.includes('diff'))expect(args).toEqual(expect.arrayContaining(['--no-ext-diff','--no-textconv']))
    }
  }finally{vi.restoreAllMocks();r.cleanup()}
})
