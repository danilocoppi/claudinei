/** One short gesture at a time. The underlying CSS (breathing, blinking,
 * progress, etc.) keeps its phase. Canvas and native playback share these poses. */
export type Pose = [frame: number, tilt: number, lift: number, stretch: number, lookX: number, lookY: number, open: number]
const rest = (frame: number): Pose => [frame, 0, 0, 1, 0, 0, 1]
const gestures = {
  peek: [rest(0), [3, 0, 0, 1, 11, -4, 1], [7, 13, 2, 1.03, 12, -7, 1.1],
    [14, 13, 2, 1.03, 12, -7, 1.1], [17, 8, 0, 1, -5, 0, .85], [21, -3, 0, 1, -5, 0, 1], rest(25)],
  hop: [rest(0), [4, -4, -6, .86, 0, 4, .35], [7, 2, 10, 1.09, 0, -5, 1.1],
    [10, 9, 19, 1, 5, -6, 1], [14, 3, -4, .89, 0, 3, .5], [17, -2, 3, 1.03, 0, 0, 1], rest(21)],
  stretch: [rest(0), [6, 0, -4, .91, 0, 4, .4], [14, -9, 8, 1.13, 0, -8, .18],
    [20, -9, 8, 1.13, 0, -8, .18], [25, 3, -2, .96, 0, 0, 1.15], rest(30)],
  nod: [rest(0), [4, 0, -4, .91, 0, 8, .2], [8, 0, 3, 1.03, 0, -1, 1],
    [11, 0, -3, .94, 0, 6, .45], rest(16)],
  sway: [rest(0), [5, -14, 1, 1, -9, 1, 1], [9, -14, 1, 1, 7, 1, .7],
    [15, 14, 1, 1, 9, 1, 1], [19, 14, 1, 1, 9, 1, 1], rest(25)],
  scan: [rest(0), [3, -2, 0, 1, -10, -4, 1], [9, -2, 0, 1, -10, -4, 1],
    [12, 3, 1, 1, 10, 3, 1], [19, 3, 1, 1, 10, 3, 1], rest(23)],
  smile: [rest(0), [4, 0, -3, .94, 0, 0, .5], [8, 7, 5, 1.05, 0, -4, .95],
    [14, 5, 2, 1, 0, -4, 1], [22, -4, 4, 1.02, 0, -4, 1], rest(30)],
  wave: [rest(0), [5, -7, 3, 1.04, 3, -3, 1], [10, -10, 4, 1.02, 3, -3, .95],
    [16, -4, 2, 1, 3, -3, 1], [23, -10, 5, 1.03, 3, -3, .95], [28, -5, 1, 1, 3, -3, 1], rest(35)],
  tea: [rest(0), [6, 6, -1, .97, 7, 5, 1], [13, 3, 2, 1, 3, 2, 1],
    [19, -4, 3, 1.02, 0, -2, .85], [29, -6, 4, 1.02, 0, -2, .85],
    [35, 1, -3, .94, 0, 1, .7], [40, 3, 3, 1.03, 0, -3, 1], rest(47)],
  dream: [rest(0), [9, -7, -2, .95, 0, 0, 1], [13, -4, 0, 1, 0, 0, 1],
    [17, -7, -2, .95, 0, 0, 1], rest(31)],
} satisfies Record<string, Pose[]>
export type Gesture = keyof typeof gestures
const favorite: Record<string, Gesture> = {
  pip: 'hop', puff: 'nod', dune: 'stretch', loop: 'scan', drop: 'peek', bloom: 'sway', kite: 'hop',
}
const idle: Gesture[] = ['peek', 'hop', 'stretch', 'nod', 'sway', 'scan']

export function chooseGesture(face: HTMLElement, greet: boolean): Gesture {
  switch (face.dataset.face) {
    case 'sleeping': return 'dream'
    case 'attention': return 'nod'
    case 'terminal': case 'working': case 'compacting': return 'scan'
    case 'waiting': return greet ? 'nod' : 'peek'
    case 'uploading': return 'nod'
  }
  const signature = favorite[face.dataset.mascot ?? ''] ?? idle[Number(face.dataset.project) % idle.length]
  if (signature && (greet || Math.random() < .55)) return signature
  return greet ? 'peek' : idle[Math.floor(Math.random() * idle.length)]
}

