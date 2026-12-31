import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { families, mascotFor, normalize } from '../appearance'
import { MascotPicker } from '../components/MascotPicker'
import { AgentFace } from '../components/AgentFace'
import { flattenLinks, type Link } from '../components/ConversationTree'
import { suggestedStage } from '../components/ExecutionProfiles'
import { TasksPanel } from '../components/TasksPanel'
import { Acceptance } from '../components/undo/Acceptance'
import * as api from '../api'

it('só envia a evidência da revisão ao salvar e recupera o critério', async () => {
  const initial = {
    version: 0,
    state: 'open',
    criterion: '',
    evidence: '',
    capture: '',
    attempts: [],
    measured: 0,
    priced: 0,
    parts: 1,
    reopened: 0,
  }
  const req = vi.spyOn(api, 'req').mockResolvedValue(initial)
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 8, close }))
  const canvas = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage: vi.fn() } as never)
  const url = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue('data:image/jpeg;base64,/9j/AAAA')
  try {
    const { container } = render(
      <Acceptance
        turn={{ id: 1, localId: 'a' } as never}
        turns={[]}
        objective="Ajustar. Pronto quando… couber na tela"
      />,
    )
    expect(req).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Critérios e aceite'))
    fireEvent.click(await screen.findByText('Usar pedido como critério'))
    expect(screen.getByText(/sem preço.*0\/1/i)).toBeTruthy()
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] },
    })
    await screen.findByRole('img')
    expect(close).toHaveBeenCalled()
    expect(req).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Aceitar entrega'))
    await waitFor(() => expect(req).toHaveBeenCalledTimes(2))
    expect(JSON.parse(String(req.mock.calls[1][1]?.body))).toMatchObject({
      state: 'accepted',
      criterion: 'couber na tela',
      capture: 'data:image/jpeg;base64,/9j/AAAA',
    })
  } finally {
    vi.unstubAllGlobals()
    canvas.mockRestore()
    url.mockRestore()
    req.mockRestore()
  }
})

it('mantém a escolha por projeto e ignora personagens desconhecidos', () => {
  expect(normalize({ theme: 'mare', mascot: 'reef' })).toMatchObject({ theme: 'mare', mascot: 'reef' })
  expect(normalize({ mascot: '__proto__' }).mascot).toBeUndefined()
  expect(mascotFor('reef', 4)).toBe(mascotFor('reef', 1))
  expect(mascotFor('whale', 5)).toBe('whale')
})

it('navegar por uma família não aplica a escolha', () => {
  const pick = vi.fn()
  render(<MascotPicker pick={pick} />)
  fireEvent.click(screen.getByText('Órbita'))
  expect(pick).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Saturno'))
  expect(pick).toHaveBeenCalledWith('saturn')
  fireEvent.click(screen.getByText(/Variar por projeto/))
  expect(pick).toHaveBeenCalledWith('orbit')
})

it('oferece sete formas estáveis e permite experimentar estados sem aplicar a escolha', () => {
  const pick = vi.fn()
  const { container } = render(<MascotPicker pick={pick} />)
  expect(normalize({ mascot: 'shapes' }).mascot).toBe('shapes')
  expect(new Set(Array.from({ length: 7 }, (_, i) => mascotFor('shapes', i))).size).toBe(7)
  expect(mascotFor('shapes', 1)).toBe(mascotFor('shapes', 8))
  expect(container.querySelectorAll('[data-shape]')).toHaveLength(7)
  fireEvent.change(screen.getByLabelText('Prévia'), { target: { value: 'working' } })
  expect(container.querySelectorAll('[data-shape][data-face="working"]')).toHaveLength(7)
  expect(pick).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Pingo'))
  expect(pick).toHaveBeenCalledWith('pip')
  fireEvent.click(screen.getByText(/Variar por projeto/))
  expect(pick).toHaveBeenCalledWith('shapes')
})

it('mantém o mesmo DOM dos rostos clássicos em todas as famílias', () => {
  const { container, rerender } = render(<AgentFace state="working" />)
  const count = container.querySelectorAll('*').length
  for (const mascot of Object.values(families).flat()) {
    rerender(<AgentFace state="working" mascot={mascot} />)
    expect(container.querySelectorAll('*')).toHaveLength(count)
    expect(container.querySelector('[data-small]')?.getAttribute('data-mascot')).toBe(mascot)
  }
})

it('sugere uma etapa localmente em três idiomas', () => {
  expect(suggestedStage('Arquitetura do novo sistema')).toBe('architecture')
  expect(suggestedStage('Review the patch')).toBe('review')
  expect(suggestedStage('Pruebas unitarias')).toBe('testing')
  expect(suggestedStage('Resuma')).toBe('quick')
  expect(suggestedStage('implemente')).toBe('development')
})

it('ordena a árvore e exibe cada nó uma vez mesmo em um ciclo', () => {
  const links = [
    { parent: 'a', child: 'b' },
    { parent: 'b', child: 'c' },
  ] as Link[]
  expect(flattenLinks(links, ['c', 'a']).map((r) => [r.id, r.depth])).toEqual([
    ['a', 0],
    ['b', 1],
    ['c', 2],
  ])
  expect(flattenLinks([...links, { parent: 'c', child: 'a' } as Link], [])).toHaveLength(3)
})

it('filtra o quadro e limita a comparação a duas tarefas', async () => {
  const tasks = ['completed', 'failed', 'queued'].map((status, id) => ({
    id: id + 1,
    status,
    description: 'Item ' + id,
    result: 'Resultado ' + id,
  }))
  const request = vi.spyOn(api, 'fetchTasks').mockResolvedValue(tasks as never)
  try {
    const { container } = render(<TasksPanel />)
    fireEvent.click(screen.getByText('Kanban'))
    await waitFor(() => expect(container.querySelector('[data-lane=failed]')?.textContent).toContain('Item 1'))
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    fireEvent.click(boxes[0])
    fireEvent.click(boxes[1])
    expect(boxes[2].disabled).toBe(true)
    expect(container.querySelectorAll('.pair section')).toHaveLength(2)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Item 1' } })
    expect(container.querySelectorAll('.task-lane input')).toHaveLength(1)
  } finally {
    request.mockRestore()
  }
})
