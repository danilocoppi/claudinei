import { expect, it, vi } from 'vitest'

const actions = vi.hoisted(() => vi.fn())
vi.mock('zod', async importOriginal => {
  const module = await importOriginal<typeof import('zod')>()
  return { ...module, z: { ...module.z, discriminatedUnion(key: string, options: any[]) {
    if (key === 'action') for (const option of options) actions(option.shape.action.value)
    return module.z.discriminatedUnion(key, options as [any, ...any[]])
  } } }
})

it('registra as rotas sem montar os validadores de edição do cofre, orçamento e automação', async () => {
  await import('../src/local-vault.js')
  await import('../src/finance.js')
  await import('../src/workflows/routes.js')
  const {request} = await import('../src/workflows/plan.js')
  for (const name of ['previewReset', 'decide', 'draft', 'reviewCredential']) {
    expect(actions).not.toHaveBeenCalledWith(name)
  }
  expect(request.safeParse({ action: 'keep', days: 30 }).success).toBe(true)
  expect(actions).toHaveBeenCalledWith('reviewCredential')
  expect(request.safeParse({ action: 'keep', days: 0 }).success).toBe(false)
})
