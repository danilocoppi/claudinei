export const INDICATOR_FPS = 20

export function keyframeRules(doc: Document): Map<string, CSSKeyframesRule> {
  const found = new Map<string, CSSKeyframesRule>()
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSKeyframesRule) found.set(rule.name, rule)
      else if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of doc.styleSheets) {
    try { visit(sheet.cssRules) } catch { /* Cross-origin sheets cannot be read. */ }
  }
  return found
}

export function sourceFrames(rule: CSSKeyframesRule | undefined, effect: KeyframeEffect): Keyframe[] {
  if (!rule || !effect.target) return effect.getKeyframes()
  const easing = getComputedStyle(effect.target, effect.pseudoElement).animationTimingFunction
  const frames: Keyframe[] = []
  for (const item of rule.cssRules) {
    const keyframe = item as CSSKeyframeRule
    for (const offset of keyframe.keyText.split(',')) {
      const frame: Keyframe = { offset: parseFloat(offset) / 100, easing: keyframe.style.animationTimingFunction || easing }
      for (const name of keyframe.style) {
        if (name === 'animation-timing-function') continue
        const key = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
        frame[key] = keyframe.style.getPropertyValue(name)
      }
      frames.push(frame)
    }
  }
  // Keep var()/percentages, rather than retaining getKeyframes()'s resolved
  // colors/pixels. Theme and size changes must be interpolated afresh.
  return frames.sort((a, b) => Number(a.offset) - Number(b.offset))
}
