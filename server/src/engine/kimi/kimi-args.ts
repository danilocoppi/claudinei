/** Terminal interativo: `--auto` = totalmente autônomo (par do bypass das outras engines). */
export function buildTerminalArgs(resumeSessionId?: string | null): string[] {
  return resumeSessionId ? ['-r', resumeSessionId, '--auto'] : ['--auto']
}
