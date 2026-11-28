import { describe, it, expect, vi, afterEach } from 'vitest'
vi.mock('../notifications', () => ({ notifySessionChange: vi.fn(), notifyQuestion: vi.fn() }))
import i18n from '../i18n'
import { localizeServerError, type ServerErrorBody } from '../serverErrors'
import { deleteProject } from '../api'
import { useStore } from '../store'

/**
 * O servidor manda o texto em português e, nos erros que chegam à tela, um
 * código estável. A interface mostra a mensagem no idioma escolhido; sem
 * tradução para o código, mostra o texto, como antes.
 */
afterEach(async () => { await i18n.changeLanguage('pt-BR'); vi.restoreAllMocks() })

describe('localizeServerError', () => {
  it('traduz pelo código, com os parâmetros', async () => {
    await i18n.changeLanguage('en')
    expect(localizeServerError({ error: 'a pasta já existe: /x/app', code: 'folder_exists', params: { path: '/x/app' } }))
      .toBe('The folder already exists: /x/app')
    await i18n.changeLanguage('es')
    expect(localizeServerError({ error: 'x', code: 'session_already_active', params: { project: 'Vaexa' } }))
      .toBe('El terminal Vaexa ya tiene una sesión activa.')
  })

  it('sem tradução para o código, ou sem código, mostra o texto do servidor', async () => {
    await i18n.changeLanguage('en')
    expect(localizeServerError({ error: 'algo novo', code: 'codigo_que_nao_existe' })).toBe('algo novo')
    expect(localizeServerError({ error: 'mensagem antiga' })).toBe('mensagem antiga')
  })

  it('erro que já era um código (forbidden, "file too large") também é traduzido', async () => {
    await i18n.changeLanguage('en')
    expect(localizeServerError({ error: 'forbidden' })).toBe('Not allowed.')
    expect(localizeServerError({ error: 'file too large' })).toBe('File too large.')
  })
})

describe('⇄ com o destino segurado pelo desfazer', () => {
  // O mesmo código do destino ocupado; o servidor manda `context: 'undo'` e a tela
  // escolhe o texto próprio (handoff_target_busy_undo), nos três idiomas.
  it('traduz pelo contexto; sem ele, fica o texto do destino ocupado', async () => {
    const corpo = { error: 'o Claudinei está desfazendo…', code: 'handoff_target_busy', params: { context: 'undo' } }
    await i18n.changeLanguage('pt-BR')
    expect(localizeServerError(corpo)).toBe('O Claudinei está desfazendo arquivos nesta pasta ou voltando a conversa do motor de destino; tente de novo em alguns segundos.')
    await i18n.changeLanguage('en')
    expect(localizeServerError(corpo)).toBe('Claudinei is undoing files in this folder or rewinding the target engine\'s conversation; try again in a few seconds.')
    await i18n.changeLanguage('es')
    expect(localizeServerError(corpo)).toBe('Claudinei está deshaciendo archivos en esta carpeta o volviendo atrás la conversación del motor de destino; inténtalo de nuevo en unos segundos.')
    expect(localizeServerError({ error: 'x', code: 'handoff_target_busy', params: {} })).toBe('El motor de destino está ocupado; inténtalo de nuevo en un momento.')
  })
})

describe('erros da conversa em páginas e da busca', () => {
  // A barra de busca e o topo da lista mostram estes; sem tradução, ficariam em português.
  const corpos: ServerErrorBody[] = [
    { error: 'não foi possível ler o histórico da conversa', code: 'history_read_failed' },
    { error: 'a busca deve ter de 2 a 200 caracteres', code: 'invalid_query', params: { min: 2, max: 200 } },
    { error: 'before deve ser um inteiro não negativo', code: 'invalid_before' },
    { error: 'limit deve ser um inteiro de 1 a 500', code: 'invalid_limit', params: { max: 500 } },
  ]

  it('vêm no idioma da tela, com os limites', async () => {
    for (const lang of ['en', 'es', 'pt-BR']) {
      await i18n.changeLanguage(lang)
      for (const corpo of corpos) {
        const msg = localizeServerError(corpo)
        expect(i18n.exists(`serverErrors.${corpo.code!}`), `${lang}: ${corpo.code}`).toBe(true)
        if (lang !== 'pt-BR') expect(msg, `${lang}: ${corpo.code}`).not.toBe(corpo.error)
      }
    }
    await i18n.changeLanguage('en')
    expect(localizeServerError(corpos[1])).toBe('The search must be 2 to 200 characters long.')
    expect(localizeServerError(corpos[3])).toBe('limit must be a whole number from 1 to 500.')
  })
})

