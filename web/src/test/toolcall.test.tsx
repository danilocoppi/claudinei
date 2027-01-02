import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ToolCallCard } from '../components/ToolCallCard'
import { DiffView } from '../components/DiffView'

describe('ToolCallCard', () => {
  it('mostra a falha mesmo com os detalhes recolhidos', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 'x', name: 'shell', input: {}, result: 'falhou o build', isError: true }} />)
    const row = screen.getByRole('button', { name: /Falha shell/, expanded: false })
    expect(screen.queryByText('falhou o build')).toBeNull()
    fireEvent.click(row)
    expect(screen.getByText('falhou o build')).toBeTruthy()
  })
  it('Bash: recolhido mostra comando resumido; expandido mostra output', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't1', name: 'Bash', input: { command: 'ls -la' }, result: 'total 0\narquivo.txt' }} />)
    expect(screen.getByText(/ls -la/)).toBeTruthy()
    expect(screen.queryByText(/arquivo.txt/)).toBeNull()
    fireEvent.click(screen.getByText(/Bash/))
    expect(screen.getByText(/arquivo.txt/)).toBeTruthy()
  })

  it('Edit expandido mostra diff', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't2', name: 'Edit',
      input: { file_path: '/x.ts', old_string: 'const a = 1', new_string: 'const a = 2' } }} />)
    fireEvent.click(screen.getByText(/Edit/))
    expect(screen.getByText('- const a = 1')).toBeTruthy()
    expect(screen.getByText('+ const a = 2')).toBeTruthy()
  })

  it('resultado pendente mostra spinner textual', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't3', name: 'Read', input: { file_path: '/y' } }} />)
    fireEvent.click(screen.getByText(/Read/))
    expect(screen.getByText(/executando/)).toBeTruthy()
  })

  it('MultiEdit expandido mostra um diff por edit', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't4', name: 'MultiEdit',
      input: { file_path: '/x.ts', edits: [
        { old_string: 'a1', new_string: 'b1' },
        { old_string: 'a2', new_string: 'b2' },
      ] } }} />)
    fireEvent.click(screen.getByText(/MultiEdit/))
    expect(screen.getByText('- a1')).toBeTruthy()
    expect(screen.getByText('+ b1')).toBeTruthy()
    expect(screen.getByText('- a2')).toBeTruthy()
    expect(screen.getByText('+ b2')).toBeTruthy()
  })

  it('Write não mostra linha vermelha espúria (oldText vazio)', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't5', name: 'Write',
      input: { file_path: '/y.txt', content: 'novo' } }} />)
    fireEvent.click(screen.getByText(/Write/))
    expect(screen.getByText('+ novo')).toBeTruthy()
    expect(screen.queryByText(/^- /)).toBeNull()
  })

  it('AskUserQuestion: recolhido resume pelos headers; expandido lista as perguntas e as respostas', () => {
    render(<ToolCallCard item={{ kind: 'tool_call', id: 't9', name: 'AskUserQuestion',
      input: { questions: [
        { question: 'Qual cor você prefere?', header: 'Cor', multiSelect: false, options: [{ label: 'Azul', description: '' }, { label: 'Verde', description: '' }] },
        { question: 'Quais frutas?', header: 'Frutas', multiSelect: true, options: [{ label: 'Maçã', description: '' }] },
      ] },
      result: 'Your questions have been answered: "Qual cor você prefere?"="Azul", "Quais frutas?"="Maçã". You can now continue with these answers in mind.' }} />)
    expect(screen.getByText('Cor, Frutas')).toBeTruthy()
    expect(screen.queryByText(/Azul \/ Verde/)).toBeNull()
    fireEvent.click(screen.getByText(/AskUserQuestion/))
    expect(screen.getByText('Qual cor você prefere?')).toBeTruthy()
    expect(screen.getByText(/Azul \/ Verde/)).toBeTruthy()
    expect(screen.getByText(/"Qual cor você prefere\?"="Azul"/)).toBeTruthy()
  })
})

describe('DiffView', () => {
  it('marca linhas removidas e adicionadas', () => {
    render(<DiffView oldText={'a\nb'} newText={'c'} />)
    expect(screen.getByText('- a')).toBeTruthy()
    expect(screen.getByText('- b')).toBeTruthy()
    expect(screen.getByText('+ c')).toBeTruthy()
  })
})

