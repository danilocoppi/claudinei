// Shared 20 Hz design. One body and two eyes, with an independent gaze track.
export const tracks = [
  // frame, center Y, rotation (rad), vertical scale
  [
    [0, 12, 0, 1],
    [6, 13, -0.08, 0.9],
    [12, 10, 0.11, 1.04],
    [20, 12, 0, 1],
    [30, 11, -0.07, 1.06],
    [40, 12, 0, 1],
  ],
  // frame, center X relative to the body, eye height multiplier
  [
    [0, 0, 1],
    [6, 1.5, 1],
    [14, 1.5, 1],
    [18, 0, 1],
    [20, 0, 0.15],
    [22, 0, 1],
    [30, -1.5, 1],
    [35, -1.5, 1],
    [40, 0, 1],
  ],
]

// Minimal original .riv fixture. Rive 7 binary object/property keys from
// https://github.com/rive-app/rive-runtime/tree/main/include/rive/generated
export function makeRiv() {
  const out = [...Buffer.from('RIVE'), 7, 0, 0, 0]
  const float = (value) => [...new Uint8Array(new Float32Array([value]).buffer)]
  const obj = (...bytes) => out.push(...bytes.flat(), 0)
  obj(23) // backboard
  obj(1, 7, float(24), 8, float(24)) // artboard
  obj(2, 13, float(12), 14, float(12)) // body group, id 1
  obj(2, 5, 1) // eye group, id 2
  function ellipse(id, parent, x, w, h, color) {
    obj(3, 5, parent, 13, float(x))
    obj(4, 5, id, 20, float(w), 21, float(h))
    obj(20, 5, id)
    obj(18, 5, id + 2, 37, color)
  }
  // Rive paints in reverse sibling order.
  ellipse(3, 2, -3.5, 3, 6, [255, 255, 255, 255])
  ellipse(7, 2, 3.5, 3, 6, [255, 255, 255, 255])
  ellipse(11, 1, 0, 20, 18, [151, 185, 44, 255])
  obj(31, 55, 4, ...Buffer.from('loop'), 56, 20, 57, 40, 59, 1)
  for (const [group, props] of [
    [14, 15, 17],
    [13, 17],
  ].entries()) {
    obj(25, 51, group + 1)
    for (const [index, prop] of props.entries()) {
      obj(26, 53, prop)
      for (const pose of tracks[group]) obj(30, 67, pose[0], 68, 1, 70, float(pose[index + 1]))
    }
  }
  return Uint8Array.from(out)
}