describe('onde a tela mostra os erros', () => {
  it('as chamadas da API lançam a mensagem no idioma da tela', async () => {
    await i18n.changeLanguage('en')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: 'não foi possível finalizar todas as sessões; o terminal não foi excluído', code: 'sessions_not_stopped', params: {}, sessions: [],
    }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
    await expect(deleteProject(1, { stopSessions: true })).rejects.toThrow("Couldn't end all sessions; the terminal was not deleted.")
  })

  it('o erro que chega pelo WebSocket entra na conversa no idioma da tela', async () => {
    await i18n.changeLanguage('en')
    useStore.setState({ chat: {}, sessions: {} })
    useStore.getState().applyWsMessage({ type: 'error', localId: 'l1', message: 'sessão l1 não está ativa', code: 'session_not_active', params: {} })
    const itens = useStore.getState().chat['l1'] ?? []
    expect(JSON.stringify(itens)).toContain('This session is not active.')
  })
})

describe('erros do ramificar', () => {
  // A volta da conversa ainda sem a primeira resposta: /side, /fork e ⇄ recusam.
  it('rewind_pending tem tradução nas três línguas', async () => {
    for (const lang of ['en', 'es', 'pt-BR']) {
      await i18n.changeLanguage(lang)
      expect(i18n.exists('serverErrors.rewind_pending'), lang).toBe(true)
    }
    await i18n.changeLanguage('pt-BR')
    expect(localizeServerError({ error: 'x', code: 'rewind_pending' })).toBe('Espere a primeira resposta depois de voltar a conversa')
    await i18n.changeLanguage('en')
    expect(localizeServerError({ error: 'x', code: 'rewind_pending' })).toBe('Wait for the first reply after rewinding the conversation')
  })
})

describe('erros do desfazer turno', () => {
  // Os códigos que server/src/undo/* e server/src/routes/undo.ts devolvem.
  const codes = [
    'undo_blocked', 'undo_unavailable', 'undo_changed', 'undo_bad_decision', 'undo_bad_request', 'undo_mixed_terminals',
    'undo_no_turns', 'undo_turn_not_found', 'undo_run_not_found', 'undo_interval_not_found', 'undo_not_redoable',
    'undo_already_redone', 'undo_path_not_in_turn', 'undo_snapshot_failed', 'undo_writing', 'snapshot_lost',
    'snapshot_check_failed', 'forbidden_path', 'redo_hidden_files', 'rewind_bad_request', 'rewind_busy', 'rewind_failed',
    'rewind_in_progress', 'rewind_turn_outside', 'rewind_turn_stuck', 'rewind_unavailable', 'no_session',
  ]
  const reasons = ['engine_unsupported', 'codex_mid_turn', 'claude_mid_turn', 'anchor_not_found', 'fork_pending', 'no_git', 'no_snapshot', 'snapshot_late', 'snapshot_lost', 'no_session', 'in_terminal']

  it('têm tradução nas três línguas, e os motivos da volta também', async () => {
    for (const lang of ['en', 'es', 'pt-BR']) {
      await i18n.changeLanguage(lang)
      for (const code of codes) expect(i18n.exists(`serverErrors.${code}`), `${lang}: ${code}`).toBe(true)
      for (const r of reasons) expect(i18n.exists(`undo.reason.${r}`), `${lang}: ${r}`).toBe(true)
    }
    await i18n.changeLanguage('pt-BR')
    expect(localizeServerError({ error: 'x', code: 'undo_writing' })).toBe('O Claudinei está desfazendo arquivos nesta pasta; tente de novo em alguns segundos.')
    expect(i18n.t('undo.reason.engine_unsupported', { engine: 'OpenCode' })).toBe('O OpenCode não deixa o Claudinei voltar a conversa.')
  })
})

describe('erros dos cartões de licença', () => {
  // Sem tradução, a tela mostrava o texto em português do servidor nos três idiomas.
  const casos: Array<[string, Record<'pt-BR' | 'en' | 'es', string>]> = [
    ['invalid_permission_answer', {
      'pt-BR': 'Resposta inválida ao pedido de licença.',
      en: 'Invalid answer to the permission request.',
      es: 'Respuesta inválida a la solicitud de permiso.',
    }],
    ['engine_no_permissions', {
      'pt-BR': 'Esta engine não pede licença por ferramenta.',
      en: "This engine doesn't ask permission per tool.",
      es: 'Este motor no pide permiso por herramienta.',
    }],
    ['permission_timeout_invalid', {
      'pt-BR': 'O prazo deve ser um número inteiro de 1 a 120 minutos.',
      en: 'The time limit must be a whole number from 1 to 120 minutes.',
      es: 'El plazo debe ser un número entero de 1 a 120 minutos.',
    }],
    ['permission_not_pending', {
      'pt-BR': 'Este pedido de licença já não está pendente.',
      en: 'This permission request is no longer pending.',
      es: 'Esta solicitud de permiso ya no está pendiente.',
    }],
  ]
  it.each(casos)('%s nos três idiomas', async (code, textos) => {
    for (const lang of ['pt-BR', 'en', 'es'] as const) {
      await i18n.changeLanguage(lang)
      expect(localizeServerError({ error: 'texto do servidor', code })).toBe(textos[lang])
    }
  })
})
