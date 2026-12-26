import type { FaceState } from '../components/AgentFace'
import type { Gesture, Pose } from '../faceGestures'
import { bodyTrack, type Motion, type Sample } from './motion'

type Context = CanvasRenderingContext2D
const deg = Math.PI / 180
const circle = Math.PI * 2

function apply(c: Context, { matrix: m, alpha }: Sample, w = 100, h = w) {
  c.transform(m.a, m.b, m.c, m.d, (m.e * w) / 100, (m.f * h) / 100)
  c.globalAlpha *= alpha
}

function oval(c: Context, x: number, y: number, w: number, h = w) {
  c.beginPath()
  c.ellipse(x, y, w / 2, h / 2, 0, 0, circle)
  c.fill()
}

function rect(c: Context, x: number, y: number, w: number, h: number, r: number | number[]) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fill()
}

export interface Artwork {
  state: FaceState
  mascot: string
  shape: boolean
  body: string
  eye: string
  light: string
  tip: string
  tilt: number
  width: number
  height: number
  outline: Path2D
}

// Read the same state colors and silhouettes as the picker, once per design.
// CSS normalizes overlapping corner radii just like Path2D.roundRect.
export function artwork(face: HTMLElement): Artwork {
  const style = getComputedStyle(face)
  const token = (name: string) => style.getPropertyValue('--' + name).trim()
  const state = face.dataset.face as FaceState
  const mascot = face.dataset.mascot ?? ''
  const shape = face.hasAttribute('data-shape')
  const width = state === 'terminal' ? 62 : 100
  const height = state === 'terminal' ? 62 : mascot === 'dune' ? 83 : mascot === 'loop' ? 74 : 100
  const legacy: Record<string, string> = {
    whale: '55 62 52 45',
    jelly: '60 60 30 30',
    robot: '29',
    alien: '50 50 72 72',
    saturn: '50',
  }
  const radius = shape ? token('outline') : (legacy[mascot] ?? (mascot ? '48 48 43 43' : '50'))
  const [xs, ys = xs] = radius.split('/').map((part) => part.trim().split(/\s+/).map(parseFloat))
  const outline = new Path2D()
  if (mascot === 'bloom') {
    for (const tilt of [16, 106]) {
      const petal = new Path2D()
      petal.roundRect(-29, -46, 58, 92, { x: 29, y: 29.44 })
      outline.addPath(petal, new DOMMatrix().scale(width / 100).rotate(tilt))
    }
  } else {
    outline.roundRect(
      -width / 2,
      -height / 2,
      width,
      height,
      xs.map((x, i) => ({ x: (x * width) / 100, y: (ys[i] * height) / 100 })),
    )
  }
  const body = token('face-color'),
    eye = token('face-eye')
  const light = `color-mix(in srgb, ${body} 64%, white)`
  const tip = `color-mix(in srgb, ${body} 76%, ${eye})`
  return { state, mascot, shape, width, height, outline, body, eye, light, tip, tilt: parseFloat(token('tilt')) || 0 }
}

function features(c: Context, art: Artwork, light: string, tip: string) {
  const { mascot, width } = art
  c.save()
  c.scale(width / 100, width / 100)
  switch (mascot) {
    case 'kitten':
      rect(c, -50, -59, 36, 36, [5, 36, 0, 4])
      rect(c, 14, -59, 36, 36, [36, 5, 4, 0])
      break
    case 'cub':
      oval(c, -36, -38, 36)
      oval(c, 36, -38, 36)
      break
    case 'bunny':
      for (const x of [-37, 10]) rect(c, x, -75, 27, 49, [21, 21, 5, 16])
      break
    case 'axolotl':
      for (const x of [-54, 54]) {
        c.fillStyle = light
        oval(c, x, -8, 25, 13)
        c.fillStyle = tip
        oval(c, x, 8, 25, 13)
        oval(c, x, -24, 25, 13)
      }
      break
    case 'whale':
      rect(c, -61, -18, 22, 37, [0, 22, 3, 22])
      c.fillStyle = light
      rect(c, -15, -65, 27, 21, [0, 17])
      break
    case 'jelly':
      for (const x of [-41, 23]) rect(c, x, 31, 18, 29, [5, 5, 9, 9])
      c.fillStyle = tip
      for (const x of [-17, -1]) rect(c, x, 36, 18, 29, [5, 5, 9, 9])
      break
    case 'robot':
      c.fillStyle = light
      for (const x of [-60, 47]) rect(c, x, -21, 13, 42, 7)
      break
    case 'alien':
      for (const x of [-23, 23]) {
        c.fillStyle = art.body
        oval(c, x, -49, 10, 32)
        c.fillStyle = light
        oval(c, x, -59, 19, 41)
      }
      break
    case 'saturn':
      c.strokeStyle = light
      c.lineWidth = 8
      c.beginPath()
      c.ellipse(0, 17, 62, 10, 0, -0.35, Math.PI + 0.35)
      c.stroke()
      c.fillStyle = light
      oval(c, 49, -48, 16)
  }
  c.restore()
}

