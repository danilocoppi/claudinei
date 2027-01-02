import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'

const okUpload = (name: string) =>
  new Response(JSON.stringify({ path: `/ups/${name}`, name }), { status: 201, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  // O campo agora começa no rascunho gravado (drafts.ts): sem limpar, o texto
  // de um caso pré-preenche o seguinte.
  localStorage.clear()
  useStore.setState({ chat: {}, sessions: {}, unread: {}, streaming: {}, historyLoadedFor: {} })
})
afterEach(() => cleanup())

const renderInput = (send = vi.fn()) => {
  render(<WsContext.Provider value={{ send }}><ChatInput localId="s1" disabled={false} /></WsContext.Provider>)
  return { send, textarea: screen.getByPlaceholderText(/Mensagem para o Claude/) as HTMLTextAreaElement }
}

describe('upload no ChatInput', () => {
  it('paste de arquivo insere token na posição do cursor', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okUpload('001-print.png'))
    const { textarea } = renderInput()
    fireEvent.change(textarea, { target: { value: 'olha isso  e me diz' } })
    textarea.setSelectionRange(10, 10) // depois de "olha isso "
    const file = new File(['x'], 'print.png', { type: 'image/png' })
    fireEvent.paste(textarea, { clipboardData: { files: [file] } })
    await vi.waitFor(() => expect(textarea.value).toBe('olha isso [📎 001-print.png] e me diz'))
    expect(spy).toHaveBeenCalledWith('/api/uploads', expect.objectContaining({ method: 'POST' }))
    spy.mockRestore()
  })

  it('send substitui o token pelo path real', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okUpload('002-log.txt'))
    const { send, textarea } = renderInput()
    const file = new File(['x'], 'log.txt', { type: 'text/plain' })
    fireEvent.paste(textarea, { clipboardData: { files: [file] } })
    await vi.waitFor(() => expect(textarea.value).toContain('[📎 002-log.txt]'))
    fireEvent.change(textarea, { target: { value: `analisa ${textarea.value} por favor` } })
    fireEvent.click(screen.getByText('Enviar'))
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: 'analisa /ups/002-log.txt por favor' })
    spy.mockRestore()
  })

  it('nome no formato novo do servidor (data-hora e sufixo hex) segue o mesmo caminho do token', async () => {
    const name = '20261120-090507-a3f1-log.txt'
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okUpload(name))
    const { send, textarea } = renderInput()
    fireEvent.paste(textarea, { clipboardData: { files: [new File(['x'], 'log.txt', { type: 'text/plain' })] } })
    await vi.waitFor(() => expect(textarea.value).toContain(`[📎 ${name}]`))
    fireEvent.click(screen.getByText('Enviar'))
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: `/ups/${name}` })
    spy.mockRestore()
  })

  it('token apagado pelo usuário não é substituído (anexo não vai)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okUpload('003-a.txt'))
    const { send, textarea } = renderInput()
    fireEvent.paste(textarea, { clipboardData: { files: [new File(['x'], 'a.txt')] } })
    await vi.waitFor(() => expect(textarea.value).toContain('[📎 003-a.txt]'))
    fireEvent.change(textarea, { target: { value: 'só texto, apaguei o anexo' } })
    fireEvent.click(screen.getByText('Enviar'))
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: 'só texto, apaguei o anexo' })
    spy.mockRestore()
  })

  it('drop de arquivo insere token', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okUpload('004-doc.pdf'))
    const { textarea } = renderInput()
    fireEvent.drop(textarea, { dataTransfer: { files: [new File(['x'], 'doc.pdf')] } })
    await vi.waitFor(() => expect(textarea.value).toContain('[📎 004-doc.pdf]'))
    spy.mockRestore()
  })

  it('erro de upload mostra aviso e não insere token', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'arquivo grande demais (máx. 100 MB)' }), { status: 413, headers: { 'Content-Type': 'application/json' } }),
    )
    const { textarea } = renderInput()
    fireEvent.paste(textarea, { clipboardData: { files: [new File(['x'], 'big.iso')] } })
    await vi.waitFor(() => expect(screen.getByText(/grande demais/)).toBeTruthy())
    expect(textarea.value).toBe('')
    spy.mockRestore()
  })
})

