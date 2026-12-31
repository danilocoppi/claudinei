/** Nomes de terminais não são únicos. Só os homônimos precisam de id no texto. */
export function duplicateTerminalNames(projects: readonly { name: string }[]): Set<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const project of projects) {
    const key = project.name.toLowerCase()
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return duplicates
}

export type MentionTab = {name:string;tabId?:string}
// Escape só os delimitadores da aba. A referência curta continua idêntica.
export const terminalMention = (name: string, engine?: string, id?: number, tab?:MentionTab) =>
  `@[${name}]${id == null ? '' : ':' + id}${engine ? '#' + engine : ''}`
    + (engine && tab ? '[' + tab.name.replace(/[%[\]]/g,c=>encodeURIComponent(c)) + ']' + (tab.tabId ? ':'+tab.tabId : '') : '')

export function parseTerminalMention(text: string) {
  const suffix = /\](?::[0-9]+)?#[a-z0-9-]+\[([^\[\]]+)\](?::([a-f0-9-]+))?$/.exec(text)
  const base = suffix ? text.slice(0,text.lastIndexOf('[')) : text
  const match = /^@\[([\s\S]+)\](?::([0-9]+))?(?:#([a-z0-9-]+))?$/.exec(base)
  let tab: MentionTab|undefined
  if (suffix) {
    try {tab={name:decodeURIComponent(suffix[1]),tabId:suffix[2]}} catch {return null}
  }
  return match ? { name: match[1], id: match[2] ? Number(match[2]) : undefined, engine: match[3],...(tab && {tab}) } : null
}
