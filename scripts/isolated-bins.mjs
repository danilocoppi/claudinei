import { join } from 'node:path'

// O roteiro substitui só os motores que simula. Os demais ficam ausentes,
// mesmo numa máquina que tenha uma CLI instalada em /usr/bin.
export function isolatedBins(home) {
  return Object.fromEntries(['CLAUDE','CODEX','KIMI','OPENCODE'].map(name =>
    ['CLAUDINEI_' + name + '_BIN', join(home, 'sem-cli', name.toLowerCase())]))
}
