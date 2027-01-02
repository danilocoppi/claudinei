import { parseIcon, useIconBody } from '../icons'

// O desenho de um emoji é cerca de um quarto mais largo que a letra: assim ele cabe inteiro na caixa.
const EMOJI_FIT = .8

/**
 * Desenha o ícone de um terminal, grupo ou setor — emoji ou qualquer um dos ~250
 * mil desenhos do acervo. Um lugar só: sem isto, cada tela que mostra `{p.icon}`
 * precisaria saber dos formatos, e um formato novo seria uma varredura.
 *
 * O miolo do SVG vem do servidor já com `currentColor`. Cor de marca (o azul do
 * Docker) é mais reconhecível, mas some no tema que por acaso tiver o mesmo fundo
 * — e o cartão do terminal já carrega a cor dele no trilho da esquerda.
 */
export function Icon({ value, size, className, box }: {
  value?: string | null; size?: number; className?: string
  /** O emoji ocupa a mesma caixa dos desenhos e das imagens, em vez do tamanho do texto em volta. */
  box?: boolean
}) {
  const parsed = parseIcon(value)
  const icon = useIconBody(parsed.kind === 'iconify' ? parsed.token : null)
  const brand = parsed.kind === 'iconify' && parsed.token.startsWith('devicon:')
  const cls = ['icon', className, brand && 'icon--brand'].filter(Boolean).join(' ')
  const px = size ?? 16

  if (parsed.kind === 'photo') {
    return <img className={cls} alt="" width={px} height={px} style={{borderRadius:'22%'}} src={`/api/icons/photo/${parsed.token}`} />
  }

  if (parsed.kind === 'emoji') {
    return <span className={cls} style={{ fontFamily: 'var(--emoji)', ...(box && { display: 'inline-grid', placeItems: 'center', width: px, height: px, lineHeight: 1, fontSize: px * EMOJI_FIT }) }}>{parsed.char}</span>
  }

  // Enquanto o desenho não chegou (ou o token não existe mais), o espaço é
  // reservado em vez de a linha "pular" quando ele aparecer.
  if (!icon) return <span className={cls} style={{ width: px, height: px, display: 'inline-block' }} />

  return (
    <svg className={cls} width={px} height={px} viewBox={`0 0 ${icon.width} ${icon.height}`}
         aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon.body }} />
  )
}
