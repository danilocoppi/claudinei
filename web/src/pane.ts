import { createContext, useContext } from 'react'

/**
 * A segunda conversa da tela dividida (o `localId` dela), para o que está dentro
 * desse lado: a coluna, os botões e os pedidos ao servidor são dela. Fora dali, vazio:
 * vale a conversa principal.
 */
export const PaneContext = createContext<string | undefined>(undefined)
export const usePane = () => useContext(PaneContext)
/** A conversa do lado como último argumento de um pedido ao servidor. Na principal, nenhum: o pedido resolve sozinho. */
export const paneArg = (pane?: string): [] | [string] => (pane ? [pane] : [])
