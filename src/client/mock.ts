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
import {
  addDays,
  histogram,
  median,
  scoreOf,
  dayNo as sharedDayNo,
  signedError,
  tasksFor,
  truthOf,
} from '../shared/tasks.ts'

export const mockMode = (): string | null =>
  new URLSearchParams(location.search).get('mock')

/** Subreddit shown on the "Join" button in the mock. */
export const MOCK_SUB = 'ballpark_dev'

const TAU = Math.PI * 2
const TYPES: TaskType[] = ['count', 'share', 'angle', 'length', 'area']
type MockTask = Task & {truth: number}
const withTruth = (ts: Task[]): MockTask[] =>
  ts.map(t => ({...t, truth: truthOf(t)}))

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
    h ^= h >>> 16
    return h >>> 0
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
/** Display number: the shared epoch starts tomorrow, so offset it for the mock. */
const dayNo = (date: string): number => sharedDayNo(date) + 12

/* ---------- scoring and crowd ---------- */
const points = (t: MockTask, g: number): number => scoreOf(t, g)
const signed = (t: MockTask, g: number): number => signedError(t, g)

function simGuess(t: MockTask, r: Rng, sd: number, pb: number): number {
  let g: number
  const v = t.truth
  if (r() < 0.04) {
    g =
      t.type === 'share'
        ? r() * 100
        : t.type === 'angle'
          ? v + r.gauss() * 45
          : v * Math.exp(r.gauss() * 0.8)
  } else if (t.type === 'count') {
    g =
      v *
      Math.exp(-0.01 - 0.1 * clamp((v - 50) / 110, 0, 1) + pb + sd * r.gauss())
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
    g =
      v +
      9 * clamp((70 - v) / 60, 0, 1) -
      4 * clamp((v - 120) / 50, 0, 1) +
      pb * 60 +
      sd * 36 * r.gauss()
    if (r() < 0.3) g = Math.round(g / 5) * 5
  }
  return clamp(Math.round(g), t.min, t.max)
}

const ADJ = [
  'mossy',
  'quiet',
  'brisk',
  'amber',
  'plain',
  'salty',
  'nimble',
  'dusty',
  'tidy',
  'sunny',
  'steady',
  'wry',
]
const NOUN = [
  'otter',
  'heron',
  'ledger',
  'compass',
  'sparrow',
  'pencil',
  'walrus',
  'beacon',
  'marmot',
  'anchor',
]

type Sim = {name: string; answers: number[]; total: number}
function crowdSim(date: string, ts: MockTask[], n: number): Sim[] {
  const r = rngFrom(`bp|crowd|${date}`)
  const names = shuffle(
    ADJ.flatMap(a => NOUN.map(x => `${a}_${x}`)),
    r,
  ).slice(0, n)
  return names.map(name => {
    const skill = 0.12 + 0.33 * r() ** 1.3
    const answers = ts.map(t => simGuess(t, r, skill, r.gauss() * 0.06))
    return {
      name,
      answers,
      total: answers.reduce((s, g, i) => s + points(ts[i] as MockTask, g), 0),
    }
  })
}

function crowdOf(t: MockTask, sims: Sim[], i: number): Crowd {
  const ans = sims.map(s => s.answers[i] as number)
  const med = median(ans)
  return {
    n: ans.length,
    median: med,
    bins: histogram(ans, t.min, t.max, BINS),
    points: points(t, med),
  }
}

function yesterdayResult(
  day: string,
  n: number,
): {res: DayResult; mine: Answer[]} {
  const ts = withTruth(tasksFor(day))
  const sims = crowdSim(day, ts, n)
  const crowds = ts.map((t, i) => crowdOf(t, sims, i))
  const crowdTotal = crowds.reduce((s, c) => s + c.points, 0)
  const offSum = crowds.reduce(
    (s, c, i) =>
      s +
      Math.abs(c.median - (ts[i] as MockTask).truth) /
        (ts[i] as MockTask).truth,
    0,
  )
  const top = sims
    .slice()
    .sort((a, b) => b.total - a.total)
    .slice(0, 3)
    .map(s => ({n: s.name, p: s.total}))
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
  yday?: ReturnType<typeof yesterdayResult>
}
let mock: Mock | null = null
const crowdMode = (m: Mock): boolean => m.mode !== 'first'

function init(): Mock {
  const mode = mockMode() ?? ''
  const day = todayUTC()
  const ts = withTruth(tasksFor(day))
  const m: Mock = {
    mode,
    day,
    ts,
    sims: crowdSim(day, ts, 40),
    answers: ts.map(() => null),
  }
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
        const base = {
          count: -0.09,
          share: 4,
          angle: 5,
          length: 0.07,
          area: -0.11,
        }[type]
        const today = a ? signed(m.ts[own] as MockTask, a.guess) : 0
        return {type, bias: (base * 13 + today) / 14, days: 14}
      })
    : []
  if (m.mode !== 'first') m.yday ??= yesterdayResult(addDays(m.day, -1), 60)
  const yday = m.yday ?? null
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
    myResult:
      m.mode === 'morning' || m.mode === 'done' || m.mode === ''
        ? (yday?.mine ?? null)
        : null,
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
  if (method === 'GET' && url === Endpoint.State)
    return {status: 200, body: stateRsp(m)}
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
  if (
    method === 'POST' &&
    (url === Endpoint.Comment || url === Endpoint.Subscribe)
  ) {
    return {status: 200, body: {ok: true}}
  }
  return {status: 404, body: 'not-found'}
}
