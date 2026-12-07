/**
 * Daily task generation and scoring. Pure and deterministic: the same date
 * always yields the same five tasks, on the client and on the server.
 *
 * Stimulus coordinates live in a box that is `aspect` wide and 1 high
 * (4:3). `params` per type:
 *
 *  count   xs, ys     dot centres, x in 0..1 of the box width, y in 0..1 of
 *                     the box height; r = dot radius as a fraction of height;
 *                     aspect = box width / height.
 *  share   kind       0 = pie, 1 = strip. frac = shaded fraction 0..1.
 *                     pie:   start (angle of the sector start, radians),
 *                            cx, cy, R.
 *                     strip: x0, y0, w, h (strip rectangle), wa1..wa3 wave
 *                            amplitudes, wp1..wp3 phases; wave k has
 *                            frequency k. The shaded part fills `frac` of the
 *                            strip, the wavy edge sits at x0 + w * (frac +
 *                            sum wa_k * sin(2*pi*k*t + wp_k)), t = 0..1 down
 *                            the strip.
 *  angle   vx, vy     vertex; a1, a2 = ray angles in radians; l1, l2 =
 *                     ray lengths.
 *  length  ax1..ay2   the short segment; bx1..by2 the long segment. Truth is
 *                     100 * short / long, always below 100.
 *  area    px, py     polygon vertices; s = unit square side;
 *                     sqx, sqy = unit square top-left corner.
 */
import type {Task, TaskType} from './api.ts'

export const TYPES: readonly TaskType[] = [
  'count',
  'share',
  'angle',
  'length',
  'area',
]

/** Tolerance at which a guess scores zero: relative for rel types, absolute otherwise. */
const TOL: {[t in TaskType]: {tol: number; rel: boolean}} = {
  count: {tol: 0.5, rel: true},
  share: {tol: 20, rel: false},
  angle: {tol: 35, rel: false},
  length: {tol: 20, rel: false},
  area: {tol: 0.5, rel: true},
}

type Meta = {unit: string; prompt: string; max: number; showFor: number}
const META: {[t in TaskType]: Meta} = {
  count: {unit: 'dots', prompt: 'How many dots?', max: 200, showFor: 4},
  share: {unit: '%', prompt: 'What % is shaded?', max: 100, showFor: 6},
  angle: {unit: '°', prompt: 'How wide is this angle?', max: 180, showFor: 6},
  length: {
    unit: '%',
    prompt: 'Short line is what % of long line?',
    max: 100,
    showFor: 6,
  },
  area: {
    unit: 'squares',
    prompt: 'How many small squares fit in the shape?',
    max: 50,
    showFor: 6,
  },
}

/** Truth ranges per type (inclusive). */
export const TRUTH_RANGE: {[t in TaskType]: [number, number]} = {
  count: [25, 160],
  share: [5, 95],
  angle: [10, 170],
  length: [20, 95],
  area: [4, 40],
}

const PI2 = Math.PI * 2
const ASPECT = 4 / 3
const DAY_MS = 864e5
/** Day #1 of the daily set. */
const EPOCH = Date.UTC(2026, 11, 7)
const DOT_R = 0.017

// ---------------------------------------------------------------------------
// Dates

export function dayNo(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY_MS) + 1
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Seeded random numbers

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    h ^= h >>> 16
    return h >>> 0
  }
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Rng = {(): number; int(a: number, b: number): number}

function rngFrom(str: string): Rng {
  const f = mulberry32(xmur3(str)()) as Rng
  f.int = (a, b) => a + Math.floor(f() * (b - a + 1))
  return f
}

function shuffle<T>(arr: T[], r: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const t = arr[i] as T
    arr[i] = arr[j] as T
    arr[j] = t
  }
  return arr
}

// ---------------------------------------------------------------------------
// Stimuli

function genDots(n: number, r: Rng): {xs: number[]; ys: number[]} {
  const m = 0.05
  // Never closer than one dot diameter plus a hairline gap.
  const floor = 2 * DOT_R + 0.006
  let d = 0.058
  let tries = 0
  const px: number[] = []
  const py: number[] = []
  while (px.length < n) {
    const x = m + r() * (ASPECT - 2 * m)
    const y = m + r() * (1 - 2 * m)
    let ok = true
    for (let k = 0; k < px.length; k++) {
      const dx = (px[k] as number) - x
      const dy = (py[k] as number) - y
      if (dx * dx + dy * dy < d * d) {
        ok = false
        break
      }
    }
    if (ok) {
      px.push(x)
      py.push(y)
    }
    if (++tries > 40000) {
      d = Math.max(floor, d * 0.95)
      tries = 0
    }
  }
  const q = (v: number) => Math.round(v * 1e5) / 1e5
  return {xs: px.map(x => q(x / ASPECT)), ys: py.map(q)}
}