// The props share the actor's 100-unit coordinate system and 20 Hz pose clock.
function playful(c: Context, art: Artwork, name: Gesture, frame: number, direction: number) {
  const sipping = name === 'tea'
  const end = sipping ? 47 : name === 'wave' ? 35 : 30
  const amount = Math.min(1, frame / 6, (end - frame) / 6)
  if (amount <= 0) return
  c.save()
  c.scale(direction, 1)
  c.globalAlpha *= amount
  c.lineCap = 'round'
  c.strokeStyle = art.eye
  c.lineWidth = 6
  if (!sipping || frame > 34) {
    c.beginPath()
    c.moveTo(-10, 15)
    c.quadraticCurveTo(0, 28, 10, 15)
    c.stroke()
    c.fillStyle = '#ff9299'
    oval(c, -27, 11, 12, 7)
    oval(c, 27, 11, 12, 7)
  }
  if (name === 'wave') {
    // Pivot at the wrist, with two little sweeps.
    c.translate(46, 14)
    c.rotate((68 * (1 - amount) + 15 + 25 * Math.sin((frame - 5) * Math.PI / 6)) * deg)
    c.scale(amount, amount)
    c.fillStyle = art.light
    c.strokeStyle = art.body
    c.lineWidth = 5
    c.beginPath()
    c.ellipse(0, -13, 13, 18, 0, 0, circle)
    c.stroke()
    c.fill()
    oval(c, -11, -10, 11, 15)
    c.strokeStyle = art.light
    c.lineWidth = 4
    c.beginPath()
    c.arc(0, -13, 24, -1.7, -.82)
    c.stroke()
  } else if (sipping) {
    const lift = Math.max(0, Math.min(1, (frame - 6) / 12, (40 - frame) / 10))
    const sip = lift * lift * (3 - 2 * lift)
    c.translate(24 - 21 * sip, 34 - 20 * sip + (1 - amount) * 15)
    c.rotate(-sip * 0.19)
    c.scale(amount, amount)
    c.strokeStyle = '#fff4dc'
    c.lineWidth = 6
    c.beginPath()
    c.arc(21, 12, 9, -Math.PI / 2, Math.PI / 2)
    c.stroke()
    c.fillStyle = '#fff4dc'
    rect(c, -21, -3, 42, 29, [4, 4, 15, 15])
    c.fillStyle = '#a85b2d'
    oval(c, 0, 1, 34, 8)
    c.translate(25, -7)
    c.lineWidth = 4
    c.globalAlpha *= .85
    const drift = 7 * Math.sin(frame * .45)
    c.beginPath()
    c.moveTo(0, 0)
    c.bezierCurveTo(-9 + drift, -9, 9 + drift, -15, 2, -23)
    c.stroke()
  }
  c.restore()
}

