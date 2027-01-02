import { chooseGesture, gesturePoses, type Gesture, type Pose } from '../faceGestures'
import { artwork, createPainter, type Artwork } from './art'
import { createMotion, step } from './motion'

interface Actor {
  node: HTMLElement
  x: number
  y: number
  size: number
  art: Artwork
  phase: number
}

interface Action {
  node: HTMLElement
  art: Artwork
  start: number
  name: Gesture
  poses: Pose[]
  direction: number
}

export function installSidebarCanvas(sidebar: HTMLElement, canvas: HTMLCanvasElement, fallback: () => void) {
  const context = canvas.getContext('2d')
  if (!context) {
    fallback()
    return
  }
  const ctx = context
  const scroll = sidebar.querySelector<HTMLElement>('.rail') ?? sidebar
  const motion = createMotion()
  let draw = createPainter(sidebar, motion)
  const styles = new Map<string, Artwork>()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let actors: Actor[] = []
  let active: Action | undefined, last: HTMLElement | undefined
  let timer: number | undefined,
    raf = 0
  let dirty = true,
    onscreen = false,
    disposed = false
  let width = 0,
    height = 0,
    left = 0,
    top = 0,
    ratio = 1
  let nextGesture = 0,
    quietUntil = 0
  // Ler `scrollTop` a cada passo obrigava a página a refazer o estilo antes da hora.
  let offset = 0
  let glance: { node: HTMLElement; direction: number; at: number } | undefined
  const pointers = new Set<number>()
  const observed = new Set<Element>()
  const canMove = () => !reduced.matches && document.documentElement.dataset.motion !== 'reduced'

  // Positions in scroll-content coordinates. Only layout changes read DOM
  // rectangles. Neither an animation tick nor a scroll remeasures the rows.
  function measure() {
    dirty = false
    // A translated overlay contributes to scrollHeight. Remove its previous
    // extent before layout, so filtering a long list clamps scrollTop again.
    if (scroll === sidebar && sidebar.scrollTop) canvas.style.transform = 'none'
    const box = sidebar.getBoundingClientRect(),
      view = scroll.getBoundingClientRect()
    const dy = (offset = scroll.scrollTop)
    top = scroll === sidebar ? 0 : view.top - box.top + sidebar.scrollTop
    height = scroll.clientHeight
    ratio = Math.min(window.devicePixelRatio || 1, 2)
    let min = Infinity,
      max = 0
    const list: Actor[] = []
    for (const node of sidebar.querySelectorAll<HTMLElement>('[data-canvas-face]')) {
      const rect = node.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const key = node.dataset.face + '/' + node.dataset.mascot
      let art = styles.get(key)
      if (!art) {
        art = artwork(node)
        styles.set(key, art)
      }
      const size = rect.width
      const x = rect.left - box.left + size / 2 + sidebar.scrollLeft
      const y = rect.top - view.top + size / 2 + dy
      min = Math.min(min, x - size)
      max = Math.max(max, x + size)
      list.push({ node, x, y, size, art, phase: -parseFloat(node.style.getPropertyValue('--phase')) || 0 })
    }
    actors = list.sort((a, b) => a.y - b.y)
    if (!actors.some((a) => a.node === last)) last = undefined
    left = actors.length ? Math.max(0, Math.floor(min)) : 0
    width = Math.max(0, Math.min(sidebar.clientWidth, Math.ceil(max)) - left)
    const w = Math.round(width * ratio),
      h = Math.round(height * ratio)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      canvas.style.width = width + 'px'
      canvas.style.height = height + 'px'
    }
    canvas.style.left = left + 'px'
    // Changes above the list can move a face without resizing the face itself.
    const targets = new Set<Element>([
      sidebar,
      scroll,
      ...sidebar.children,
      ...sidebar.querySelectorAll('.term-card, .term-group, .term-sector, .working-strip, .triage-section'),
    ])
    targets.delete(canvas)
    for (const old of observed)
      if (!targets.has(old)) {
        resize.unobserve(old)
        observed.delete(old)
      }
    for (const target of targets)
      if (!observed.has(target)) {
        resize.observe(target)
        observed.add(target)
      }
  }

  function visibleRows(offset: number) {
    let lo = 0,
      hi = actors.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (actors[mid].y < offset - 12) lo = mid + 1
      else hi = mid
    }
    let end = lo
    while (end < actors.length && actors[end].y <= offset + height + 12) end++
    return actors.slice(lo, end)
  }

  function schedule(now: number, single: boolean) {
    nextGesture = now + (single ? 4000 : 1800) + Math.random() * 1800
  }
  // One deadline per sidebar. Only idle, fully visible faces get playful scenes.
  const scenes = ['smile', 'wave', 'tea'] as const
  let nextScene = 0
  let previousScene: Gesture | undefined
  function spontaneous(rows: Actor[], offset: number, now: number) {
    const pool = rows.length > 1 ? rows.filter((a) => a.node !== last) : rows
    if (now >= nextScene) {
      const idle = rows.filter((a) => a.art.state === 'idle' && a.y - a.size / 2 >= offset &&
        a.y + a.size / 2 <= offset + height)
      if (idle.length) {
        const choices = scenes.filter((name) => name !== previousScene)
        const name = choices[Math.floor(Math.random() * choices.length)]
        const candidates = idle.length > 1 ? idle.filter((a) => a.node !== last) : idle
        play(candidates[Math.floor(Math.random() * candidates.length)], now, false, Math.random() < .5 ? 1 : -1, name)
        previousScene = name
        nextScene = now + 9000 + Math.random() * 11000
        return
      }
    }
    play(pool[Math.floor(Math.random() * pool.length)], now, false, Math.random() < .5 ? 1 : -1)
  }
  function play(a: Actor, now: number, greet: boolean, direction: number, name = chooseGesture(a.node, greet)) {
    glance = undefined
    last = a.node
    active = { node: a.node, art: a.art, start: now, direction, name, poses: gesturePoses(name) }
  }
  // When an idle neighbor jumps, the next idle face can glance over after
  // landing. No extra timers, and never interrupt a status or a direct greeting.
  function react(rows: Actor[], now: number) {
    const i = rows.findIndex((a) => a.node === active?.node && a.art === active.art)
    if (i < 0 || !active || active.art.state !== 'idle' || active.name !== 'hop') return
    const neighbor = rows[i + 1] ?? rows[i - 1]
    if (neighbor?.art.state !== 'idle' || Math.abs(neighbor.y - rows[i].y) > 100 || Math.random() > 0.5) return
    glance = { node: neighbor.node, direction: Math.sign(rows[i].y - neighbor.y), at: now }
  }
  function tick() {
    raf = 0
    if (disposed || !onscreen || document.hidden) return
    try {
      if (dirty) measure()
      const now = performance.now()
      const moving = canMove()
      const rows = visibleRows(offset)
      const y = top + (scroll === sidebar ? offset : 0)
      const transform = 'translateY(' + y + 'px)'
      if (canvas.style.transform !== transform) canvas.style.transform = transform
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      if (!rows.length || !width || !height) {
        active = undefined
        return
      }
      const index = active ? Math.floor((now - active.start) / step) : 0
      if (active && index >= active.poses.length) {
        if (moving) react(rows, now)
        active = undefined
      }
      if (active && (!moving || !rows.some((a) => a.node === active?.node && a.art === active.art))) active = undefined
      if (glance && (!moving || now - glance.at > 700)) glance = undefined
      if (!nextGesture) schedule(now, rows.length === 1)
      if (!nextScene) nextScene = now + 4000 + Math.random() * 5000
      if (moving && !active && now >= nextGesture && now >= quietUntil && !pointers.size) {
        if (!document.querySelector('.companions__choices')) {
          spontaneous(rows, offset, now)
        }
        schedule(now, rows.length === 1)
      }
      for (const a of rows) {
        const scale = (ratio * a.size) / 100
        ctx.setTransform(scale, 0, 0, scale, (a.x - left) * ratio, (a.y - offset) * ratio)
        const gesture = active?.node === a.node ? active : undefined
        let pose = gesture?.poses[Math.floor((now - gesture.start) / step)]
        if (glance?.node === a.node && a.art.state === 'idle') {
          const look = Math.sin((Math.PI * (now - glance.at)) / 700)
          pose = [0, 0, 0, 1, 0, glance.direction * look * 8, 1 + look * 0.12]
        }
        draw(ctx, a.art, moving ? Math.floor(now / step) * step + a.phase : 0, pose, gesture?.direction, gesture?.name)
      }
      if (moving) timer = window.setTimeout(queue, Math.max(1, step - (performance.now() % step)))
    } catch (err) {
      console.warn('Sidebar canvas unavailable', err)
      dispose()
      fallback()
    }
  }
  function stop() {
    window.clearTimeout(timer)
    cancelAnimationFrame(raf)
    raf = 0
  }
  function queue() {
    window.clearTimeout(timer)
    if (!disposed && !raf && onscreen && !document.hidden) raf = requestAnimationFrame(tick)
  }
  function layout() {
    dirty = true
    queue()
  }
  function reset() {
    active = glance = undefined
    nextGesture = nextScene = 0
    pointers.clear()
    stop()
    layout()
  }
  function interaction() {
    offset = scroll.scrollTop
    active = glance = undefined
    quietUntil = performance.now() + 180
    queue()
  }
  function pointerDown(e: PointerEvent) {
    pointers.add(e.pointerId)
    interaction()
  }
  function release(e: PointerEvent) {
    pointers.delete(e.pointerId)
    interaction()
  }
  function greet(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || e.buttons || !canMove() || pointers.size || !(e.target instanceof Element)) return
    const row = e.target.closest('.term-card,.rail-row')
    if (!row || (e.relatedTarget instanceof Node && row.contains(e.relatedTarget))) return
    const now = performance.now()
    if (now < quietUntil || !onscreen || document.hidden) return
    const node = row.querySelector('[data-canvas-face]')
    const actor = visibleRows(offset).find((a) => a.node === node)
    if (!actor) return
    const box = actor.node.getBoundingClientRect()
    play(actor, now, true, e.clientX < box.left + box.width / 2 ? -1 : 1)
    schedule(now, false)
    queue()
  }

  const resize = new ResizeObserver(layout)
  const visible = new IntersectionObserver((entries) => {
    onscreen = entries[entries.length - 1].isIntersecting
    reset()
  })
  const changes = new MutationObserver((records) => {
    if (records.some((r) => r.target !== canvas)) layout()
  })
  const theme = new MutationObserver(() => {
    styles.clear()
    draw = createPainter(sidebar, motion)
    reset()
  })
  const events = new AbortController()
  const options = { signal: events.signal, passive: true }
  visible.observe(scroll)
  changes.observe(sidebar, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'data-face', 'data-mascot', 'style', 'data-project'],
  })
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-motion', 'style', 'data-density'],
  })
  reduced.addEventListener('change', reset, options)
  window.addEventListener('resize', layout, options)
  window.addEventListener('blur', reset, options)
  document.addEventListener('visibilitychange', reset, options)
  document.addEventListener('pointerdown', pointerDown, { ...options, capture: true })
  document.addEventListener('pointercancel', release, { ...options, capture: true })
  document.addEventListener('pointerup', release, { ...options, capture: true })
  sidebar.addEventListener('pointerover', greet, options)
  sidebar.addEventListener('scroll', interaction, { ...options, capture: true })
  sidebar.addEventListener('wheel', interaction, options)
  canvas.addEventListener('contextlost', fallback, options)
  function dispose() {
    disposed = true
    stop()
    events.abort()
    changes.disconnect()
    theme.disconnect()
    visible.disconnect()
    resize.disconnect()
  }
  return dispose
}
