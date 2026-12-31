import {it,expect} from 'vitest'
import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

it('nenhuma comparação de acesso em src usa a identidade do objeto me',()=>{
  const violations:string[]=[]
  const user=String.raw`(?:\w+|useStore\.getState\(\))\.me\b`
  const byObject=new RegExp(`(?:${user}|\\bme)\\s*[!=]==?\\s*${user}(?![?.])|${user}\\s*[!=]==?\\s*me\\b(?![?.])`)
  for(const name of readdirSync('src',{recursive:true,encoding:'utf8'})){
    if(!/\.tsx?$/.test(name)||name.startsWith('test/'))continue
    if(byObject.test(readFileSync(join('src',name),'utf8')))violations.push(name)
  }
  expect(violations).toEqual([])
})
it('ignora ordem, nova leitura e nome, preserva diferença de conta, perfil e projetos',async()=>{
  const {sameAccess}=await import('../sameAccess')
  const me={id:1,isAdmin:false,projectIds:[1,2],setupRequired:false}
  expect(sameAccess(me,{...me,username:'nova leitura',projectIds:[2,1]})).toBe(true)
  for(const x of [null,{...me,id:2},{...me,isAdmin:true},{...me,projectIds:[1,3]}])expect(sameAccess(me,x)).toBe(false)
})
