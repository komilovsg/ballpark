/**
 * Local stand-in for the Devvit server, active when the URL has `?mock`.
 * ?mock fresh day with a crowd, ?mock=first no crowd yet, ?mock=done finished day,
 * ?mock=morning result sheet first, ?mock=stale every guess answers 409.
 */
import {
  type Answer,
  BINS,
  type BiasRow,
  type Crowd,
  type DayResult,
  Endpoint,
  type GuessReq,
  type StateRsp,
  type Task,
  type TaskType,
} from '../shared/api.ts'

export const mockMode = (): string | null =>
  new URLSearchParams(location.search).get('mock')

/** Subreddit shown on the "Join" button in the mock. */
export const MOCK_SUB = 'ballpark_dev'

const TAU = Math.PI * 2
const W = 4 / 3
const EPOCH = Date.UTC(2026, 10, 26) // Ballpark #1
const TYPES: TaskType[] = ['count', 'share', 'angle', 'length', 'area']

/* ---------- seeded rng ---------- */
function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return (h ^= h >>> 16) >>> 0
  }
}
type Rng = {
  (): number
  int: (a: number, b: number) => number
  gauss: () => number
}
function rngFrom(str: string): Rng {
  let a = xmur3(str)()
  const f = (() => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }) as Rng
  f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1))
  f.gauss = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(TAU * f())
  return f
}
const clamp = (v: number, a: number, b: number): number =>
  Math.min(b, Math.max(a, v))
function shuffle<T>(xs: T[], r: Rng): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const t = xs[i] as T
    xs[i] = xs[j] as T
    xs[j] = t
  }
  return xs
}

/* ---------- days ---------- */
const todayUTC = (): string => new Date().toISOString().slice(0, 10)
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
function dayNo(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 864e5) + 1
}

/* ---------- tasks (params match the list in draw.ts) ---------- */
type MockTask = Task & {truth: number}
const META: Record<TaskType, {prompt: string; unit: string; min: number; max: number; showFor: number}> = {
  count: {prompt: 'How many dots?', unit: 'dots', min: 0, max: 200, showFor: 4},
  share: {prompt: 'How much is shaded?', unit: '%', min: 0, max: 100, showFor: 6},
  angle: {prompt: 'How wide is the angle?', unit: '°', min: 0, max: 180, showFor: 6},
  length: {prompt: 'A is what % of B?', unit: '%', min: 0, max: 200, showFor: 6},
  area: {prompt: 'How many small squares fit inside?', unit: 'squares', min: 0, max: 50, showFor: 6},
}

function genDots(n: number, r: Rng): number[] {
  const m = 0.05
  let d = 0.058
  const pts: number[] = []
  let tries = 0
  while (pts.length < 2 * n) {
    const x = m + r() * (W - 2 * m)
    const y = m + r() * (1 - 2 * m)
    let ok = true
    for (let k = 0; k < pts.length; k += 2) {
      const dx = (pts[k] as number) - x
      const dy = (pts[k + 1] as number) - y
      if (dx * dx + dy * dy < d * d) {
        ok = false
        break
      }
    }
    if (ok) pts.push(x, y)
    if (++tries > 40000) {
      d *= 0.95
      tries = 0
    }
  }
  return pts
}

