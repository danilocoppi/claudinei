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

export const terminalMention = (name: string, engine?: string, id?: number) =>
  `@[${name}]${id == null ? '' : ':' + id}${engine ? '#' + engine : ''}`

export function parseTerminalMention(text: string) {
  const match = /^@\[([\s\S]+)\](?::([0-9]+))?(?:#([a-z0-9-]+))?$/.exec(text)
  return match ? { name: match[1], id: match[2] ? Number(match[2]) : undefined, engine: match[3] } : null
}
