import { chatKey } from '../tabScope'
import { paneArg } from '../pane'
import { columnOf } from '../browser/columnStore'
import { useStore } from '../store'
import { openSide, sendSide } from './api'
import { setOpenedSide, useSideStore, type SideView } from './sideStore'

/**
 * "À parte": a pergunta sobre o trecho selecionado vai para a conversa lateral
 * do terminal, sem passar pela principal. O menu da seleção usa `asideState`
 * para ligar ou desligar o item e `sendAside` para agir.
 */

/** `none`: o terminal não tem lateral; `idle`: tem, parada; `busy`: tem, trabalhando. */
export type AsideState = 'none' | 'idle' | 'busy'

export function asideState(view: SideView | undefined): AsideState {
  if (!view) return 'none'
  return view.info.status === 'working' ? 'busy' : 'idle'
}

/**
 * Manda `text` para a lateral do terminal (projeto + motor) e leva a coluna da
 * direita à aba Lateral. Sem lateral, abre uma com o texto como pergunta; com
 * ela parada, manda nela; com ela trabalhando, rejeita (o menu não deixa
 * chegar aqui). As falhas da rota saem como erro, para quem chamou mostrar.
 */
export async function sendAside(projectId: number, engine: string, text: string, pane?: string): Promise<void> {
  // A resposta pode chegar depois de o operador trocar de terminal.
  const localId = pane ?? useStore.getState().activeLocalId
  const stillHere = () => { const s = useStore.getState(); return s.activeLocalId === localId || s.beside === localId }
  const column = () => columnOf(localId).store.getState()
  const state = asideState(useSideStore.getState().sides[chatKey(projectId, engine, undefined, pane)])
  if (state === 'busy') throw Object.assign(new Error('A conversa lateral está trabalhando.'), { code: 'side_busy' })
  if (state === 'idle') {
    await sendSide(projectId, engine, text, ...paneArg(pane))
    if (stillHere()) column().selectView('side')
    return
  }
  try {
    setOpenedSide(await (pane ? openSide(projectId, engine, text, false, pane) : openSide(projectId, engine, text)))
  } catch (err) {
    // O store não tinha a lateral, mas o servidor tem (store atrasado: aberta
    // noutra aba ou durante uma queda do WebSocket). Nunca a substitui: a
    // pergunta vai para ela, que a leitura e o WebSocket trazem à coluna.
    if ((err as { code?: string }).code !== 'side_exists') throw err
    await sendSide(projectId, engine, text, ...paneArg(pane))
    if (stillHere()) column().selectView('side')
    return
  }
  // A lateral nasceu: `sideBorn` toma a coluna como o `/side` faz e lembra o que
  // havia antes, para o fechar da lateral voltar a ele. O `selectView` não
  // guardaria esse "antes", e o `sideBorn` que a coluna dispara ao ver a lateral
  // nova já a encontraria à vista, sem nada a fazer.
  if (stillHere()) column().sideBorn()
}