function makeTask(type: TaskType, r: Rng): MockTask {
  const meta = META[type]
  let truth: number
  let params: Task['params']
  if (type === 'count') {
    truth = r.int(25, 160)
    params = {dots: genDots(truth, r)}
  } else if (type === 'share') {
    truth = r.int(5, 95)
    const frac = truth / 100
    if (r() < 0.5) {
      params = {variant: 0, frac, start: r() * TAU}
    } else {
      const amp = Math.min(0.12, 0.9 * Math.min(frac, 1 - frac))
      const waves: number[] = []
      ;[0.55, 0.3, 0.15].forEach((w, k) => {
        waves.push(amp * w, k + 1, r() * TAU)
      })
      params = {variant: 1, frac, waves}
    }
  } else if (type === 'angle') {
    truth = r.int(10, 170)
    params = {
      a0: r() * TAU,
      dir: r() < 0.5 ? 1 : -1,
      vx: W / 2 + (r() - 0.5) * 0.16,
      vy: 0.5 + (r() - 0.5) * 0.1,
      l1: 0.33 + r() * 0.07,
      l2: 0.33 + r() * 0.07,
      deg: truth,
    }
  } else if (type === 'length') {
    truth = r.int(20, 180)
    const ratio = truth / 100
    const hi = Math.min(0.7, 0.85 / ratio)
    const lo = Math.min(0.28, hi * 0.75)
    const lb = lo + r() * (hi - lo)
    const sA = r() < 0.5 ? 1 : -1
    const rad = Math.PI / 180
    const topA = r() < 0.5
    params = {
      aang: sA * (8 + r() * 22) * rad,
      bang: -sA * (8 + r() * 22) * rad,
      alen: lb * ratio,
      blen: lb,
      ax: W / 2 + (r() - 0.5) * 0.1,
      ay: topA ? 0.27 : 0.73,
      bx: W / 2 + (r() - 0.5) * 0.1,
      by: topA ? 0.73 : 0.27,
    }
  } else {
    truth = r.int(4, 40)
    const hs = [
      {k: 2, a: 0.1 + r() * 0.06, ph: r() * TAU},
      {k: 3, a: 0.08 + r() * 0.05, ph: r() * TAU},
      {k: 5, a: 0.03 + r() * 0.03, ph: r() * TAU},
    ]
    const rad = (th: number): number =>
      hs.reduce((v, h) => v + h.a * Math.cos(h.k * th + h.ph), 1)
    const N = 180
    let areaU = 0
    let maxr = 0
    for (let j = 0; j < N; j++) {
      const rr = rad((TAU * j) / N)
      areaU += 0.5 * rr * rr * (TAU / N)
      maxr = Math.max(maxr, rr)
    }
    const s = Math.min(0.06 + r() * 0.04, 0.42 / (Math.sqrt(truth / areaU) * maxr))
    const kk = s * Math.sqrt(truth / areaU)
    const cx = 0.56 + (r() - 0.5) * 0.06
    const cy = 0.5 + (r() - 0.5) * 0.06
    const pts: number[] = []
    for (let j = 0; j < N; j++) {
      const th = (TAU * j) / N
      const rr = rad(th) * kk
      pts.push(cx + rr * Math.cos(th), cy + rr * Math.sin(th))
    }
    params = {pts, s, sqx: 1.15 + r() * 0.04, sqy: 0.14 + r() * 0.1}
  }
  return {type, ...meta, params, truth}
}

function tasksFor(date: string): MockTask[] {
  const r = rngFrom(`bp|tasks|${date}`)
  return shuffle(TYPES.slice(), r).map(t => makeTask(t, r))
}

/* ---------- scoring and crowd ---------- */
const isRel = (t: TaskType): boolean => t === 'count' || t === 'length' || t === 'area'
function points(t: MockTask, g: number): number {
  const tol = isRel(t.type) ? 0.35 : t.type === 'share' ? 15 : 25
  const e = isRel(t.type) ? Math.abs(g - t.truth) / t.truth : Math.abs(g - t.truth)
  const k = Math.max(0, 1 - e / tol)
  return Math.round(100 * k * k)
}
const signed = (t: MockTask, g: number): number =>
  isRel(t.type) ? (g - t.truth) / t.truth : g - t.truth

function median(xs: number[]): number {
  const a = xs.slice().sort((x, y) => x - y)
  const n = a.length
  if (!n) return 0
  return n % 2 ? (a[(n - 1) / 2] as number) : ((a[n / 2 - 1] as number) + (a[n / 2] as number)) / 2
}

