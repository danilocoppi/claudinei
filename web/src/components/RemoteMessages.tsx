import {Evidence,evidence} from '../browser/Evidence'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { RemoteLine } from '../../../shared/remote'
import { isWebHref, localProtocol, normalizeHref } from '../../../shared/file-references'
import { remarkFileCitations, fileCitations } from '../chat/fileCitations'
import rehypeFilePaths from '../rehypeFilePaths'
import { MarkdownPre } from './MarkdownPre'

export interface Destination { type: 'web' | 'file'; value: string }

export const RemoteMessage = memo(function RemoteMessage({ role, text, dictated, open }: RemoteLine & {
  open: (link: Destination) => void
}) {
  const { t } = useTranslation()
  // Operator text and pasted commands should retain their literal formatting.
  if (role === 'user') return <article className="rc-user">
    {dictated && <small>{t('mic.dictated')}</small>}{evidence(text).plain}<Evidence text={text}/>
  </article>
  const citations = text.includes(':codex-') ? fileCitations(text).ranges : undefined
  function link(value: string, label: React.ReactNode, local = false) {
    const web = !local && /^https?:\/\//i.test(value)
    if (!value || (!local && !web && isWebHref(value))) return <>{label}</>
    const target: Destination = web ? { type: 'web', value } : { type: 'file', value: local ? value : normalizeHref(value) }
    return <button className="rc-link" type="button" onClick={() => open(target)}>{label || target.value}</button>
  }
  return <article className={'markdown rc-' + role}>
    <ReactMarkdown skipHtml
      remarkPlugins={citations?.size ? [remarkGfm, [remarkFileCitations, citations]] : [remarkGfm]}
      rehypePlugins={[rehypeFilePaths]}
      urlTransform={url => localProtocol.test(url) ? url : defaultUrlTransform(url)}
      components={{
        pre: MarkdownPre,
        a: ({ href, children, node }) => {
          const path = node?.properties['data-file']
          if (typeof path === 'string') return link(path, children, true)
          return link(href ?? '', children)
        },
        img: ({ src, alt }) => link(src ?? '', alt || src),
      }}>{text}</ReactMarkdown>
  </article>
})
