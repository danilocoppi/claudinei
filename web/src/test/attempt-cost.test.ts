import { it, expect } from 'vitest'
import { attemptCost, raceCost } from '../usage/attemptCost'

it('a mesma tarefa conta uma vez, zero explícito é preço, tentativas antigas são lacunas', () => {
  expect(attemptCost([{id:1,tokens:12,costUsd:0},{id:1,tokens:12,costUsd:0},{id:2,tokens:30},{id:3}]))
    .toMatchObject({ tokens:42, measured:2, usd:0, priced:1, parts:3 })
  expect(attemptCost([{id:1}])).toMatchObject({ tokens:null, usd:null })
})
it('Race já inclui as retomadas na pista, testes isolados entram uma vez', () => {
  expect(raceCost([{ tokens:60,costUsd:1,turns:[
    {mode:'resume',tokens:20,costUsd:.5},{mode:'test',tokens:5,costUsd:.1}] },{}] as any))
    .toMatchObject({ tokens:65, usd:1.1, parts:3, priced:2, measured:2 })
})