function simGuess(t: MockTask, r: Rng, sd: number, pb: number): number {
  let g: number
  const v = t.truth
  if (r() < 0.04) {
    g = t.type === 'share' ? r() * 100 : t.type === 'angle' ? v + r.gauss() * 45 : v * Math.exp(r.gauss() * 0.8)
  } else if (t.type === 'count') {
    g = v * Math.exp(-0.01 - 0.1 * clamp((v - 50) / 110, 0, 1) + pb + sd * r.gauss())
    if (g > 40 && r() < 0.35) g = Math.round(g / 5) * 5
  } else if (t.type === 'length') {
    g = v * Math.exp(0.03 + pb + 0.9 * sd * r.gauss())
    if (r() < 0.35) g = Math.round(g / 5) * 5
  } else if (t.type === 'area') {
    g = v * Math.exp(-0.09 + pb + 1.2 * sd * r.gauss())
  } else if (t.type === 'share') {
    g = v - 2 + pb * 40 + sd * 30 * r.gauss()
    if (r() < 0.35) g = Math.round(g / 5) * 5
  } else {
    g = v + 9 * clamp((70 - v) / 60, 0, 1) - 4 * clamp((v - 120) / 50, 0, 1) + pb * 60 + sd * 36 * r.gauss()
    if (r() < 0.3) g = Math.round(g / 5) * 5
  }
  return clamp(Math.round(g), t.min, t.max)
}

const ADJ = ['mossy', 'quiet', 'brisk', 'amber', 'plain', 'salty', 'nimble', 'dusty', 'tidy', 'sunny', 'steady', 'wry']
const NOUN = ['otter', 'heron', 'ledger', 'compass', 'sparrow', 'pencil', 'walrus', 'beacon', 'marmot', 'anchor']

type Sim = {name: string; answers: number[]; total: number}
function crowdSim(date: string, ts: MockTask[], n: number): Sim[] {
  const r = rngFrom(`bp|crowd|${date}`)
  const names = shuffle(ADJ.flatMap(a => NOUN.map(x => `${a}_${x}`)), r).slice(0, n)
  return names.map(name => {
    const skill = 0.12 + 0.33 * r() ** 1.3
    const answers = ts.map(t => simGuess(t, r, skill, r.gauss() * 0.06))
    return {name, answers, total: answers.reduce((s, g, i) => s + points(ts[i] as MockTask, g), 0)}
  })
}

function crowdOf(t: MockTask, sims: Sim[], i: number): Crowd {
  const ans = sims.map(s => s.answers[i] as number)
  const bins = new Array<number>(BINS).fill(0)
  for (const v of ans) {
    const b = clamp(Math.floor(((v - t.min) / (t.max - t.min)) * BINS), 0, BINS - 1)
    bins[b] = (bins[b] as number) + 1
  }
  const med = median(ans)
  return {n: ans.length, median: med, bins, points: points(t, med)}
}

function yesterdayResult(day: string, n: number): {res: DayResult; mine: Answer[]} {
  const ts = tasksFor(day)
  const sims = crowdSim(day, ts, n)
  const crowds = ts.map((t, i) => crowdOf(t, sims, i))
  const crowdTotal = crowds.reduce((s, c) => s + c.points, 0)
  const offSum = crowds.reduce((s, c, i) => s + Math.abs(c.median - (ts[i] as MockTask).truth) / (ts[i] as MockTask).truth, 0)
  const top = sims.slice().sort((a, b) => b.total - a.total).slice(0, 3).map(s => ({n: s.name, p: s.total}))
  const rr = rngFrom(`bp|me|${day}`)
  const mine = ts.map(t => {
    const g = simGuess(t, rr, 0.2, 0)
    return {guess: g, truth: t.truth, points: points(t, g)}
  })
  return {
    mine,
    res: {
      day,
      dayNo: dayNo(day),
      players: n,
      tasks: ts.map((t, i) => ({
        type: t.type,
        prompt: t.prompt,
        unit: t.unit,
        min: t.min,
        max: t.max,
        truth: t.truth,
        crowd: crowds[i] as Crowd,
      })),
      crowdError: offSum / ts.length,
      crowdBeats: sims.filter(s => s.total < crowdTotal).length / n,
      crowdTotal,
      top,
      resolvedAt: `${addDays(day, 1)}T00:00:00.000Z`,
    },
  }
}