function makeTask(type: TaskType, r: Rng): Task {
  const meta = META[type]
  const truth = r.int(...TRUTH_RANGE[type])
  let params: Task['params']
  if (type === 'count') {
    const {xs, ys} = genDots(truth, r)
    params = {xs, ys, r: DOT_R, aspect: ASPECT}
  } else if (type === 'share') {
    const frac = truth / 100
    if (r() < 0.5) {
      params = {
        kind: 0,
        frac,
        start: r() * PI2,
        cx: ASPECT / 2,
        cy: 0.5,
        R: 0.4,
      }
    } else {
      const amp = Math.min(0.12, 0.9 * Math.min(frac, 1 - frac))
      params = {
        kind: 1,
        frac,
        x0: (ASPECT - 1) / 2,
        y0: 0.22,
        w: 1,
        h: 0.56,
        wa1: amp * 0.55,
        wa2: amp * 0.3,
        wa3: amp * 0.15,
        wp1: r() * PI2,
        wp2: r() * PI2,
        wp3: r() * PI2,
      }
    }
  } else if (type === 'angle') {
    const a1 = r() * PI2
    const dir = r() < 0.5 ? 1 : -1
    const vx = ASPECT / 2 + (r() - 0.5) * 0.16
    const vy = 0.5 + (r() - 0.5) * 0.1
    const l1 = 0.33 + r() * 0.07
    const l2 = 0.33 + r() * 0.07
    params = {vx, vy, a1, a2: a1 + (dir * truth * Math.PI) / 180, l1, l2}
  } else if (type === 'length') {
    const ratio = truth / 100
    // long line (b) 0.28..0.7 of the box height, never so short that the
    // short line (a) shrinks below 0.12
    const hi = 0.7
    const lo = Math.max(0.28, 0.12 / ratio)
    const lb = lo + r() * (hi - lo)
    const la = lb * ratio
    const sA = r() < 0.5 ? 1 : -1
    const d2r = Math.PI / 180
    const angA = sA * (8 + r() * 22) * d2r
    const angB = -sA * (8 + r() * 22) * d2r
    const topA = r() < 0.5
    const ac = {x: ASPECT / 2 + (r() - 0.5) * 0.1, y: topA ? 0.27 : 0.73}
    const bc = {x: ASPECT / 2 + (r() - 0.5) * 0.1, y: topA ? 0.73 : 0.27}
    const seg = (c: {x: number; y: number}, ang: number, len: number) => [
      c.x - (Math.cos(ang) * len) / 2,
      c.y - (Math.sin(ang) * len) / 2,
      c.x + (Math.cos(ang) * len) / 2,
      c.y + (Math.sin(ang) * len) / 2,
    ]
    const [ax1, ay1, ax2, ay2] = seg(ac, angA, la) as [
      number,
      number,
      number,
      number,
    ]
    const [bx1, by1, bx2, by2] = seg(bc, angB, lb) as [
      number,
      number,
      number,
      number,
    ]
    params = {ax1, ay1, ax2, ay2, bx1, by1, bx2, by2}
  } else {
    const hs = [
      {k: 2, a: 0.1 + r() * 0.06, ph: r() * PI2},
      {k: 3, a: 0.08 + r() * 0.05, ph: r() * PI2},
      {k: 5, a: 0.03 + r() * 0.03, ph: r() * PI2},
    ]
    const rad = (th: number) => {
      let v = 1
      for (const h of hs) v += h.a * Math.cos(h.k * th + h.ph)
      return v
    }
    const N = 180
    let areaU = 0
    let maxr = 0
    for (let j = 0; j < N; j++) {
      const rr = rad((PI2 * j) / N)
      areaU += 0.5 * rr * rr * (PI2 / N)
      if (rr > maxr) maxr = rr
    }
    const s = Math.min(
      0.06 + r() * 0.04,
      0.42 / (Math.sqrt(truth / areaU) * maxr),
    )
    const kk = s * Math.sqrt(truth / areaU)
    const cx = 0.56 + (r() - 0.5) * 0.06
    const cy = 0.5 + (r() - 0.5) * 0.06
    const px: number[] = []
    const py: number[] = []
    for (let j = 0; j < N; j++) {
      const th = (PI2 * j) / N
      const rr = rad(th) * kk
      px.push(cx + rr * Math.cos(th))
      py.push(cy + rr * Math.sin(th))
    }
    params = {px, py, s, sqx: 1.04 + r() * 0.04, sqy: 0.14 + r() * 0.1}
  }
  return {
    type,
    prompt: meta.prompt,
    unit: meta.unit,
    min: 0,
    max: meta.max,
    showFor: meta.showFor,
    params,
  }
}

