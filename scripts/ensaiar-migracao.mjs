// Node 24, Linux, bwrap e Python 3. node scripts/ensaiar-migracao.mjs BANCO
// [--conversas=PASTA_CLAUDE,PASTA_CODEX] [--guardar=DIRETÓRIO_NOVO] [--interromper] [--simular-sem-espaco]
// Saída 0 = conferido, 2 = anomalias, 1 = ensaio incompleto. Ordem das colunas
// de cada tabela: antes, nova, nova de novo, 499b9db. Nunca informe um destino
// compartilhado. A cópia retida contém dados privados mesmo após a neutralização.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname,'..')
const args = process.argv.slice(2)
const save = args.find(x=>x.startsWith('--guardar='))?.slice('--guardar='.length)
const logs = args.filter(x=>x.startsWith('--conversas='))
const roots = []
const out = {subidas:0, interrupcoes:0, divergencias:0, chamadas:0, tabelas:Object.create(null)}
const elapsed = start => Math.round(performance.now()-start)
const size = file => statSync(file,{throwIfNoEntry:false})?.size ?? 0
const env = {PATH:'/usr/bin:/bin', HOME:'/nonexistent', GIT_CONFIG_NOSYSTEM:'1'}
const box = ['--unshare-all','--die-with-parent','--new-session','--clearenv',
  '--ro-bind','/usr/lib','/usr/lib','--ro-bind','/usr/lib64','/usr/lib64',
  '--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
  '--proc','/proc','--dev','/dev','--tmpfs','/tmp']
function sandbox(args) {
  const result = spawnSync('/usr/bin/bwrap',[...box,...args],{env,encoding:'utf8',timeout:roots.length?1200000:180000,
    killSignal:'SIGKILL',maxBuffer:1024*1024})
  if(result.status!==0) throw Error()
  return result.stdout
}

// Uma origem WAL ativa exige também o índice compartilhado. Bind só de leitura
// até para os auxiliares. Um banco fechado abre immutable apenas sem WAL nem
// journal, com reconferência da identidade e da data após o backup.
function backup(file,dir) {
  const st = statSync(file,{bigint:true})
  const wal = existsSync(file+'-wal')
  if (!st.isFile() || !st.size || existsSync(file+'-journal')) throw Error()
  const mounts=[]
  for(const suffix of wal?['','-wal','-shm']:[''])
    mounts.push('--ro-bind',file+suffix,'/origem/db'+suffix)
  sandbox([...mounts,'--bind',dir,'/ensaio','--ro-bind','/usr/bin/python3','/usr/bin/python3',
    '/usr/bin/python3','-IS','-c',`
import sqlite3
src=sqlite3.connect("file:/origem/db?mode=ro${wal?'':'&immutable=1'}",uri=True)
src.execute("pragma query_only=on")
dst=sqlite3.connect("/ensaio/copia.db")
src.backup(dst, pages=1024)
dst.close()
src.close()`])
  const now=statSync(file,{bigint:true})
  if(st.ino!==now.ino || st.dev!==now.dev || (!wal && (existsSync(file+'-wal') ||
      existsSync(file+'-journal') || now.ctimeNs!==st.ctimeNs))) throw Error()
}

function run(dir,src,action) {
  const binds = ['--bind',dir,'/ensaio','--ro-bind',process.execPath,'/bin/node',
    '--ro-bind','/usr/bin/dash','/bin/sh','--ro-bind',join(import.meta.dirname,'migracao-worker.mjs'),'/app/worker.mjs']
  for(const part of ['shared','server/src','server/package.json','package.json'])
    binds.push('--ro-bind',join(src,part),'/app/'+part)
  for(const part of ['node_modules','server/node_modules'])
    binds.push('--ro-bind',realpathSync(join(root,part)),'/app/'+part)
  // Só as pastas de JSONL. Nunca montar a pasta de configuração ou de login.
  if (roots.length && src===root) {
    for (const path of roots) binds.push('--ro-bind',path,path)
    binds.push('--setenv','CLAUDE_CONFIG_DIR',dirname(roots[0]),'--setenv','CODEX_HOME',dirname(roots[1]))
  }
  const result=sandbox([...binds,'--chdir','/app','--setenv','HOME','/ensaio/home',
    '--setenv','PATH','/ensaio/bin:/bin','--setenv','CLAUDINEI_DB','/ensaio/copia.db',
    '--setenv','CLAUDINEI_PORT','9196','--setenv','CLAUDINEI_HOST','127.0.0.1',
    '--setenv','CLAUDINEI_PRICE_SOURCES','0',
    '--setenv','CLAUDINEI_HERMES_COMMAND','/ensaio/bin/hermes',
    '--setenv','NO_COLOR','1','/bin/node','--import','tsx','worker.mjs',action])
  return JSON.parse(result)
}