describe('botão de copiar (comando/resultado)', () => {
  const withClipboard = () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    return writeText
  }

  it('Bash expandido tem copiar no comando (copia SÓ o comando) e no resultado', async () => {
    const writeText = withClipboard()
    render(<ToolCallCard item={{ kind: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'npm test' }, result: 'tudo verde' }} />)
    fireEvent.click(screen.getByText(/Bash/))
    const buttons = document.querySelectorAll('.copy-btn')
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0]) // área do comando
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('npm test'))
    fireEvent.click(buttons[1]) // área do resultado
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('tudo verde'))
  })

  it('Edit expandido tem copiar do conteúdo NOVO do diff', async () => {
    const writeText = withClipboard()
    render(<ToolCallCard item={{ kind: 'tool_call', id: 'c2', name: 'Edit',
      input: { file_path: '/x.ts', old_string: 'a', new_string: 'b' }, result: 'ok' }} />)
    fireEvent.click(screen.getByText(/Edit/))
    const buttons = document.querySelectorAll('.copy-btn')
    fireEvent.click(buttons[0])
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('b'))
  })

  it('feedback visual: após copiar o botão marca copied', async () => {
    withClipboard()
    render(<ToolCallCard item={{ kind: 'tool_call', id: 'c3', name: 'Bash', input: { command: 'ls' }, result: 'x' }} />)
    fireEvent.click(screen.getByText(/Bash/))
    const btn = document.querySelector('.copy-btn')!
    fireEvent.click(btn)
    await vi.waitFor(() => expect(btn.className).toContain('copied'))
  })
})

describe('apresentação comum dos motores',()=>{
  it.each(['exec_command','shell','Bash'])('%s mostra a mesma ação e o comando',name=>{
    render(<ToolCallCard item={{kind:'tool_call',name,id:'a',input:{cmd:'printf ok'}}}/>)
    expect(screen.getByRole('button',{name:/Comando.*printf ok/})).toBeTruthy()
  })
  it('edição com campos em camelCase usa a diferença',()=>{
    render(<ToolCallCard item={{kind:'tool_call',name:'edit',id:'a',input:{filePath:'nota',oldString:'antes',newString:'depois'}}}/>)
    fireEvent.click(screen.getByRole('button',{name:/Alterar.*nota/}))
    expect(screen.getByText('+ depois')).toBeTruthy()
  })
  it('ferramenta desconhecida mostra campos, sem o objeto JSON',()=>{
    render(<ToolCallCard item={{kind:'tool_call',name:'Outra',id:'a',input:{alvo:{nome:'Página'}}}}/>)
    fireEvent.click(screen.getByRole('button'))
    expect(document.querySelector('pre')?.textContent).toBe('alvo · nome — Página')
  })
})

it('alteração recusada do Codex exibe o caminho, a falha e a proposta sem ficar em execução',()=>{
  render(<ToolCallCard item={{kind:'tool_call',id:'r',name:'file_change',input:{status:'declined',
    changes:[{path:'nota.md',kind:{type:'update'},diff:'- ontem\n+ hoje'}]}}}/>)
  fireEvent.click(screen.getByRole('button',{name:/Falha.*nota.md/}))
  expect(document.querySelector('pre')?.textContent).toBe('- ontem\n+ hoje')
  expect(screen.queryByText(/executando/)).toBeNull()
})

it('Ver tudo substitui o trecho omitido só quando solicitado',async()=>{
  const ref='b'.repeat(32)
  const left='a'.repeat(48000),right='b'.repeat(12000)
  const fetch=vi.fn(async(_url:string)=>new Response('tudo no meio'))
  vi.stubGlobal('fetch',fetch)
  try {
    render(<ToolCallCard currentLocalId="abc" item={{kind:'tool_call',id:'x',name:'Read',input:{},result:left+'[… trecho omitido · '+ref+' …]'+right}}/>)
    fireEvent.click(screen.getByText('Read'))
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Ver tudo'))
    expect(await screen.findByText(/atudo no meiob/)).toBeTruthy()
    expect(String(fetch.mock.calls[0]?.at(0))).toContain('/abc/history/content?ref='+ref)
  }finally{vi.unstubAllGlobals()}
})

import {useStore} from '../store'
it('view_image resolve no projeto só no clique e não abre imagem fora do escopo',async()=>{
  const fetch=vi.fn(async()=>new Response(JSON.stringify([{path:'a.png',kind:'image',exists:true,inScope:false}])))
  vi.stubGlobal('fetch',fetch)
  useStore.setState({sessions:{vis:{localId:'vis',engine:'codex',projectId:7,status:'idle',engineSessionId:'s',updatedAt:'x'}}})
  try{
    const {container}=render(<ToolCallCard currentLocalId="vis" item={{kind:'tool_call',id:'v',name:'view_image',input:{path:'a.png'},result:'a.png'}}/>)
    expect(fetch).not.toHaveBeenCalled()
    expect(container.querySelector('img')).toBeNull()
    const button=screen.getByRole('button',{name:'Abrir imagem'})
    fireEvent.click(button)
    await screen.findByRole('alert')
    expect(useStore.getState().fileViewer).toBeFalsy()
    fetch.mockResolvedValueOnce(new Response(JSON.stringify([{path:'a.png',kind:'image',exists:true,inScope:true}])))
    fireEvent.click(button)
    await vi.waitFor(()=>expect(useStore.getState().fileViewer).toEqual({path:'a.png',kind:'image',projectId:7}))
  }finally{vi.unstubAllGlobals();useStore.setState({sessions:{},fileViewer:null})}
})