function eyes(c: Context, art: Artwork, t: number, motion: Motion, pose?: Pose, direction = 1, name?: Gesture) {
  const { state, mascot, shape, width, height } = art
  const working = state === 'working' || state === 'compacting'
  const asleep = state === 'sleeping'
  const frame = pose?.[0] ?? 0
  const scene = state === 'idle' && (name === 'smile' || name === 'wave' || name === 'tea')
  const smiling = scene && frame >= 5 && frame <= (name === 'tea' ? 39 : name === 'wave' ? 29 : 24)
  const happy = (mascot === 'kite' && state === 'idle') || smiling
  const pip = mascot === 'pip' && state === 'idle' && !smiling
  let w = shape ? 13 : 11.5,
    h = shape ? 25 : 14.4,
    gap = shape ? 16 : 17.3
  if (state === 'attention') {
    w = 12.5
    h = 16.3
    gap = 16.3
  } else if (working) {
    w = shape ? 17 : 12.5
    h = shape ? 7.5 : 5
    gap = 17.3
  } else if (asleep) {
    w = 14.4
    h = 7.7
    gap = 17.3
  } else if (state === 'terminal' && shape) {
    gap = 7.5
    h = 17
  } else if (happy || pip) {
    w = 19
    h = pip ? 20 : 14
  } else if (mascot === 'drop' && state === 'idle') {
    w = 20
    h = 19
  }
  if (mascot === 'dune') c.translate(0, height * 0.07)
  if (mascot === 'drop') {
    c.translate(0, height * 0.035)
    c.rotate(-30 * deg)
  }
  if (state === 'working') apply(c, motion('dart', t), width, height)
  if (state === 'waiting') apply(c, motion('lookup', t), width, height)
  if (state === 'terminal') apply(c, motion('scan', t), width, height)
  if (state === 'uploading') c.translate(0, -4.8)
  c.save()
  if (pose) {
    c.translate((direction * pose[4] * width) / 100, (pose[5] * height) / 100)
    c.scale(1, pose[6])
  }
  if (!working && !asleep && !smiling) {
    const period = state === 'waiting' ? 4200 : state === 'attention' ? 3800 : state === 'uploading' ? 3600 : 5400
    apply(c, motion('blink', t, period))
  }
  c.fillStyle = c.strokeStyle = art.eye
  const second = pip ? 13 : w
  const left = -(gap + second) / 2,
    right = (gap + w) / 2
  if (asleep || happy) {
    c.lineWidth = 6
    for (const x of [left, right]) {
      c.beginPath()
      c.ellipse(x, h / 2, w / 2 - 2, h - 2, 0, Math.PI, circle)
      c.stroke()
    }
  } else {
    rect(c, left - w / 2, -h / 2, w, h, w / 2)
    rect(c, right - second / 2, pip ? -7 : -h / 2, second, pip ? 14 : h, second / 2)
  }
  c.restore()
  if (scene) playful(c, art, name, frame, direction)
}

