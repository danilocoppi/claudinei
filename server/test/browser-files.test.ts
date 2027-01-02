import {it,expect} from 'vitest'
import {mkdtempSync,writeFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {projectFile,saveDownload} from '../src/browser/files.js'
it('limita o projeto, recusa link externo e não sobrescreve ao baixar',()=>{
  const dir=mkdtempSync(join(tmpdir(),'browser-files-'))
  const root=mkdtempSync(join(dir,'project-'))
  writeFileSync(join(dir,'outside'),'x')
  symlinkSync(dir,join(root,'link'))
  expect(()=>projectFile(root,'link/outside')).toThrow()
  expect(()=>saveDownload(root,'link','name',Buffer.from('a'))).toThrow()
  saveDownload(root,'.','../a',Buffer.from('conteúdo'))
  expect(projectFile(root,'a').buffer.toString()).toBe('conteúdo')
  saveDownload(root,'.','a',Buffer.from('b'))
  expect(projectFile(root,'a').buffer.toString()).toBe('conteúdo')
  expect(projectFile(root,'a (2)').buffer.toString()).toBe('b')
})
it('renomeia instruções, configuração e scripts de construção em qualquer pasta',()=>{
  const root=mkdtempSync(join(tmpdir(),'browser-risk-'))
  for(const n of ['AgEnTs.md','CLAUDE.local.md','AGENTS.override.md','SKILL.md','mcp.json','cursorrules','windsurfrules','clinerules','opencode.json','settings.local.json','config.toml','hooks.json','conftest.py','CLAUDE.md','package.json','Makefile','.envrc','settings.json','config']){
    saveDownload(root,'.',n,Buffer.from('texto'))
    expect(()=>projectFile(root,n.replace(/^\./,''))).toThrow()
  }
})

import {quarantine,fileState,decide,offer} from '../src/browser/files.js'
import {vi} from 'vitest'
it('mostra a origem final, mantém quatro bilhetes e dispensa só o primeiro',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'browser-test-')),'a')
  writeFileSync(path,'abc')
  const page={url:()=> 'https://pagina.test/',context:()=>({browser:()=>({})})}
  const tab={page:()=>page,pushNotice:vi.fn()} as any
  const deleted=vi.fn()
  for(let i=0;i<5;i++)quarantine(tab,page as any,{
    url:()=> 'https://cdn.test/data?token=x',suggestedFilename:()=>i+'.csv',path:async()=>path,
    cancel:async()=>{},delete:async()=>deleted(i),
  } as any)
  await vi.waitFor(()=>expect(fileState(tab)).toMatchObject({origin:'https://cdn.test',external:true,count:4}))
  for(let i=0;i<4;i++){
    const state=fileState(tab)!
    expect(state).toMatchObject({name:i+'.csv',count:4-i})
    await decide(tab,'.',{ticket:state.id,action:'cancel'})
  }
  expect(fileState(tab)).toBeUndefined()
  await vi.waitFor(()=>expect(deleted).toHaveBeenCalledTimes(5))
})
it('conserva o tipo do aparelho e completa o tipo de arquivo do projeto',async()=>{
  const page={url:()=> 'https://pagina.test/',mainFrame:()=>1}
  const tab={page:()=>page,closedReason:()=>null} as any
  const sent=vi.fn()
  for(const [name,type] of Object.entries({'a.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','a.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','a.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation','a.md':'text/markdown','a.mov':'video/quicktime','a.gz':'application/gzip','a.custom':'image/png'})){
    await offer(tab,page as any,{element:()=>({ownerFrame:()=>1,getAttribute:()=>type}),isMultiple:()=>false,setFiles:sent} as any)
    await decide(tab,'.',{ticket:fileState(tab)!.id,action:'device'},[{name,buffer:Buffer.from('x'),...name.endsWith('custom')?{mimeType:type}:{}}])
    expect(sent.mock.calls.at(-1)?.[0][0].mimeType).toBe(type)
  }
})

it('preserva acentos e espaços ao baixar e reenviar sem permitir nomes de controle',()=>{
  const root=mkdtempSync(join(tmpdir(),'browser-nome-'))
  const raw='nota fiscal ç 日本.pdf'
  expect(saveDownload(root,'.','../'+raw,Buffer.from('1'))).toBe(raw)
  expect(projectFile(root,raw).name).toBe(raw)
  expect(saveDownload(root,'.',raw,Buffer.from('2'))).toBe('nota fiscal ç 日本 (2).pdf')
  expect(saveDownload(root,'.',' .AGENTS.md ',Buffer.from('3'))).toBe('download-AGENTS.md.txt')
  expect(saveDownload(root,'.','a\\b\u202ec\n.pdf',Buffer.from('4'))).not.toMatch(/[\\/\p{C}]/u)
})

it('conserva a extensão quando só há emoji antes do ponto',()=>{
  const root=mkdtempSync(join(tmpdir(),'browser-emoji-'))
  expect(saveDownload(root,'.','👍.txt',Buffer.from('ok'))).toBe('arquivo.txt')
  writeFileSync(join(root,'👍.txt'),'ok')
  expect(projectFile(root,'👍.txt').name).toBe('arquivo.txt')
})
