import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { runningSubagents, type RunningSubagent } from '../subagents'
import { AssistantMarkdown } from './MessageBlock'
import type { ChatItem } from '../types'
import type { BackgroundTask } from '../../../shared/background-tasks'
import type { AgentAction, AgentProgress, StepStatus } from '../../../shared/subagent-progress'

const icons: Record<StepStatus, string> = { done: '✓', in_progress: '◐', blocked: '!', pending: '○', review: '◎' }
const noTasks: BackgroundTask[] = []
const noProgress: AgentProgress[] = []

function Activity({ entry }: { entry: AgentAction }) {
  const { t } = useTranslation()
  const kind =
    entry.name === 'Bash' || entry.name === 'shell'
      ? entry.category || 'shell'
      : entry.name === 'Read'
        ? 'read'
        : ['Write', 'MultiEdit', 'Edit'].includes(entry.name)
          ? 'edit'
          : ['Glob', 'Grep', 'WebSearch'].includes(entry.name)
            ? 'search'
            : undefined
  const title = entry.detail || (kind ? t(`chat.agentWork.${kind}`) : entry.name)
  return (
    <li className={`subagent__row is-${entry.state}`}>
      <span aria-hidden="true">{entry.state === 'failed' ? '!' : entry.state === 'finished' ? '✓' : '◐'}</span>
      <span>
        {entry.detail && kind && !entry.category && kind !== 'shell' && (
          <span className="subagent__verb">{t(`chat.agentWork.${kind}`)} · </span>
        )}
        {title}
      </span>
      <small>{t(`chat.agentWork.${entry.state}`)}</small>
    </li>
  )
}

function AgentDetail({ agent, id }: { agent: RunningSubagent; id: string }) {
  const { t } = useTranslation()
  const [instructions, setInstructions] = useState(false)
  const { steps, recent, summary, lastTool, toolCount } = agent.report
  const visible = recent.filter(
    (a) =>
      a.state === 'failed' ||
      !['TaskCreate', 'TaskUpdate', 'TodoWrite', 'update_plan', 'TaskList', 'TaskGet'].includes(a.name),
  )
  const now = steps.find((s) => s.status === 'blocked') ?? steps.find((s) => s.status === 'in_progress')
  const note = summary && summary !== agent.description && summary !== now?.name ? summary : ''
  const count = steps.filter((s) => s.status === 'done').length
  return (
    <section className="subagent__detail" id={id} aria-label={agent.description || t('chat.subagent')}>
      <div className="subagent__top">
        <strong>{agent.description || agent.type || t('chat.subagent')}</strong>
        {agent.type && agent.description && <span className="subagent__type">{agent.type}</span>}
      </div>
      {now && (
        <p className="subagent__now">
          <strong>{now.status === 'blocked' ? t('progress.status.blocked') : t('progress.now')}</strong> {now.name}
        </p>
      )}
      {note && <p className="subagent__note">{note}</p>}
      {steps.length > 0 && (
        <>
          <div className="subagent__heading">
            {t('progress.tasks')}
            <progress max={steps.length} value={count} aria-label={t('progress.tasks')} />
            {t('progress.count', { done: count, total: steps.length })}
          </div>
          <ul className="subagent__steps">
            {steps.map((step) => (
              <li className={`subagent__row is-${step.status}`} key={step.id}>
                <span aria-hidden="true">{icons[step.status]}</span>
                <span>{step.name}</span>
                <small>{t(`progress.status.${step.status}`)}</small>
              </li>
            ))}
          </ul>
        </>
      )}
      {(visible.length > 0 || !!toolCount) && (
        <div className="subagent__heading">
          {t('chat.agentWork.recent')}
          {!!toolCount && <span>{t('chat.agentWork.tools', { count: toolCount })}</span>}
        </div>
      )}
      {visible.length > 0 && (
        <ul className="subagent__activity">
          {visible.slice(0, 3).map((a) => (
            <Activity entry={a} key={a.id} />
          ))}
        </ul>
      )}
      {!visible.length && lastTool && (
        <p className="subagent__note">{t('chat.agentWork.lastTool', { name: lastTool })}</p>
      )}
      {!steps.length && !visible.length && !lastTool && !note && !toolCount && (
        <p className="subagent__note">{t('chat.subagentNoDetail')}</p>
      )}
      {agent.prompt && (
        <div className="subagent__instructions">
          <button type="button" aria-expanded={instructions} onClick={() => setInstructions(!instructions)}>
            <span aria-hidden="true">{instructions ? '▾' : '▸'}</span> {t('chat.subagentPrompt')}
          </button>
          {instructions && (
            <div className="subagent__prompt markdown">
              <AssistantMarkdown text={agent.prompt} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function RunningSubagents({
  items,
  backgroundTasks = noTasks,
  progress = noProgress,
  onStopTask,
}: {
  items: ChatItem[]
  backgroundTasks?: BackgroundTask[]
  progress?: AgentProgress[]
  onStopTask?: (taskId: string) => void
}) {
  const { t } = useTranslation()
  const [openId, setOpenId] = useState<string | null>(null)
  const id = useId()
  const running = useMemo(
    () => runningSubagents(items, backgroundTasks, progress),
    [items, backgroundTasks, progress],
  )
  if (!running.length) return null
  const selected = running.find((s) => s.id === openId || s.stopId === openId)
  return (
    <div className="subagents" data-testid="running-subagents">
      <div className="subagents__head">
        <span aria-hidden="true">⚡</span>
        {t('chat.subagentsRunning', { count: running.length })}
      </div>
      <div className="subagents__chips">
        {running.map((s) => {
          const open = s === selected
          const label = s.description || s.type || t('chat.subagent')
          const { steps, recent, summary } = s.report
          const now =
            steps.find((step) => step.status === 'blocked') ?? steps.find((step) => step.status === 'in_progress')
          const hint = now?.name || recent[0]?.detail || summary || s.report.lastTool
          const stopId = s.stopId
          return (
            <div key={stopId ?? s.id} className={`subagent${open ? ' open' : ''}`}>
              <button
                type="button"
                className="subagent__chip"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => setOpenId(open ? null : (stopId ?? s.id))}
              >
                <span className="subagent__spinner" aria-hidden="true" />
                <span className="subagent__label">{label}</span>
                {!!steps.length && (
                  <span className="subagent__count">
                    {steps.filter((step) => step.status === 'done').length}/{steps.length}
                  </span>
                )}
                {!open && hint && hint !== label && <span className="subagent__hint">{hint}</span>}
                <span aria-hidden="true">{open ? '▾' : '▸'}</span>
              </button>
              {onStopTask && stopId && (
                <button
                  type="button"
                  className="subagent__stop"
                  title={t('chat.stopSubagent', { name: label })}
                  aria-label={t('chat.stopSubagent', { name: label })}
                  onClick={() => onStopTask(stopId)}
                >
                  ✕
                </button>
              )}
            </div>
          )
        })}
      </div>
      {selected && <AgentDetail key={openId} agent={selected} id={id} />}
    </div>
  )
}
