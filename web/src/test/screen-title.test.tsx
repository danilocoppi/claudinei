import { render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import '../i18n'
import { MobileTopbar } from '../components/MobileTopbar'

const src = join(__dirname, '..'), css = readFileSync(join(src, 'styles.css'), 'utf8')

describe('um título só no celular', () => {
  it('o da barra é título de verdade, no nível do que sai da página', () => {
    const bar = (level?: 1 | 2) => <MobileTopbar open={false} onToggle={() => {}} title="Uso de tokens" level={level} />
    const view = render(bar())
    expect(screen.getByRole('heading', { level: 2, name: 'Uso de tokens' })).toBeTruthy()
    view.rerender(bar(1))
    expect(screen.getByRole('heading', { level: 1, name: 'Uso de tokens' })).toBeTruthy()
  })
  it('o da página sai só no celular, e continua no Zen, que não tem barra', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 768px)'))
    expect(phone).toMatch(/\.app:not\(\.zen\) \.page-title \{ display: none; \}/)
    expect(css.slice(0, css.indexOf('@media (max-width: 768px)'))).not.toMatch(/\.page-title \{/)
  })
  // Toda tela cujo título a barra repete: uma nova precisa entrar aqui e marcar o dela.
  it.each(['UsagePage', 'BoardPanel', 'TasksPanel', 'RaceView', 'SchedulesView'])('%s marca o título que a barra repete', file => {
    expect(readFileSync(join(src, 'components', file + '.tsx'), 'utf8')).toMatch(/className="[^"]*\bpage-title\b/)
  })
})
