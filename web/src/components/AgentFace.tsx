import { useTranslation } from 'react-i18next'
import { isBackgroundOnly } from '../../../shared/background-tasks'
import { families } from '../appearance'
import type { SessionInfo } from '../types'
import { isTerminalProcessing, isWaitingForYou } from '../engineSession'

/**
 * O rosto do agente, na anatomia do design "Rostos de Agente".
 *
 * Uma anatomia só — corpo, olhos, sombra. O que muda é o COMPORTAMENTO: ritmo da
 * respiração, direção do olhar e os adereços que entram em cena. Cada estado tem
 * o seu gesto, e nunca dois competindo.
 *
 * Tudo — corpo, olhos, sombra e adereços — é proporcional a `--face`, então o mesmo
 * componente serve à lista de 30px e ao cartão de 104px sem duas versões para
 * manter em sincronia.
 */
export type FaceState = 'idle' | 'working' | 'attention' | 'waiting' | 'uploading' | 'sleeping' | 'terminal' | 'compacting'

/** A partir daqui o rosto cabe adereço com texto; abaixo, a tarja vira borrão. */
const POSTER = 56

/** Traduz a sessão em estado de rosto. Sem sessão, o agente dorme. */
export function faceStateOf(session: SessionInfo | undefined): FaceState {
  if (!session) return 'sleeping'
  // A vez é sua nos dois casos, mas o amarelo é RESERVADO a quem perguntou: o motor
  // parou e espera resposta — needs_attention e a pergunta pendente. O terminal
  // parado no prompt é o roxo — ele não perguntou nada, só chegou ao fim da linha.
  if (isWaitingForYou(session)) return session.status === 'needs_attention' || session.pendingQuestion || session.pendingPermissions?.length ? 'attention' : 'waiting'
  // Compactar é trabalho, mas de outro gesto: o rosto se espreme em vez de balançar.
  if (session.compactingSince) return 'compacting'
  if (session.status === 'working' || isBackgroundOnly(session)) return 'working'
  if (session.status === 'in_terminal') return isTerminalProcessing(session) ? 'working' : 'terminal'
  if (session.status === 'starting') return 'uploading'
  if (session.status === 'stopped' || session.status === 'dead') return 'sleeping'
  return 'idle'
}

/**
 * Os adereços que entram em cena por estado. Ficam FORA do corpo (o corpo é o
 * mesmo em todos), e é por eles que se distingue "subindo" de "ocioso" num relance.
 */
function Props({ state, size }: { state: FaceState; size: number }) {
  const { t } = useTranslation()
  switch (state) {
    case 'working':
      return (
        <>
          <span className="agent-face__ring" aria-hidden="true" />
          <span className="agent-face__sparks" aria-hidden="true"><i /><i /><i /></span>
        </>
      )
    case 'compacting':
      // Só o anel: o trabalho continua girando, mas sem faíscas — nada está sendo criado, está sendo espremido.
      return <span className="agent-face__ring" aria-hidden="true" />
    case 'attention':
      return (
        <>
          <span className="agent-face__glow" aria-hidden="true" />
          <span className="agent-face__halo" aria-hidden="true" />
          <span className="agent-face__halo" aria-hidden="true" />
          {size >= POSTER && <span className="agent-face__pill">{t('status.yourTurn')}</span>}
        </>
      )
    case 'waiting':
      return <span className="agent-face__dots" aria-hidden="true"><i /><i /><i /></span>
    case 'sleeping':
      return <span className="agent-face__zzz" aria-hidden="true"><i>z</i><i>z</i><i>z</i></span>
    case 'terminal':
      // Só o brilho vem por baixo; a janela vem DEPOIS do corpo (ver Cena).
      return <span className="agent-face__term-glow" aria-hidden="true" />
    default:
      return null
  }
}

/**
 * O que precisa ser pintado POR CIMA do corpo.
 *
 * A janela do terminal é o caso: no desenho o rosto espia POR TRÁS dela, e essa
 * ordem é o que faz a cena ter profundidade. Como o corpo é pintado na ordem do
 * documento, a janela tem que vir depois dele — não dá para resolver com
 * `z-index` sem inventar um contexto de empilhamento só para isto.
 *
 * As duas linhas de texto do desenho ("$ agente executar deploy") ficaram de fora:
 * lá elas vivem numa janela de 196px, e aqui a cena inteira cabe em 20. O que
 * sobrevive à escala é a silhueta — a janela, os três pontinhos e o cursor.
 */
function Cena({ state }: { state: FaceState }) {
  if (state !== 'terminal') return null
  return (
    <span className="agent-face__term" aria-hidden="true">
      <i className="agent-face__term-dot" />
      <i className="agent-face__term-dot" />
      <i className="agent-face__term-dot" />
      <i className="agent-face__term-caret" />
    </span>
  )
}

interface AgentFaceProps {
  canvas?: boolean
  state: FaceState
  mascot?: string
  projectId?: number
  size?: number
  title?: string
}

const shapes = new Set<string>(families.shapes)

export function AgentFace({ canvas, state, size = 20, title, mascot, projectId = 0 }: AgentFaceProps) {
  // Desencontra respirações e piscadas sem mudar a cadência nem sortear a cada render.
  const phase = (projectId * 37 % 103) * 50
  return (
    <span className="agent-face" data-canvas-face={canvas ? '' : undefined} data-project={projectId} data-face={state} data-mascot={mascot}
          data-shape={mascot && shapes.has(mascot) ? '' : undefined}
          data-small={mascot && size <= 24 ? '' : undefined} title={title}
          style={{ ['--face' as string]: `${size}px`, ['--phase' as string]: `${-phase}ms` }}>
      {!canvas && <>
        <span className="agent-face__shadow" aria-hidden="true" />
        <Props state={state} size={size} />
        {/* Camadas independentes para o gesto não disputar transform com o movimento de estado. */}
        <span className="agent-face__gesture">
          <span className="agent-face__body">
            {/* As setas ficam DENTRO do corpo, atravessando-o: é o único adereço que
                o design põe por dentro, e é o que dá o sentido de "subindo". */}
            {state === 'uploading' && (
              <span className="agent-face__arrows" aria-hidden="true"><i /><i /><i /></span>
            )}
            <span className="agent-face__eyes">
              <span className="agent-face__gaze">
                <i className="agent-face__eye" />
                <i className="agent-face__eye" />
              </span>
            </span>
          </span>
        </span>
        <Cena state={state} />
      </>}
    </span>
  )
}
