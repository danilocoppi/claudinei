// Runs inside an isolated page. All variants use the same 40-frame loop.
export async function mount({ engine, count, tracks, sidebar }) {
  const start = performance.now()
  const list = document.querySelector('.sidebar .term-card')
  let scroll = list
  while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement
  const cells = sidebar
    ? [...document.querySelectorAll('.sidebar .term-card__title .agent-face')]
    : Array.from({ length: count }, () => document.body.appendChild(document.createElement('div')))
  if (cells.length !== count || (sidebar && !scroll)) throw Error('Unexpected fixture: ' + cells.length)
  if (sidebar && !cells.every((c) => c.hasAttribute('data-shape'))) throw Error('Expected shapes in the sidebar')
  const live = new Set()
  const stats = (window.bench = { scroll, live, draws: 0 })
  const slots = cells.map((cell) => {
    if (sidebar && ['current','integrated'].includes(engine)) return cell
    const slot = document.createElement('div')
    slot.style.cssText = sidebar ? 'width:20px;height:20px;flex:none;position:relative' : 'width:24px;height:24px'
    cell.replaceWith(slot)
    return slot
  })
  const index = new Map(slots.map((slot, i) => [slot, i]))
  const controls = []
  const phase = (i) => (i * 13) % 40
  const isRive = ['canvas', 'webgl2'].includes(engine)
  const shared = isRive || engine === 'native'
  function interpolate(track, frame) {
    const b = Math.max(
      1,
      track.findIndex((p) => p[0] >= frame),
    )
    const from = track[b - 1],
      to = track[b]
    return from.map((n, k) => n + ((to[k] - n) * (frame - from[0])) / (to[0] - from[0]))
  }
  if (engine === 'css' || engine === 'svg') {
    const poses = tracks.map((track, group) =>
      Array.from({ length: 41 }, (_, frame) => {
        const v = interpolate(track, frame)
        const transform = group
          ? 'translateX(' + v[1] + 'px) scaleY(' + v[2] + ')'
          : 'translateY(' + (v[1] - 12) + 'px) rotate(' + v[2] + 'rad) scaleY(' + v[3] + ')'
        return { transform, easing: 'steps(1,end)' }
      }),
    )
    const html =
      engine === 'css'
        ? '<div style="width:24px;height:24px;display:grid;place-items:center"><div style="background:#2cb997;border-radius:50%;width:20px;height:18px;display:grid;place-items:center"><div style="display:flex;gap:4px">' +
          '<i style="width:3px;height:6px;border-radius:50%;background:white"></i>'.repeat(2) +
          '</div></div></div>'
        : '<svg width="24" height="24"><g style="transform-origin:12px 12px"><ellipse cx="12" cy="12" rx="10" ry="9" fill="#2cb997"/><g fill="white" style="transform-origin:12px 12px"><ellipse cx="8.5" cy="12" rx="1.5" ry="3"/><ellipse cx="15.5" cy="12" rx="1.5" ry="3"/></g></g></svg>'
    slots.forEach((slot, i) => {
      slot.innerHTML = html
      if (sidebar)
        slot.firstChild.style.cssText =
          'position:absolute;top:-2px;left:-2px;transform:scale(.833333);width:24px;height:24px;display:grid;place-items:center'
      const body = slot.firstChild.firstChild
      controls[i] = [body, body.lastChild].map((target, j) => {
        const anim = target.animate(poses[j], { duration: 2000, iterations: Infinity, delay: -50 * phase(i) })
        anim.pause()
        return anim
      })
    })
  }
  let paint = () => {}
  if (shared) {
    let rive, file
    if (isRive) {
      const { default: init } = await import('/runtime.mjs')
      rive = await init({ locateFile: () => '/rive.wasm' })
      file = await rive.load(new Uint8Array(await (await fetch('/face.riv')).arrayBuffer()))
    }
    const canvas = document.createElement('canvas')
    if (sidebar) {
      const view = scroll.getBoundingClientRect(),
        first = slots[0].getBoundingClientRect()
      canvas.width = 20
      canvas.height = scroll.clientHeight
      canvas.style.cssText =
        'position:fixed;pointer-events:none;z-index:10;top:' + view.top + 'px;left:' + first.left + 'px'
    } else {
      canvas.width = 24 * Math.min(20, count)
      canvas.height = 24 * Math.ceil(count / 20)
      canvas.style.cssText = 'position:absolute;top:0;left:0'
    }
    document.body.append(canvas)
    const renderer = isRive ? rive.makeRenderer(canvas, false) : canvas.getContext('2d')
    const poses = isRive ? null : Array.from({ length: 40 }, (_, frame) => tracks.map((t) => interpolate(t, frame)))
    function drawNative(ctx, frame) {
      const [[, y, angle, stretch], [, look, blink]] = poses[frame]
      ctx.translate(12, y)
      ctx.rotate(angle)
      ctx.scale(1, stretch)
      ctx.fillStyle = '#2cb997'
      ctx.beginPath()
      ctx.ellipse(0, 0, 10, 9, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = 'white'
      ctx.beginPath()
      ctx.ellipse(look - 3.5, 0, 1.5, 3 * blink, 0, 0, Math.PI * 2)
      ctx.moveTo(look + 5, 0)
      ctx.ellipse(look + 3.5, 0, 1.5, 3 * blink, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    const instances = slots.map((slot, i) => {
      const art = file?.defaultArtboard()
      const animation = art && new rive.LinearAnimationInstance(art.animationByIndex(0), art)
      const x = sidebar ? 0 : (i % 20) * 24
      const y = sidebar
        ? slot.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop
        : Math.floor(i / 20) * 24
      const size = sidebar ? 20 : 24
      const matrix = rive?.computeAlignment(
        rive.Fit.contain,
        rive.Alignment.center,
        { minX: x, minY: y, maxX: x + size, maxY: y + size },
        art.bounds,
      )
      return { art, animation, matrix, x, y }
    })
    let frame = -1,
      top = -1
    paint = () => {
      const next = Math.floor((performance.now() - start) / 50)
      const offset = scroll?.scrollTop || 0
      if (next === frame && top === offset) return
      if (next !== frame) stats.draws++
      top = offset
      frame = next
      if (isRive) renderer.clear()
      else renderer.clearRect(0, 0, canvas.width, canvas.height)
      for (const i of live) {
        const { art, animation, matrix, x, y } = instances[i]
        if (isRive) {
          animation.time = ((next + phase(i)) % 40) / 20
          animation.apply(1)
          art.advance(0)
          if (sidebar) matrix.ty = y - top
        }
        renderer.save()
        if (engine !== 'webgl2') {
          renderer.translate(x, y - top)
          if (sidebar) renderer.scale(20 / 24, 20 / 24)
        } else renderer.transform(matrix)
        if (isRive) art.draw(renderer)
        else drawNative(renderer, (next + phase(i)) % 40)
        renderer.restore()
      }
      if (isRive) {
        renderer.flush()
        rive.resolveAnimationFrame()
      }
    }
    // A single canvas in the fixed-width icon column. No groups or reorder
    // during the test. Include newly revealed rows on the very first paint.
    if (sidebar) {
      const first = instances[0].y
      const step = instances[1].y - first
      if (!instances.every(({ y }, i) => Math.abs(y - (first + i * step)) < 1))
        throw Error('Expected evenly spaced rows')
      const sync = () => {
        const offset = scroll.scrollTop - first
        const from = Math.max(0, Math.ceil((offset - 20) / step))
        const end = Math.min(count - 1, Math.floor((offset + scroll.clientHeight) / step))
        live.clear()
        for (let i = from; i <= end; i++) live.add(i)
        paint()
      }
      scroll.addEventListener('scroll', sync)
      sync()
    }
  }
  const show = (i, visible) => {
    if (visible) live.add(i)
    else live.delete(i)
    for (const a of controls[i] || []) visible ? a.play() : a.pause()
  }
  if (sidebar) {
    if (!shared) {
      const io = new IntersectionObserver(
        (changes) => {
          for (const e of changes) show(index.get(e.target), e.isIntersecting)
        },
        { root: scroll },
      )
      slots.forEach((slot) => io.observe(slot))
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  } else slots.forEach((_, i) => show(i, true))
  if (shared) {
    const tick = () => {
      paint()
      setTimeout(tick, Math.max(1, 50 - ((performance.now() - start) % 50)))
    }
    tick()
  }
  return performance.now() - start
}

export async function sample({ ms, move }) {
  const { scroll, live, draws } = window.bench
  const intervals = [],
    visible = [],
    long = []
  const observer = new PerformanceObserver((list) => long.push(...list.getEntries().map((e) => e.duration)))
  observer.observe({ type: 'longtask' })
  const extent = move ? scroll.scrollHeight - scroll.clientHeight : 0
  let last,
    start,
    peak = 0
  await new Promise((resolve) => {
    function tick(time) {
      if (last !== undefined) intervals.push(time - last)
      else start = time
      last = time
      visible.push(live.size)
      const progress = Math.min(1, (time - start) / ms)
      if (move) {
        scroll.scrollTop = extent * (1 - Math.abs(progress * 2 - 1))
        peak = Math.max(peak, scroll.scrollTop)
      }
      if (progress < 1) requestAnimationFrame(tick)
      else resolve()
    }
    requestAnimationFrame(tick)
  })
  observer.disconnect()
  const seconds = (last - start) / 1000
  const sorted = intervals.sort((a, b) => a - b)
  return {
    raf: intervals.length / seconds,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
    slow: (intervals.filter((v) => v > 25).length / intervals.length) * 100,
    long: long.length,
    peak,
    minLive: Math.min(...visible),
    maxLive: Math.max(...visible),
    drawHz: (window.bench.draws - draws) / seconds,
  }
}