export function createPainter(root: HTMLElement, motion: Motion) {
  const style = getComputedStyle(root)
  const color = (key: string) => style.getPropertyValue('--face-' + key).trim()
  const ground = color('ground'),
    shade = color('shade'),
    dot = color('waiting-dot'),
    spark = color('spark')
  const zzz = color('zzz'),
    edge = color('term-edge'),
    screen = color('term-screen'),
    bg = color('term-bg')
  const arrows = [color('arrow'), color('arrow-mid'), color('arrow-dim')]
  const glow = new Map<string, CanvasGradient>()
  function halo(c: Context, body: string, radius: number) {
    let gradient = glow.get(body)
    if (!gradient) {
      gradient = c.createRadialGradient(0, 0, 20, 0, 0, 96)
      gradient.addColorStop(0, body)
      gradient.addColorStop(1, 'transparent')
      glow.set(body, gradient)
    }
    c.fillStyle = gradient
    oval(c, 0, 0, radius * 2)
  }

  // Coordinates relative to the center of a 100-unit square.
  return function draw(c: Context, art: Artwork, t: number, pose?: Pose, direction = 1, name?: Gesture) {
    const { state, mascot, shape, width, height, body, outline } = art
    const track = bodyTrack[state]
    c.save()
    if (state !== 'terminal') {
      c.save()
      c.translate(0, 58.7)
      c.globalAlpha *= shape ? 0.225 : 0.5
      if (state === 'idle' || state === 'compacting' || state === 'sleeping') {
        c.globalAlpha *= 2
        apply(c, motion('shadow', t, state === 'idle' ? 3600 : state === 'sleeping' ? 5200 : 2400))
      }
      c.fillStyle = ground
      oval(c, 0, 0, 63.5, 9.6)
      c.restore()
    }
    if (state === 'working' || state === 'compacting') {
      const angle = ((t % 1500) / 1500) * circle - Math.PI / 4
      c.strokeStyle = body
      c.globalAlpha = 0.4
      c.lineWidth = 4
      c.beginPath()
      c.arc(0, 0, 60, angle, angle + Math.PI)
      c.stroke()
      c.globalAlpha = 1
    }
    if (state === 'attention') {
      c.save()
      apply(c, motion('attn-glow', t))
      halo(c, body, 96)
      c.restore()
      for (let i = 0; i < 2; i++) {
        c.save()
        apply(c, motion('halo', t - i * 1300))
        c.strokeStyle = body
        c.lineWidth = 4
        c.beginPath()
        c.arc(0, 0, 53, 0, circle)
        c.stroke()
        c.restore()
      }
    }
    if (state === 'working' || state === 'waiting' || state === 'sleeping') {
      for (let i = 0; i < 3; i++) {
        c.save()
        if (state === 'working') {
          c.translate([-30, 0, 25][i], -49)
          apply(c, motion('spark', t - i * 550))
          c.fillStyle = spark
          oval(c, 0, 0, [6.7, 4.8, 5.8][i])
        } else if (state === 'waiting') {
          c.translate((i - 1) * 11.6, -55)
          apply(c, motion('dot', t - i * 200), 5.8)
          c.fillStyle = dot
          oval(c, 0, 0, 5.8)
        } else {
          const size = 10.6 + i * 2.85
          c.translate(15, -12 - size / 2)
          apply(c, motion('zzz', t - i * 1300), size * 0.6, size)
          c.scale(size / 10, size / 10)
          c.strokeStyle = zzz
          c.lineWidth = 1.6
          c.beginPath()
          c.moveTo(-2.5, -3)
          c.lineTo(2.5, -3)
          c.lineTo(-2.5, 3)
          c.lineTo(2.5, 3)
          c.stroke()
        }
        c.restore()
      }
    }
    if (state === 'terminal') {
      c.save()
      c.translate(0, 25)
      c.scale(1, 0.5)
      apply(c, motion('term-glow', t))
      halo(c, screen, 90)
      c.restore()
    }
    c.save()
    if (pose) {
      c.translate(0, -pose[2])
      c.rotate(direction * pose[1] * deg)
      c.scale(2 - pose[3], pose[3])
    }
    c.translate(0, state === 'terminal' ? -19 : height === 83 ? 4.5 : 0)
    c.rotate(art.tilt * deg)
    apply(c, motion(track, t), width, height)
    if (state === 'sleeping') c.globalAlpha *= 0.82
    if (!mascot) {
      c.save()
      c.globalAlpha *= 0.17
      c.translate(0, 12)
      halo(c, body, 86)
      c.restore()
    }
    c.fillStyle = body
    c.fill(outline)
    if (mascot && !shape) features(c, art, art.light, art.tip)
    if (!mascot) {
      c.save()
      c.clip(outline)
      const g = c.createLinearGradient(0, 0, 0, height / 2)
      g.addColorStop(0, 'transparent')
      g.addColorStop(1, shade)
      c.fillStyle = g
      c.fill(outline)
      c.restore()
    }
    if (state === 'uploading') {
      c.save()
      c.clip(outline)
      for (let i = 0; i < 3; i++) {
        c.save()
        c.translate(0, 43.75)
        apply(c, motion('rise', t - i * 500), 12.5)
        c.strokeStyle = arrows[i]
        c.lineWidth = 6
        c.beginPath()
        c.moveTo(-6, -6)
        c.lineTo(6, -6)
        c.lineTo(6, 6)
        c.stroke()
        c.restore()
      }
      c.restore()
    }
    eyes(c, art, t, motion, pose, direction, name)
    c.restore()
    if (state === 'terminal') {
      c.fillStyle = edge
      rect(c, -50, 4, 100, 46, 9)
      c.fillStyle = bg
      rect(c, -45, 9, 90, 36, 5)
      c.fillStyle = edge
      c.fillRect(-45, 21, 90, 4)
      for (let i = 0; i < 3; i++) oval(c, -37 + i * 16, 15, 5.5)
      if (t % 1000 < 500) {
        c.fillStyle = screen
        c.fillRect(-40, 30, 5, 14)
      }
    }
    c.restore()
  }
}
