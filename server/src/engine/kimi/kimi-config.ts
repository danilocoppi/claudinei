import { spawnSync } from 'node:child_process'
import { readFileSync,statSync } from 'node:fs'
import { join } from 'node:path'
import { userKimiHome } from './kimi-home.js'

type Config={models:string[];defaultModel?:string;efforts?:Record<string,string>}
let cached:{key:string;data:Config}|undefined
export function resetConfig(){cached=undefined}

// TOML 1.0 (inclui chaves pontuadas e tabelas inline). Nada da seção
// providers, nem a mensagem de erro do leitor, volta ao servidor.
const parse=`
import json, sys, tomllib
c=tomllib.loads(sys.stdin.buffer.read().decode('utf8'))
m=c.get('models',{})
print(json.dumps(dict(models=['',*m.keys()],defaultModel=c.get('default_model'),
    efforts={k:v.get('default_effort') for k,v in m.items()})))
`
export function config():Config {
  try {
    const file=join(userKimiHome(),'config.toml')
    const st=statSync(file)
    const key=JSON.stringify([file,st.ino,st.mtimeMs,st.size])
    if(cached?.key===key)return cached.data
    if(st.size>1024*1024)return {models:['']}
    const input=readFileSync(file,'utf8')
    const result=spawnSync('/usr/bin/python3',['-I','-S','-c',parse],{input,env:{},timeout:1000,encoding:'utf8'})
    const data:Config=result.status===0?JSON.parse(result.stdout):{
      models:['',...Array.from(input.matchAll(/^\s*\[models\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\]/gm),m=>m[1]||m[2]||m[3])]}
    cached={key,data}
    return data
  } catch {return {models:['']}}
}