let cache: {day: string; tasks: Task[]} | null = null

/** The five tasks of a UTC day, one per type, in seeded order. */
export function tasksFor(day: string): Task[] {
  if (cache?.day === day) return cache.tasks
  const r = rngFrom(`ballpark|tasks|${day}`)
  const order = shuffle(TYPES.slice(), r)
  const tasks = order.map(type => makeTask(type, r))
  cache = {day, tasks}
  return tasks
}

// ---------------------------------------------------------------------------
// Truth and scoring

const num = (t: Task, k: string): number => t.params[k] as number
const arr = (t: Task, k: string): number[] => t.params[k] as number[]

/** The correct answer, computed from the drawn geometry. */
export function truthOf(task: Task): number {
  switch (task.type) {
    case 'count':
      return arr(task, 'xs').length
    case 'share':
      return Math.round(num(task, 'frac') * 100)
    case 'angle': {
      let d = Math.abs(num(task, 'a2') - num(task, 'a1')) % PI2
      if (d > Math.PI) d = PI2 - d
      return Math.round((d * 180) / Math.PI)
    }
    case 'length': {
      const a = Math.hypot(
        num(task, 'ax2') - num(task, 'ax1'),
        num(task, 'ay2') - num(task, 'ay1'),
      )
      const b = Math.hypot(
        num(task, 'bx2') - num(task, 'bx1'),
        num(task, 'by2') - num(task, 'by1'),
      )
      return Math.round((100 * a) / b)
    }
    case 'area': {
      const px = arr(task, 'px')
      const py = arr(task, 'py')
      let sum = 0
      for (let i = 0, j = px.length - 1; i < px.length; j = i++)
        sum +=
          (px[j] as number) * (py[i] as number) -
          (px[i] as number) * (py[j] as number)
      const s = num(task, 's')
      return Math.round(Math.abs(sum) / 2 / (s * s))
    }
  }
}

/** Distance from the truth in the task's own terms: relative or absolute. */
function errorOf(task: Task, guess: number, truth: number): number {
  const e = Math.abs(guess - truth)
  return TOL[task.type].rel ? e / truth : e
}

/** 0..100: 100 at the truth, 0 at the tolerance, 1.5-power falloff between. */
export function scoreOf(task: Task, guess: number): number {
  const truth = truthOf(task)
  const k = Math.max(0, 1 - errorOf(task, guess, truth) / TOL[task.type].tol)
  return Math.round(100 * k ** 1.5)
}

/** Guess minus truth: relative (0.12 = 12% over) for count/area, absolute for share, length and angle. */
export function signedError(task: Task, guess: number): number {
  const truth = truthOf(task)
  return TOL[task.type].rel ? (guess - truth) / truth : guess - truth
}

// ---------------------------------------------------------------------------
// Crowd statistics

export function median(values: readonly number[]): number {
  const a = values.slice().sort((x, y) => x - y)
  const n = a.length
  if (!n) return Number.NaN
  return n % 2
    ? (a[(n - 1) / 2] as number)
    : ((a[n / 2 - 1] as number) + (a[n / 2] as number)) / 2
}

export function histogram(
  values: readonly number[],
  min: number,
  max: number,
  bins: number,
): number[] {
  const h = new Array<number>(bins).fill(0)
  for (const v of values) {
    const i = Math.min(
      bins - 1,
      Math.max(0, Math.floor(((v - min) / (max - min)) * bins)),
    )
    h[i] = (h[i] as number) + 1
  }
  return h
}
