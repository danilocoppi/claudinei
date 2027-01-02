import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { claudeModelName } from '../claudeModel'
import { ModelNotice } from '../components/ModelNotice'
import { SessionControls } from '../components/SessionControls'
import { useStore } from '../store'
import type { SessionInfo } from '../types'
import { WsContext } from '../wsContext'

const sess = (o: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', model: 'opus', engine: 'claude', ...o })
const gear = (o: Partial<SessionInfo>) => {
  render(<WsContext.Provider value={{ send: vi.fn() }}><SessionControls session={sess(o)} /></WsContext.Provider>)
  fireEvent.click(screen.getByTestId('session-controls-pill'))
}

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({})) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it.each([
  ['claude-opus-5-6', 'Opus 5.6'], ['claude-opus-4-8', 'Opus 4.8'], ['claude-haiku-5-5-20261001', 'Haiku 5.5'],
  ['claude-opus-5', 'Opus 5'], ['claude-opus-5-6[1m]', 'Opus 5.6'], ['meu/modelo', 'meu/modelo'],
])('%s aparece como %s', (id, name) => { expect(claudeModelName(id)).toBe(name) })

describe('aviso acima do campo', () => {
  it('diz o escolhido e o que respondeu, sem botão de dispensar', () => {
    render(<ModelNotice session={sess({ answeredModel: 'claude-opus-4-8', modelDiffers: true })} />)
    expect(screen.getByRole('status').textContent).toContain('Você escolheu Opus, mas a última resposta veio do Opus 4.8.')
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('não aparece quando o modelo é o escolhido', () => {
    const { container } = render(<ModelNotice session={sess({ answeredModel: 'claude-opus-5-6', modelDiffers: false })} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('engrenagem', () => {
  it('mostra quem respondeu de fato', () => {
    gear({ answeredModel: 'claude-opus-5-6', modelDiffers: false })
    expect(screen.getByTestId('answered-model').textContent).toBe('Última resposta: Opus 5.6')
    expect(screen.queryByTestId('model-differs-mark')).toBeNull()
  })
  it('acusa a diferença no botão e no painel', () => {
    gear({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
    expect(screen.getByTestId('model-differs-mark')).toBeTruthy()
    expect(screen.getByTestId('answered-model').textContent).toContain('Você escolheu Opus, mas a última resposta veio do Opus 4.8.')
  })
  it('sem resposta ainda, não afirma nada; nos outros motores, a linha não existe', () => {
    gear({ answeredModel: null, modelDiffers: false })
    expect(screen.getByTestId('answered-model').textContent).toBe('O modelo usado aparece aqui na próxima resposta.')
    cleanup()
    gear({ engine: 'codex' })
    expect(screen.queryByTestId('answered-model')).toBeNull()
  })
})

it('o store leva os dois campos do servidor à sessão, e um aviso sem eles não os apaga', () => {
  const status = (extra: object) => useStore.getState().applyWsMessage({ type: 'session_status', localId: 'm1', projectId: 1, status: 'working', engineSessionId: 'c', engine: 'claude', ...extra } as never)
  status({ model: 'opus', answeredModel: 'claude-opus-4-8', modelDiffers: true })
  status({})
  expect(useStore.getState().sessions.m1).toMatchObject({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
  status({ answeredModel: null, modelDiffers: false })
  expect(useStore.getState().sessions.m1).toMatchObject({ answeredModel: null, modelDiffers: false })
})
