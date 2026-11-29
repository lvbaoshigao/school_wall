// Adapted from the supplied solid polygon-morph-loader.svg.
// Keep its constant perimeter, rounded corners, 900 ms morphs and seamless return.
const TAU = Math.PI * 2
const COUNTS = [3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3]
const MORPH_MS = 900
const INNER_PERIMETER = 1980 - TAU * 52
export const POLYGON_LOADER_CYCLE = MORPH_MS * (COUNTS.length - 1)

function bezier(a, b, t) {
  const c = 3 * a
  const d = 3 * (b - a) - c
  return ((1 - c - d) * t + d) * t * t + c * t
}

function ease(progress) {
  if (progress <= 0 || progress >= 1) return progress
  let low = 0
  let high = 1
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2
    if (bezier(0.12, 0.88, mid) < progress) low = mid
    else high = mid
  }
  return progress + (bezier(0.36, 0.64, (low + high) / 2) - progress) * 0.45
}

function buildSteps(correction = 0) {
  const steps = []
  let theta = 0
  for (let i = 1; i < COUNTS.length; i++) {
    const from = COUNTS[i - 1]
    const to = COUNTS[i]
    const rotation = TAU / from + (i >= COUNTS.length - 2 ? correction / 2 : 0)
    if (to > from) {
      steps.push({ base: from, delta0: 0, delta1: Math.PI / (from + 1), theta0: theta, theta1: theta + rotation })
      theta += rotation + Math.PI / (from + 1)
    } else {
      steps.push({ base: from - 1, delta0: Math.PI / from, delta1: 0, theta0: theta - Math.PI / from, theta1: theta - Math.PI / from + rotation })
      theta += rotation - Math.PI / from
    }
  }
  return { steps, theta }
}

const symmetry = TAU / COUNTS[0]
let correction = ((-buildSteps().theta % symmetry) + symmetry) % symmetry
if (correction > symmetry / 2) correction -= symmetry
const { steps } = buildSteps(correction)

export function polygonLoaderPath(elapsed = 0) {
  const time = ((elapsed % POLYGON_LOADER_CYCLE) + POLYGON_LOADER_CYCLE) % POLYGON_LOADER_CYCLE
  const step = steps[Math.floor(time / MORPH_MS)]
  const progress = ease((time % MORPH_MS) / MORPH_MS)
  const delta = step.delta0 + (step.delta1 - step.delta0) * progress
  const angle = step.theta0 + (step.theta1 - step.theta0) * progress
  const gap = (TAU - 2 * delta) / step.base
  const radius = INNER_PERIMETER / (2 * (Math.sin(delta) + step.base * Math.sin(gap / 2)))
  const angles = [-delta, ...Array.from({ length: step.base }, (_, i) => delta + i * gap)]
  const points = angles.map(value => [Math.cos(value) * radius, Math.sin(value) * radius])

  // Rotate about the area centroid so growing a side does not make the loader wobble.
  let area = 0
  let centerX = 0
  let centerY = 0
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i]
    const [nextX, nextY] = points[(i + 1) % points.length]
    const cross = x * nextY - nextX * y
    area += cross
    centerX += (x + nextX) * cross
    centerY += (y + nextY) * cross
  }
  centerX /= 3 * area
  centerY /= 3 * area
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return points.map(([x, y], i) => {
    x -= centerX
    y -= centerY
    return (i ? 'L' : 'M') + (cos * x - sin * y).toFixed(2) + ' ' + (sin * x + cos * y).toFixed(2)
  }).join('') + 'Z'
}