/* ---------- the fake server ---------- */
type Mock = {
  mode: string
  day: string
  ts: MockTask[]
  sims: Sim[]
  answers: (Answer | null)[]
}
let mock: Mock | null = null
const crowdMode = (m: Mock): boolean => m.mode !== 'first'

function init(): Mock {
  const mode = mockMode() ?? ''
  const day = todayUTC()
  const ts = tasksFor(day)
  const m: Mock = {mode, day, ts, sims: crowdSim(day, ts, 40), answers: ts.map(() => null)}
  if (mode === 'done') {
    const rr = rngFrom(`bp|done|${day}`)
    m.answers = ts.map(t => {
      const g = simGuess(t, rr, 0.22, 0)
      return {guess: g, truth: t.truth, points: points(t, g)}
    })
  }
  return m
}

const answered = (m: Mock): number => m.answers.filter(Boolean).length

function stateRsp(m: Mock): StateRsp {
  const done = answered(m) === m.ts.length
  const withCrowd = crowdMode(m)
  const crowd = m.ts.map((t, i) =>
    withCrowd && m.answers[i] ? crowdOf(t, m.sims, i) : null,
  )
  const total = m.answers.reduce((s, a) => s + (a?.points ?? 0), 0)
  let percentile: number | null = null
  if (done && withCrowd) {
    percentile = m.sims.filter(s => s.total < total).length / m.sims.length
  }
  const bias: BiasRow[] = answered(m)
    ? TYPES.map(type => {
        const own = m.ts.findIndex(t => t.type === type)
        const a = m.answers[own]
        const base = {count: -0.09, share: 4, angle: 5, length: 0.07, area: -0.11}[type]
        const today = a ? signed(m.ts[own] as MockTask, a.guess) : 0
        return {type, bias: (base * 13 + today) / 14, days: 14}
      })
    : []
  const yday = m.mode === 'first' ? null : yesterdayResult(addDays(m.day, -1), 60)
  const next = new Date(`${addDays(m.day, 1)}T00:00:00.000Z`).toISOString()
  return {
    day: m.day,
    dayNo: dayNo(m.day),
    tasks: m.ts.map(({truth: _t, ...t}) => t),
    playersToday: (withCrowd ? 40 : 0) + (answered(m) ? 1 : 0),
    nextAt: next,
    me: {
      username: 'demo_player',
      answers: m.answers,
      streak: done ? 4 : 3,
      bias,
      percentile,
    },
    crowd,
    result: yday?.res ?? null,
    myResult: m.mode === 'morning' || m.mode === 'done' || m.mode === '' ? (yday?.mine ?? null) : null,
  }
}

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export async function mockRequest(
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
): Promise<{status: number; body: unknown}> {
  await wait(120)
  mock ??= init()
  const m = mock
  if (method === 'GET' && url === Endpoint.State) return {status: 200, body: stateRsp(m)}
  if (method === 'POST' && url === Endpoint.Guess) {
    const {task, guess} = body as GuessReq
    const t = m.ts[task]
    if (!t) return {status: 409, body: 'bad-task'}
    if (m.mode === 'stale') {
      m.answers[task] = {guess: t.truth, truth: t.truth, points: 100}
      return {status: 409, body: 'already-answered'}
    }
    if (m.answers[task]) return {status: 409, body: 'already-answered'}
    if (!Number.isFinite(guess) || guess < t.min || guess > t.max) {
      return {status: 409, body: 'out-of-range'}
    }
    m.answers[task] = {guess, truth: t.truth, points: points(t, guess)}
    return {status: 200, body: stateRsp(m)}
  }
  if (method === 'POST' && (url === Endpoint.Comment || url === Endpoint.Subscribe)) {
    return {status: 200, body: {ok: true}}
  }
  return {status: 404, body: 'not-found'}
}
