import type { View } from './columnModel'

/** O desenho de cada lugar, o mesmo no cabeçalho do chat e nas abas da coluna. */
const PATHS: Record<View | 'chat', React.ReactNode> = {
  chat: <path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z" />,
  progress: <><path d="m3 6 2 2 4-4" /><path d="M13 6h8" /><path d="m3 14 2 2 4-4" /><path d="M13 14h8" /><path d="M13 20h8" /></>,
  side: <><path d="M14 4H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2v3l3-3h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" /><path d="M19 9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2v3l-3-3h-4" /></>,
  browser: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /><path d="M7 6.5h.01" /><path d="M10 6.5h.01" /></>,
}
export function ViewIcon({ view, size = 15 }: { view: View | 'chat'; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[view]}</svg>
}
