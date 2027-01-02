import { useEffect, useState } from 'react'

/**
 * Tela estreita (o mesmo limiar do @media do CSS).
 *
 * Existe por UM motivo: escolher o placeholder. O texto de desktop termina em
 * "(arraste ou cole arquivos)" — dica que no celular nem se aplica — e ele
 * quebra em duas linhas num campo estreito. Como o campo usa
 * `field-sizing: content`, quem manda na altura do campo VAZIO é o placeholder:
 * o resultado era uma caixa de duas linhas antes de digitar qualquer coisa.
 */
export function useTelaEstreita(): boolean {
  const mq = () => (typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 768px)') : undefined)
  const [estreita, setEstreita] = useState(() => !!mq()?.matches)
  useEffect(() => {
    const m = mq()
    if (!m?.addEventListener) return
    const onChange = () => setEstreita(m.matches)
    m.addEventListener('change', onChange)
    return () => m.removeEventListener('change', onChange)
  }, [])
  return estreita
}
