import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '../types'
import { DiffView } from './DiffView'
import { CopyButton } from './CopyButton'
import { useFold } from '../chat/folds'

type ToolCallItem = Extract<ChatItem, { kind: 'tool_call' }>

function summarize(item: ToolCallItem): string {
  const input = (item.input ?? {}) as Record<string, unknown>
  // Pergunta ao operador: o resumo é o assunto de cada aba (header), não um comando.
  if (item.name === 'AskUserQuestion') {
    const qs = Array.isArray(input.questions) ? (input.questions as { header?: string; question?: string }[]) : []
    const s = qs.map((q) => q.header || q.question || '').filter(Boolean).join(', ')
    return s.length > 80 ? s.slice(0, 80) + '…' : s
  }
  const first = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.description ?? ''
  const s = String(first)
  return s.length > 80 ? s.slice(0, 80) + '…' : s
}

export function ToolCallCard({ item, currentLocalId }: { item: ToolCallItem; currentLocalId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useFold(currentLocalId, item.key, 'tool')
  const input = (item.input ?? {}) as Record<string, unknown>
  const result = useMemo(() => open ? item.result : undefined, [item, open])
  const isEdit = ['Edit', 'Write', 'MultiEdit'].includes(item.name)

  return (
    <div className="chat-activity">
      <button type="button" className="chat-activity__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        {item.isError && <strong className="chat-activity__error">{t('toolcall.failed')}</strong>}
        <strong className="chat-activity__tool" title={item.name}>{item.name}</strong>
        <span className="action-group__summary">{summarize(item)}</span>
      </button>
      {open && (
        <div style={{ padding: '0 12px 12px' }}>
          {item.name === 'Edit' && (
            <div className="copy-wrap">
              <DiffView oldText={String(input.old_string ?? '')} newText={String(input.new_string ?? '')} />
              <CopyButton text={String(input.new_string ?? '')} />
            </div>
          )}
          {item.name === 'Write' && (
            <div className="copy-wrap">
              <DiffView oldText="" newText={String(input.content ?? '')} />
              <CopyButton text={String(input.content ?? '')} />
            </div>
          )}
          {item.name === 'MultiEdit' &&
            ((input.edits as { old_string?: unknown; new_string?: unknown }[] | undefined) ?? []).map((e, i) => (
              <div className="copy-wrap" key={i}>
                <DiffView oldText={String(e.old_string ?? '')} newText={String(e.new_string ?? '')} />
                <CopyButton text={String(e.new_string ?? '')} />
              </div>
            ))}
          {item.name === 'AskUserQuestion' && Array.isArray(input.questions) && (
            <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 12.5 }}>
              {(input.questions as { question?: string; options?: { label?: string }[] }[]).map((q, i) => (
                <li key={i}>
                  <strong>{q.question}</strong>
                  {q.options?.length ? <span style={{ color: 'var(--text-dim)' }}> — {q.options.map((o) => o.label).join(' / ')}</span> : null}
                </li>
              ))}
            </ul>
          )}
          {!isEdit && item.name !== 'AskUserQuestion' && (
            <div className="copy-wrap">
              <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 200, background: 'rgba(0,0,0,.3)', padding: 8, borderRadius: 6 }}>
                {JSON.stringify(input, null, 2)}
              </pre>
              {/* Bash e afins: copia só o comando (o que se quer 99% das vezes); sem campo óbvio, copia o JSON. */}
              <CopyButton text={typeof input.command === 'string' ? input.command : JSON.stringify(input, null, 2)} />
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>{t('toolcall.result')}</div>
          {result === undefined ? (
            <div style={{ color: 'var(--text-dim)', fontStyle: 'italic' }}>{t('toolcall.running')}</div>
          ) : (
            <div className="copy-wrap">
              <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 300, background: 'rgba(0,0,0,.3)', padding: 8, borderRadius: 6 }}>
                {result}
              </pre>
              <CopyButton text={result} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