// Interpolate the small pose tables once. Percentages work at every face size.
const poseCache = new Map<Gesture, Pose[]>()
export function gesturePoses(name: Gesture): Pose[] {
  const cached = poseCache.get(name)
  if (cached) return cached
  const poses = gestures[name]
  const track: Pose[] = []
  for (let i = 1; i < poses.length; i++) {
    const from = poses[i - 1], to = poses[i]
    for (let f = from[0]; f < to[0]; f++) {
      const t = (f - from[0]) / (to[0] - from[0])
      const ease = t * t * (3 - 2 * t)
      const value = (k: number) => +(from[k] + (to[k] - from[k]) * ease).toFixed(3)
      track.push([f, value(1), value(2), value(3), value(4), value(5), value(6)])
    }
  }
  track.push(rest(track.length))
  poseCache.set(name, track)
  return track
}

function frames(name: Gesture, direction: number) {
  const body: Keyframe[] = [], eyes: Keyframe[] = []
  for (const [, tilt, lift, stretch, x, y, open] of gesturePoses(name)) {
    body.push({ transform: `translateY(${-lift}%) rotate(${direction * tilt}deg) scale(${2 - stretch},${stretch})`, easing: 'steps(1, end)' })
    eyes.push({ transform: `translate(${direction * x}%, ${y}%) scaleY(${open})`, easing: 'steps(1, end)' })
  }
  return { body, eyes }
}

export function faceGestures(doc: Document, fps: number) {
  const cache = new Map<string, ReturnType<typeof frames>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let visible: HTMLElement[] = []
  let active: HTMLElement | undefined
  let state: string | undefined
  let animations: Animation[] = []
  let last: HTMLElement | undefined
  const cancel = () => {
    for (const a of animations) a.cancel()
    animations = []
    active = undefined
  }
  function play(face: HTMLElement, greet: boolean) {
    const body = face.querySelector('.agent-face__gesture')
    const eyes = face.querySelector('.agent-face__gaze')
    if (!body?.animate || !eyes?.animate || !face.isConnected) return
    cancel()
    active = last = face
    state = face.dataset.face
    const gesture = chooseGesture(face, greet)
    const direction = greet || Math.random() < .5 ? 1 : -1
    const key = gesture + direction
    const track = cache.get(key) ?? frames(gesture, direction)
    cache.set(key, track)
    const options = { duration: (track.body.length - 1) * 1000 / fps }
    animations = [body.animate(track.body, options), eyes.animate(track.eyes, options)]
    const motion = animations[0]
    motion.onfinish = () => { if (animations[0] === motion) cancel() }
  }
  function schedule() {
    if (!visible.length || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      if (!active) {
        // Give the visible picker priority over terminals behind its modal.
        const previews = visible.filter(face => face.closest('.companions__choices'))
        const pool = previews.length ? previews : visible
        const candidates = pool.length > 1 ? pool.filter(face => face !== last) : pool
        if (candidates.length) play(candidates[Math.floor(Math.random() * candidates.length)], false)
      }
      schedule()
    }, (visible.length === 1 ? 4000 : 1800) + Math.random() * 1800)
  }
  function greet(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons || !(event.target instanceof Element)) return
    const selector = '.term-card, .rail-row, .companions__choices button'
    const row = event.target.closest(selector)
    if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return
    const face = row.querySelector<HTMLElement>('.agent-face')
    if (face && visible.includes(face) && active !== face) play(face, true)
  }
  doc.addEventListener('pointerover', greet)
  return {
    update(faces: HTMLElement[]) {
      visible = faces
      if (active && (!faces.includes(active) || state !== active.dataset.face)) cancel()
      if (last && !faces.includes(last)) last = undefined
      if (!faces.length) {
        clearTimeout(timer)
        timer = undefined
      } else schedule()
    },
    dispose() {
      clearTimeout(timer)
      cancel()
      doc.removeEventListener('pointerover', greet)
    },
  }
}
