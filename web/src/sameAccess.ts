import type {Me} from './api'

export function sameAccess(a:Me|null,b:Me|null) {
  if (!a || !b) return !a && !b
  if (a.id!==b.id || a.isAdmin!==b.isAdmin) return false
  const ids=new Set(a.projectIds)
  const other=new Set(b.projectIds)
  return ids.size===other.size && [...ids].every(id=>other.has(id))
}
