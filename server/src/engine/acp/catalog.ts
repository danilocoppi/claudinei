import { isAbsolute } from 'node:path'
import { resolveBin } from '../available.js'

export interface AcpProvider {
  id: string
  label: string
  command: string
  args: string[]
  icon: string
  env?: Record<string,string>
}

// Comandos locais do registro ACP. Nenhuma sondagem executa o instalador.
const presets: AcpProvider[] = [
  { id:'copilot', label:'GitHub Copilot', command:'copilot', args:['--acp'], icon:'◉' },
  { id:'antigravity', label:'Google Antigravity', command:'agy', args:['acp','--process-per-session'], icon:'△' },
  { id:'grok', label:'Grok Build', command:'grok', args:['agent','stdio'], icon:'∅' },
  { id:'kiro', label:'Kiro', command:'kiro-cli', args:['acp'], icon:'K' },
  { id:'pi', label:'Pi', command:'pi-acp', args:[], icon:'π' },
  { id:'muse', label:'Muse Code', command:'muse', args:['acp'], icon:'M', env:{MUSE_EXPERIMENTAL_ACP:'on'} },
  { id:'fx', label:'fx', command:'fx', args:['acp'], icon:'ƒ' },
  { id:'cursor', label:'Cursor', command:'cursor-agent', args:['acp'], icon:'↖' },
  { id:'gemini', label:'Gemini CLI', command:'gemini', args:['--acp'], icon:'✦' },
  { id:'qwen', label:'Qwen Code', command:'qwen', args:['--acp'], icon:'Q' },
  { id:'cline', label:'Cline', command:'cline', args:['--acp'], icon:'C' },
  { id:'goose', label:'Goose', command:'goose', args:['acp'], icon:'G' },
  { id:'vibe', label:'Mistral Vibe', command:'vibe-acp', args:[], icon:'V' },
]

// A configuração de execução é exclusiva do administrador do servidor.
// IDs em espaço próprio impedem substituir um motor ou uma conversa existente.
export function localProviders(json: string): AcpProvider[] {
  const list: unknown = JSON.parse(json)
  if (!Array.isArray(list) || list.length > 40) throw new Error('invalid_acp_list')
  const seen = new Set<string>()
  return list.map(row => {
    if (!row || typeof row.id !== 'string' || !/^acp-[a-z0-9][a-z0-9-]{0,27}$/.test(row.id)
      || seen.has(row.id) || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 60
      || typeof row.command !== 'string' || !isAbsolute(row.command) || row.command.includes('\0')
      || !Array.isArray(row.args) || row.args.length > 40
      || !row.args.every((arg:unknown) => typeof arg === 'string' && !arg.includes('\0') && arg.length <= 2048)
      || Object.keys(row).some(k=>!['id','label','command','args'].includes(k))) throw new Error('invalid_acp_provider')
    seen.add(row.id)
    return { id: row.id, label:row.label.trim(), command:row.command, args:row.args, icon:'◇' }
  })
}

function providers() {
  if (process.env.CLAUDINEI_ACP === '0') return []
  const json=process.env.CLAUDINEI_ACP_AGENTS
  if (!json) return presets
  try { return [...presets,...localProviders(json)] }
  catch { console.warn('CLAUDINEI_ACP_AGENTS inválido. Agentes personalizados desativados.'); return presets }
}
export const acpProviders=providers()

export function acpBin(provider:AcpProvider):string {
  if(provider.id==="pi")return ""
  const override = process.env['CLAUDINEI_'+provider.id.toUpperCase().replaceAll('-','_')+'_BIN']
  if (override !== undefined) return isAbsolute(override) ? override : ''
  if (provider.id==='antigravity' && !resolveBin(provider.command)) return 'antigravity'
  return provider.command
}

// A presença no PATH não identifica o agente. Nomes no registro são comparados
// por palavra inteira, inclusive quando a CLI acrescenta o nome do fabricante.
export function agentVersion(provider:AcpProvider, info:any):string {
  const version=info?.version
  const words=String(info?.name??'').toLowerCase().split(/[^a-z0-9]+/)
  const known=[provider.id,...(provider.id==='antigravity'?['agy']:[])]
  if(!info?.name||typeof version!=='string'||!/^\d+\.\d+(?:\.\d+)?(?:[-+][\w.+-]+)?$/.test(version)||
    (!provider.id.startsWith('acp-')&&!known.some(w=>words.includes(w))))
    throw new Error('Confira a identidade e a versão da CLI de '+provider.label+'.')
  return version
}
