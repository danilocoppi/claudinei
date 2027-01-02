// Constrói somente a prova descartável de duas partidas. Não usa o empacotador,
// instalador, banco, serviço ou diretórios de configuração do produto.
import {build} from 'esbuild'
import {copyFileSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
const root=fileURLToPath(new URL('../../',import.meta.url))
const dir=mkdtempSync(join(tmpdir(),'workflow-single-'))
const env={HOME:dir,TMPDIR:dir,PATH:process.env.PATH,LANG:'C.UTF-8'}
const run=(bin,...args)=>execFileSync(bin,args,{env,cwd:dir,encoding:'utf8',timeout:25000,stdio:['ignore','pipe','pipe']})
try{
  symlinkSync(join(root,'node_modules'),join(dir,'node_modules'),'dir')
  await build({entryPoints:[join(root,'server/scripts/verify-code-single.ts')],outfile:join(dir,'test.cjs'),
    bundle:true,platform:'node',format:'cjs',target:'node24',external:['better-sqlite3'],
    banner:{js:"require=require('node:module').createRequire(process.execPath);"}})
  writeFileSync(join(dir,'sea.json'),JSON.stringify({main:'test.cjs',output:'blob',disableExperimentalSEAWarning:true}))
  run(process.execPath,'--experimental-sea-config','sea.json')
  const binary=join(dir,'test')
  copyFileSync(process.execPath,binary)
  const postject=createRequire(import.meta.url).resolve('postject').replace(/api\.js$/,'cli.js')
  run(process.execPath,postject,binary,'NODE_SEA_BLOB','blob','--sentinel-fuse','NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2')
  for(let i=0;i<2;i++)console.log(run(binary).trim().split('\n').at(-1))
}finally{rmSync(dir,{recursive:true,force:true})}
