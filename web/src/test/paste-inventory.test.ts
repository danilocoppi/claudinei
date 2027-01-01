import ts from 'typescript'
import { expect, it } from 'vitest'

// A exceção identifica uma única ocorrência pelo arquivo, elemento e expressão
// de valor (ou ref). Se duplicar o campo ou mudar o vínculo, exige nova análise.
const exceptions = {
  'components/AccessHoursEditor input value.timeZone': 'Fuso horário administrativo',
  'components/ActionEditor input name': 'Nome do comando salvo pelo operador',
  'components/ActionEditor textarea text': 'Comando salvo pelo operador',
  'components/AuthScreen input username': 'Identificação de acesso',
  'components/AuthScreen input password': 'Senha de acesso',
  'components/AuthScreen input confirm': 'Confirmação da senha',
  'components/ChangePasswordModal input current': 'Senha atual',
  'components/ChangePasswordModal input next': 'Nova senha',
  'components/ChangePasswordModal input confirm': 'Confirmação da nova senha',
  'components/ConversationTree input filter': 'Filtro local da árvore',
  'components/TerminalSearch input query': 'Busca nos históricos autorizados, sem envio aos agentes',
  'components/FindBar input draft': 'Busca local na conversa',
  'components/ManageUsersModal input draft.username': 'Nome de usuário administrado',
  'components/ManageUsersModal input draft.password': 'Senha administrativa',
  'components/MentionMenu input busca': 'Filtro de menções local',
  'components/NewProjectModal input name': 'Nome de projeto',
  'components/NewProjectModal input folderName': 'Nome de pasta',
  'components/NewProjectModal input placeName': 'Identificação de local',
  'components/QuestionPanel input d.picked.includes(i)': 'Marcador de alternativa, radio ou checkbox',
  'components/QuestionPanel input writing': 'Marcador de outra resposta, radio ou checkbox',
  'components/ReauthBanner input code': 'Código de autenticação',
  'components/ParallelChat input query': 'Busca da segunda conversa, sem envio ao agente',
  'components/RemoteControl input query': 'Filtro local dos terminais',
  'components/RemoteControl input origin': 'Endereço de configuração remota',
  'components/SessionControls input stepsText': 'Limiares numéricos de contexto',
  'components/SettingsSearch input value': 'Busca local de configurações',
  'components/Sidebar input query': 'Filtro local dos projetos',
  'components/Sidebar input groupRename': 'Nome do grupo de projetos',
  'components/TabDialog input name': 'Nome de exibição da aba, não enviado como instrução ao agente',
  'components/TariffEditor input date': 'Data da consulta oficial',
  'components/PriceCandidates input from': 'Vigência futura da tarifa em UTC, sem envio para agentes',
  'components/TariffEditor input from': 'Início de vigência em UTC',
  'components/TasksPanel input filter': 'Filtro local de tarefas',
  'components/TerminalMenu input newGroupName': 'Nome do grupo de terminais',
  'components/TerminalMenu input newSectorName': 'Nome do setor',
  'components/VocabularyPreview textarea input': 'Prévia local do dicionário',
  'components/VoiceVocabulary input entry[name]': 'Configuração de termos de voz',
  'components/VoiceVocabulary input query': 'Filtro local do dicionário',
  'components/VpsSetup input host': 'Configuração do servidor remoto',
  'components/VpsSetup input domain': 'Domínio do acesso remoto',
  'components/VpsSetup textarea hostKey': 'Chave do acesso remoto',
  'components/Worktree input name': 'Nome de branch',
  'browser/BrowserColumn input addr ?? st?.url ?? \'\'': 'Navegação do operador',
  'browser/BrowserColumn input v': 'Diálogo da página visitada',
  'browser/NetworkPanel input query': 'Filtro local dos eventos de rede e console',
  'browser/BrowserFiles input path': 'Caminho relativo para troca de arquivo pelo operador, sem envio ao agente',
  'browser/BrowserScreen textarea keysRef': 'Teclado da página visitada',
}
const sources = import.meta.glob(['../**/*.{tsx,jsx}', '!../test/**'], { eager: true, query: '?raw', import: 'default' }) as Record<string, string>

function inspect(files: Record<string, string>) {
  const remaining = new Set<string>(Object.keys(exceptions))
  const gaps: string[] = [], fields: string[] = [], composerKeys: string[] = []
  for (const [path, source] of Object.entries(files)) {
    const name = path.slice(3).replace(/\.[jt]sx$/, '')
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    function visit(n: ts.Node) {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText()
        const attrs = new Map<string, string>()
        for (const a of n.attributes.properties) {
          if (!ts.isJsxAttribute(a)) continue
          const v = a.initializer
          attrs.set(a.name.getText(), !v ? 'true' : ts.isJsxExpression(v) ? v.expression?.getText() ?? '' :
            ts.isStringLiteral(v) ? v.text : v.getText())
        }
        if (tag === 'RemoteComposer') composerKeys.push(attrs.get('key') ?? '')
        const editable = attrs.has('contentEditable') && attrs.get('contentEditable') !== 'false'
        const raw = tag === 'textarea' || (tag === 'input' && !/^(file|checkbox|radio|time|number|range|color|hidden)$/.test(attrs.get('type') ?? ''))
        if (tag === 'ReviewedInput' || tag === 'ReviewedTextarea') fields.push(attrs.get('pasteField') ?? '')
        else if ((editable || raw) && attrs.get('data-paste-policy') !== 'private') {
          const field = [name, tag, attrs.get('value') ?? attrs.get('ref') ?? attrs.get('checked') ?? attrs.get('name')].join(' ')
          if (name === 'components/ReviewedField' && n.attributes.properties.some(a => ts.isJsxSpreadAttribute(a) && a.expression.getText() === 'handlers')) {
            fields.push(tag)
          } else if (field === 'components/ChatInput textarea voice.value' && attrs.get('onPaste')?.includes('pasteReview.inspect')) {
            fields.push('chat')
          } else if (editable || !remaining.delete(field)) gaps.push(field)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(file)
  }
  return { gaps, remaining: [...remaining], fields: fields.sort(), composerKeys }
}

it('toda entrada de texto no JSX tem proteção ou exceção individual documentada', () => {
  const result = inspect(sources)
  expect(result.gaps).toEqual([])
  expect(result.remaining).toEqual([])
  expect(result.fields).toEqual(('input textarea chat side racePrompt raceAnswer raceMessage question denial queueEdit queueAdd edit ' +
    'condition delegation delegation target flowTask flowName flowName flowCron flowTask flowTask flowName flowTask flowTask scheduleName scheduleTask scheduleCron brief brief criterion evidence adjustment decisions dossier remote remote files icons annotation annotation annotation annotation tariff guidance finance finance finance finance finance').split(' ').sort())
  expect(result.composerKeys).toEqual(["'composer:' + id"])
})

it('detecta campos novos mesmo em arquivos com exceções, tags pareadas e conteúdo editável', () => {
  expect(inspect({
    '../components/RemoteControl.tsx': '<input value={extra} />',
    '../components/SessionControls.tsx': '<input></input>',
    '../browser/Future.tsx': '<><textarea></textarea><div contentEditable /><span contentEditable={true}/></>',
  }).gaps).toHaveLength(5)
})