it('anexo concluído depois da troca só entra pelo caminho no rascunho de origem',async()=>{
  const {readDraft}=await import('../drafts')
  const session=(id:string)=>({localId:id,engine:'claude',tabId:id,status:'idle' as const,projectId:1,engineSessionId:null,updatedAt:'x'})
  useStore.setState({sessions:{a:session('a'),b:session('b')},activeLocalId:'a'})
  let finish!:()=>void
  const spy=vi.spyOn(globalThis,'fetch').mockReturnValue(new Promise(resolve=>{finish=()=>resolve(okUpload('exemplo.png'))}))
  const field=(id:string)=><ChatInput key={id} localId={id} disabled={false}/>
  const view=render(field('a'))
  const input=()=>screen.getByPlaceholderText(/Mensagem para o Claude/) as HTMLTextAreaElement
  fireEvent.paste(input(),{clipboardData:{files:[new File(['abc'],'x.png',{type:'image/png'})]}})
  useStore.setState({activeLocalId:'b'})
  view.rerender(field('b'))
  finish()
  await vi.waitFor(()=>expect(readDraft('a')).toBe('> /ups/exemplo.png'))
  expect(input().value).toBe('')
  expect(readDraft('b')).toBe('')
  spy.mockRestore()
})

it('desmontar o campo depois do upload preserva o caminho no rascunho remontado',async()=>{
  const spy=vi.spyOn(globalThis,'fetch').mockResolvedValue(okUpload('foto.png'))
  try{
    const {textarea}=renderInput()
    fireEvent.change(textarea,{target:{value:'olhe '}})
    fireEvent.paste(textarea,{clipboardData:{files:[new File(['abc'],'x.png',{type:'image/png'})]}})
    await vi.waitFor(()=>expect(textarea.value).toContain('[📎 foto.png]'))
    cleanup()
    expect(renderInput().textarea.value).toBe('olhe /ups/foto.png')
  }finally{spy.mockRestore()}
})

import {wrapEvidence,evidence} from '../browser/Evidence'
import {readDraft,saveDraft} from '../drafts'
it('conserva as quebras digitadas nos editores com mais de um cartão',()=>{
  const cards=[wrapEvidence('um'),wrapEvidence('dois')]
  for(const plain of ['','\n','texto\n','texto\n\n\n']){
    const text=evidence(cards.join('\n\n')).join(plain)
    expect(evidence(text)).toMatchObject({plain,cards})
  }
})
it.each(['','linha 1\n'])('anexo, quebra de linha e cartão usam o texto visível %j',async plain=>{
  const card=wrapEvidence('captura')
  saveDraft('s1',evidence(card).join(plain))
  const spy=vi.spyOn(globalThis,'fetch').mockResolvedValue(okUpload('extra.txt'))
  try{
    const {textarea}=renderInput()
    expect(textarea.value).toBe(plain)
    textarea.setSelectionRange(plain.length,plain.length)
    fireEvent.paste(textarea,{clipboardData:{files:[new File(['x'],'extra.txt')]}})
    await vi.waitFor(()=>expect(textarea.value).toContain('extra.txt'))
    expect(textarea.value).toBe(plain+'[📎 extra.txt]')
    expect(document.querySelectorAll('.browser-evidence')).toHaveLength(1)
    fireEvent.change(textarea,{target:{value:textarea.value+'\n'}})
    expect(textarea.value.endsWith('\n')).toBe(true)
    cleanup()
    expect(evidence(readDraft('s1'))).toMatchObject({plain:plain+'/ups/extra.txt\n',cards:[card]})
  }finally{spy.mockRestore()}
})
it('anexo tardio entra antes do cartão no rascunho original',async()=>{
  const card=wrapEvidence('imagem')
  saveDraft('s1',card)
  useStore.setState({sessions:{s1:{localId:'s1',engine:'claude',tabId:'s1',status:'idle',projectId:1,engineSessionId:null,updatedAt:'x'}}})
  let resolve!:(value:Response)=>void;const upload={promise:new Promise<Response>(r=>{resolve=r})}
  const spy=vi.spyOn(globalThis,'fetch').mockReturnValue(upload.promise)
  try{
    const {textarea}=renderInput()
    fireEvent.paste(textarea,{clipboardData:{files:[new File(['x'],'extra.txt')]}})
    cleanup()
    resolve(okUpload('extra.txt'))
    await vi.waitFor(()=>expect(readDraft('s1')).toContain('/ups/extra.txt'))
    expect(evidence(readDraft('s1'))).toMatchObject({plain:'> /ups/extra.txt',cards:[card]})
  }finally{spy.mockRestore()}
})
