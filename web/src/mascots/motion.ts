import { INDICATOR_FPS, keyframeRules, sourceFrames } from '../indicatorFrames'
import type { FaceState } from '../components/AgentFace'

// Durations in ms. Positions are sampled in a 100 × 100 local coordinate system.
const tracks = {
  breathe: 3600,
  work: 620,
  squeeze: 2400,
  tap: 3200,
  stretch: 1500,
  sleep: 5200,
  attn: 3400,
  peek: 3000,
  lookup: 4400,
  scan: 2600,
  dart: 900,
  blink: 5400,
  shadow: 3600,
  spark: 1600,
  dot: 1500,
  rise: 1500,
  zzz: 3900,
  halo: 2600,
  'attn-glow': 2600,
  'term-glow': 3000,
}
export const bodyTrack = {
  idle: 'breathe',
  working: 'work',
  compacting: 'squeeze',
  waiting: 'tap',
  uploading: 'stretch',
  sleeping: 'sleep',
  attention: 'attn',
  terminal: 'peek',
} as const satisfies Record<FaceState, keyof typeof tracks>

export const step = 1000 / INDICATOR_FPS
export interface Sample {
  matrix: DOMMatrixReadOnly
  alpha: number
}
export type Motion = (name: keyof typeof tracks, time: number, duration?: number) => Sample

// One invisible probe for the whole sidebar. Sample only tracks actually used.
// No style reads during playback. Reuse CSS percentages including the transform
// on secondary layers (eyes, dots, etc.) by scaling the translation at draw time.
export function createMotion(): Motion {
  const rules = keyframeRules(document)
  const cache = new Map<string, Sample[]>()
  const probe = document.createElement('span')
  probe.style.cssText =
    'position:fixed;left:-200px;top:0;width:100px;height:100px;--face:100px;visibility:hidden;contain:strict'
  function sample(name: keyof typeof tracks, duration: number) {
    const rule = rules.get('face-' + name)
    if (!rule) throw Error('Missing face animation ' + name)
    probe.style.animationTimingFunction =
      name === 'blink'
        ? 'ease'
        : name === 'rise'
          ? 'linear'
          : ['spark', 'zzz', 'halo'].includes(name)
            ? 'ease-out'
            : 'ease-in-out'
    document.body.append(probe)
    const animation = probe.animate([], { duration, fill: 'both' })
    try {
      animation.pause()
      const effect = animation.effect as KeyframeEffect
      effect.setKeyframes(sourceFrames(rule, effect))
      const count = Math.ceil(duration / step)
      const style = getComputedStyle(probe)
      return Array.from({ length: count }, (_, i) => {
        animation.currentTime = (duration * i) / count
        return {
          matrix: new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform),
          alpha: Number(style.opacity),
        }
      })
    } finally {
      animation.cancel()
      probe.remove()
    }
  }
  return (name, time, duration = tracks[name]) => {
    const key = name + duration
    let frames = cache.get(key)
    if (!frames) {
      frames = sample(name, duration)
      cache.set(key, frames)
    }
    const t = ((time % duration) + duration) % duration
    return frames[Math.floor((t * frames.length) / duration)]
  }
}
