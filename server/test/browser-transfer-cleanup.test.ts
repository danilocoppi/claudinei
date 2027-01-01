import {it,expect} from 'vitest'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,mkdtempSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrowserHost} from '../src/browser/host.js'
it('recolhe as duas pastas de uma instância morta e preserva a viva, links e nomes desconhecidos',async()=>{
  const root=mkdtempSync(join(tmpdir(),'browser-reap-'))
  const old=process.env.TMPDIR
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'])
  try{
    process.env.TMPDIR=root
    const orphan=['private','upload'].map(k=>mkdtempSync(join(root,'browser-'+k+'-'+child.pid+'-')))
    const live=mkdtempSync(join(root,'browser-private-'+process.pid+'-'))
    const legacy=mkdtempSync(join(root,'browser-upload-'))
    const link=join(root,'browser-upload-'+child.pid+'-abc123')
    symlinkSync(live,link)
    await createBrowserHost({log:()=>{}}).shutdown()
    expect(orphan.every(f=>existsSync(f))).toBe(true)
    const exit=once(child,'exit')
    child.kill('SIGKILL')
    await exit
    await createBrowserHost({log:()=>{}}).shutdown()
    expect(orphan.some(f=>existsSync(f))).toBe(false)
    expect([live,legacy,link].every(f=>existsSync(f))).toBe(true)
  }finally{
    if(!child.killed)child.kill()
    if(old===undefined)delete process.env.TMPDIR
    else process.env.TMPDIR=old
    rmSync(root,{force:true,recursive:true})
  }
})