function rehearse() {
  if (!args[0] || args[0].startsWith('-') || args.slice(1).some(x=>
      !['--interromper','--simular-sem-espaco','--guardar='+save,...logs].includes(x))) throw Error()
  if(logs.length) {
    const paths=logs[0].slice('--conversas='.length).split(',')
    if(logs.length!==1 || paths.length!==2 || paths.some(p=>!p)) throw Error()
    for(const [i,name] of ['projects','sessions'].entries()) {
      const base=resolve(paths[i])
      const path=basename(base)===name ? base : join(base,name)
      if(realpathSync(path)!==path || !statSync(path).isDirectory() ||
          /^\/(app|ensaio|bin|dev|proc|usr|lib(?:64)?)(\/|$)/.test(path)) throw Error()
      roots.push(path)
    }
  }
  out.releituraEnsaiada=0
  const file=realpathSync(args[0])
  out.bytesOrigem=size(file)+size(file+'-wal')
  const fs=statfsSync(save?resolve(save,'..'):tmpdir())
  if(args.includes('--simular-sem-espaco') || fs.bavail*fs.bsize<out.bytesOrigem*7+128*1024*1024) {
    out.semEspaco=1
    throw Error()
  }
  // Nunca abrir nem apagar um destino preexistente, inclusive link ou a origem.
  const dir=save?resolve(save):mkdtempSync(join(tmpdir(),'ensaio-'))
  if(save) mkdirSync(dir,{mode:0o700})
  const old=join(dir,'anterior')
  try {
    const start=performance.now()
    backup(file,dir)
    out.backupMs=elapsed(start)
    for(const d of [old,join(dir,'home'),join(dir,'bin')]) mkdirSync(d,{mode:0o700})
    for(const cli of ['claude','codex','opencode','kimi','hermes'])
      writeFileSync(join(dir,'bin',cli),'#!/bin/sh\nprintf x >>/ensaio/chamadas\nexit 1\n',{mode:0o700})
    const input=execFileSync('git',['archive','499b9db8924c6c663499a4cbba56b7d8a6deec56',
      'server/src','server/package.json','shared','package.json'],{cwd:root,env,maxBuffer:32<<20,stdio:['ignore','pipe','ignore']})
    execFileSync('tar',['-xf','-'],{cwd:old,env,input,stdio:['pipe','ignore','ignore']})
    const before=run(dir,root,'preparar')
    const phases=[before]
    out.relatorio90AnteriorMs=run(dir,old,'relatorio').ms
    out.arquivosAlterados=0
    out.arquivosComTroca=0
    out.divergenciasOrigem=0
    out.divergenciasConsumo=0
    const {orfas,jsonInvalido,conversas,consumo}=before
    Object.assign(out,{orfas,jsonInvalido,conversas,consumo})
    if(args.includes('--interromper')) {
      let stopped=false
      try { run(dir,root,'interromper') } catch { stopped=true }
      if(!stopped || !size(join(dir,'interrompendo'))) throw Error()
      out.interrupcoes++
    }
    for(const [src,key] of [[root,'primeira'],[root,'segunda'],[old,'volta']]) {
      const start=performance.now()
      const boot=run(dir,src,'subir')
      out[key+'Ms']=boot.ms
      out[key+'ComIndiceMs']=elapsed(start)
      if(key==='primeira') {
        out.publicacaoMs=boot.publicacaoMs
        out.relatorio90NovoMs=run(dir,root,'relatorio').ms
      }
      out.subidas++
      const data=run(dir,root,'medir')
      phases.push(data)
      out.arquivosComparados=data.arquivosComparados
      out.arquivosAlterados=Math.max(out.arquivosAlterados,data.arquivosAlterados)
      out.arquivosComTroca=Math.max(out.arquivosComTroca,data.arquivosComTroca)
      out.correcaoClaude=data.correcaoClaude??0
      out.correcaoCopiasClaude=data.correcaoCopiasClaude??0
      out.correcaoCodex=data.correcaoCodex??0
      out.arquivosRelidos=data.arquivosRelidos
      out.releituraEnsaiada=Number(roots.length>0 && data.arquivosRelidos>0)
      out.divergenciasConsumo=Math.max(out.divergenciasConsumo,data.divergenciasConsumo)
      out.divergenciasOrigem=Math.max(out.divergenciasOrigem,data.divergenciasOrigem)
      if(data.digest!==before.digest || data.orfas!==orfas || data.jsonInvalido!==jsonInvalido ||
          data.divergenciasOrigem || data.divergenciasConsumo || (!data.arquivosAlterados && data.consumo!==consumo+out.correcaoClaude+out.correcaoCopiasClaude+out.correcaoCodex) || data.abasErradas || !data.migrado) out.divergencias++
    }
    const tables = new Set(phases.flatMap(x=>Object.keys(x.count)))
    for(const table of tables) {
      const totals=phases.map(x=>x.count[table]??0)
      out.tabelas[table]=totals
      if(totals[1]!==totals[2] && !(out.arquivosAlterados && /^usage_(v2_|portion)/.test(table))) out.divergencias++
    }
    out.leituraAntiga=run(dir,old,'leituraAntiga')
    out.integridadesConferidas=phases.length
    if(out.leituraAntiga.filas!==(before.count.operator_queue??0)) out.divergencias++
    out.abasExtrasInvisiveisNaVolta=phases[2].extras
    out.conversasExtrasInvisiveisNaVolta=phases[2].extrasThreads
    out.tabelasPreservadasSemLeituraAntiga=[...tables].filter(k=>!(k in before.count) && k in phases[3].count).length
    out.bytesCopiaAbas=readdirSync(dir).filter(n=>/^copia\.db\.tabs-v1-[a-f0-9-]{36}$/.test(n))
      .reduce((sum,n)=>sum+size(join(dir,n)),0)
    out.bytesDepois=size(join(dir,'copia.db'))
    out.chamadas=size(join(dir,'chamadas'))
    if(out.divergencias || orfas || jsonInvalido || out.chamadas) process.exitCode=2
  } finally {
    if(!save) rmSync(dir,{recursive:true,force:true})
    else rmSync(old,{recursive:true,force:true})
  }
}
process.umask(0o077)
try { rehearse() } catch { out.incompleto=1; process.exitCode=1 }
console.log(JSON.stringify(out))
