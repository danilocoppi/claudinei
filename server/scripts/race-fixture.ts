import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { IsolationInput } from '../src/race/isolation.js'

/** Só a suíte fixa e o fecho das dependências já instaladas do Vitest.
 * Sem npm install, cópia do checkout, configuração local ou acesso à rede. */
export function prepareRuntime(job:IsolationInput) {
  mkdirSync(join(job.recipe,'test'),{recursive:true})
  mkdirSync(job.solution)
  writeFileSync(join(job.recipe,'.hosts'),'127.0.0.1 localhost\n')
  writeFileSync(join(job.recipe,'.passwd'),`test:x:${process.getuid?.()}:${process.getgid?.()}::/tmp:/bin/sh\n`)
  mkdirSync(join(job.dependencies,'.bin'),{recursive:true})
  for(const file of ['package.json','test/context-budget.test.ts'])
    cpSync(file,join(job.recipe,file))
  cpSync('../shared/context-budget.ts',join(job.solution,'context-budget.ts'))
  const modules=realpathSync(resolve('../node_modules'))
  const visited=new Set<string>()
  function include(name:string) {
    if(visited.has(name)) return
    visited.add(name)
    if(!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)||name.includes('..')) throw Error(name)
    const dir=join(modules,name)
    if(!existsSync(join(dir,'package.json'))) return // Dependência aninhada ou opcional.
    if(realpathSync(dir)!==dir) throw Error('dependência externa: '+name)
    cpSync(dir,join(job.dependencies,name),{recursive:true,filter:p=>p===dir || !p.endsWith('/.bin')})
    const pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'))
    for (const dep of Object.keys({...pkg.dependencies,...pkg.optionalDependencies})) include(dep)
  }
  include('vitest')
  writeFileSync(join(job.dependencies,'.bin/vitest'),'#!/bin/sh\nexec /bin/node /work/node_modules/vitest/vitest.mjs "$@"\n',{mode:0o755})
}
