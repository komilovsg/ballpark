import {redis} from '@devvit/web/server'
import {
  type Answer,
  BINS,
  type BiasRow,
  CROWD_MIN,
  type Crowd,
  type DayResult,
  type GuessError,
  type StateRsp,
  type Task,
  type TaskType,
} from '../shared/api.ts'
import {
  addDays,
  dayNo,
  histogram,
  median,
  scoreOf,
  signedError,
  TYPES,
  tasksFor,
  truthOf,
} from '../shared/tasks.ts'
import {getJson, Key, setJson} from './db.ts'
import {
  dayTitle,
  postFirst,
  setFlairs,
  submit,
  summaryComment,
  summaryText,
} from './social.ts'

const DAY_MS = 864e5
const LOCK_MS = 120_000
const BIAS_DAYS = 14
const BEAT_FLAIR_CAP = 50
const TASKS = 5

export const utcDay = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10)

export function nextAt(now: number = Date.now()): string {
  return new Date(Math.floor(now / DAY_MS) * DAY_MS + DAY_MS).toISOString()
}

const isDay = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// ---------------------------------------------------------------------------
// Per-user data

type Streak = {lastDay: string; count: number}
type BiasStore = {[t in TaskType]?: {d: string; e: number}[]}

async function streakOf(username: string, today: string): Promise<number> {
  const s = await getJson<Streak>(Key.streak(username))
  if (!s) return 0
  return s.lastDay === today || s.lastDay === addDays(today, -1) ? s.count : 0
}

async function bumpStreak(username: string, day: string): Promise<void> {
  const s = await getJson<Streak>(Key.streak(username))
  if (s?.lastDay === day) return
  const count = s?.lastDay === addDays(day, -1) ? s.count + 1 : 1
  await setJson(Key.streak(username), {lastDay: day, count})
}

async function recordBias(
  username: string,
  day: string,
  tasks: Task[],
  guesses: number[],
): Promise<void> {
  const store = (await getJson<BiasStore>(Key.bias(username))) ?? {}
  tasks.forEach((t, i) => {
    const list = (store[t.type] ?? []).filter(x => x.d !== day)
    list.push({d: day, e: signedError(t, guesses[i] as number)})
    list.sort((a, b) => (a.d < b.d ? -1 : 1))
    store[t.type] = list.slice(-BIAS_DAYS)
  })
  await setJson(Key.bias(username), store)
}

async function biasRows(username: string): Promise<BiasRow[]> {
  const store = await getJson<BiasStore>(Key.bias(username))
  if (!store) return []
  const rows: BiasRow[] = []
  for (const type of TYPES) {
    const list = store[type]
    if (!list?.length) continue
    rows.push({
      type,
      bias: list.reduce((a, x) => a + x.e, 0) / list.length,
      days: list.length,
    })
  }
  return rows
}

/** The user's guess per task for a day; null where unanswered. */
async function myGuesses(
  username: string,
  day: string,
): Promise<(number | null)[]> {
  const out: (number | null)[] = []
  for (let i = 0; i < TASKS; i++) {
    const raw = await redis.hGet(Key.answers(day, i), username)
    out.push(raw === undefined ? null : Number(raw))
  }
  return out
}

const toAnswer = (t: Task, guess: number | null): Answer | null =>
  guess === null ? null : {guess, truth: truthOf(t), points: scoreOf(t, guess)}

/** Day totals and per-user guesses, from the answer hashes. */
async function collect(day: string): Promise<{
  perTask: number[][]
  users: Map<string, (number | undefined)[]>
}> {
  const perTask: number[][] = []
  const users = new Map<string, (number | undefined)[]>()
  for (let i = 0; i < TASKS; i++) {
    const all = await redis.hGetAll(Key.answers(day, i))
    const guesses: number[] = []
    for (const [name, raw] of Object.entries(all)) {
      const g = Number(raw)
      guesses.push(g)
      const row = users.get(name) ?? new Array(TASKS).fill(undefined)
      users.set(name, row)
      row[i] = g
    }
    perTask.push(guesses)
  }
  return {perTask, users}
}

function crowdOf(task: Task, guesses: number[]): Crowd | null {
  if (guesses.length < CROWD_MIN) return null
  const med = median(guesses)
  return {
    n: guesses.length,
    median: med,
    bins: histogram(guesses, task.min, task.max, BINS),
    points: scoreOf(task, med),
  }
}

async function crowdFor(
  day: string,
  i: number,
  task: Task,
): Promise<Crowd | null> {
  const all = await redis.hGetAll(Key.answers(day, i))
  return crowdOf(task, Object.values(all).map(Number))
}

// ---------------------------------------------------------------------------
// State

function totalOf(tasks: Task[], guesses: (number | null)[]): number | null {
  let sum = 0
  for (let i = 0; i < tasks.length; i++) {
    const g = guesses[i]
    if (g === null || g === undefined) return null
    sum += scoreOf(tasks[i] as Task, g)
  }
  return sum
}

/** Record a finished day. Every step is idempotent, so a repeat or a retry is harmless. */
async function finish(
  username: string,
  day: string,
  tasks: Task[],
  guesses: number[],
): Promise<void> {
  const total = totalOf(tasks, guesses) as number
  await redis.zAdd(Key.totals(day), {member: username, score: total})
  await bumpStreak(username, day)
  await recordBias(username, day, tasks, guesses)
}

async function percentileOf(
  day: string,
  username: string,
): Promise<number | null> {
  const rows = await redis.zRange(Key.totals(day), 0, -1, {by: 'rank'})
  const me = rows.find(r => r.member === username)
  if (!me || rows.length < 2) return null
  const lower = rows.filter(r => r.member !== username && r.score < me.score)
  return lower.length / (rows.length - 1)
}

async function resultFor(
  postData: unknown,
  today: string,
): Promise<DayResult | null> {
  const own =
    postData && typeof postData === 'object'
      ? (postData as {day?: unknown}).day
      : undefined
  if (isDay(own)) {
    const r = await getJson<DayResult>(Key.result(own))
    if (r) return r
  }
  return getJson<DayResult>(Key.result(addDays(today, -1)))
}

export async function getState(
  username: string | undefined,
  postData: unknown,
): Promise<StateRsp> {
  const now = Date.now()
  const day = utcDay(now)
  const tasks = tasksFor(day)
  const me = username ?? null

  const guesses = me ? await myGuesses(me, day) : tasks.map(() => null)
  const answers = tasks.map((t, i) => toAnswer(t, guesses[i] ?? null))
  const crowd: (Crowd | null)[] = []
  for (let i = 0; i < tasks.length; i++)
    crowd.push(answers[i] ? await crowdFor(day, i, tasks[i] as Task) : null)

  let percentile: number | null = null
  if (me && answers.every(a => a)) {
    // Heal a finish that crashed before the totals were written.
    if ((await redis.zScore(Key.totals(day), me)) === undefined)
      await finish(me, day, tasks, guesses as number[])
    percentile = await percentileOf(day, me)
  }

  const result = await resultFor(postData, day)
  let myResult: (Answer | null)[] | null = null
  if (result && me) {
    const rt = tasksFor(result.day)
    const g = await myGuesses(me, result.day)
    if (g.some(x => x !== null))
      myResult = rt.map((t, i) => toAnswer(t, g[i] ?? null))
  }

  return {
    day,
    dayNo: dayNo(day),
    tasks,
    playersToday: await redis.hLen(Key.played(day)),
    nextAt: nextAt(now),
    me: {
      username: me,
      answers,
      streak: me ? await streakOf(me, day) : 0,
      bias: me ? await biasRows(me) : [],
      percentile,
    },
    crowd,
    result,
    myResult,
  }
}

// ---------------------------------------------------------------------------
// Guess

export type GuessOutcome =
  | {ok: true; state: StateRsp}
  | {ok: false; error: GuessError | 'bad-request'}

export async function makeGuess(
  username: string | undefined,
  body: unknown,
  postData: unknown,
): Promise<GuessOutcome> {
  if (!username) return {ok: false, error: 'not-logged-in'}
  if (!body || typeof body !== 'object')
    return {ok: false, error: 'bad-request'}
  const {task: ti, guess} = body as {task?: unknown; guess?: unknown}
  const day = utcDay(Date.now())
  const tasks = tasksFor(day)
  if (
    typeof ti !== 'number' ||
    !Number.isInteger(ti) ||
    ti < 0 ||
    ti >= tasks.length
  )
    return {ok: false, error: 'bad-task'}
  const task = tasks[ti] as Task
  if (
    typeof guess !== 'number' ||
    !Number.isInteger(guess) ||
    guess < task.min ||
    guess > task.max
  )
    return {ok: false, error: 'out-of-range'}

  const claimed = await redis.hSetNX(Key.answers(day, ti), username, `${guess}`)
  if (!claimed) return {ok: false, error: 'already-answered'}
  await redis.hSetNX(Key.played(day), username, '1')

  const mine = await myGuesses(username, day)
  if (mine.every(g => g !== null))
    await finish(username, day, tasks, mine as number[])
  return {ok: true, state: await getState(username, postData)}
}

// ---------------------------------------------------------------------------
// Day close

export type CloseSource = 'cron' | 'manual'
export type CloseOutcome =
  | {closed: true; result: DayResult; postId?: `t3_${string}`}
  | {closed: false; reason: string}

/** Build the frozen result of a day from its answers. */
async function freeze(day: string): Promise<DayResult> {
  const tasks = tasksFor(day)
  const {perTask, users} = await collect(day)
  const crowds = tasks.map((t, i) => crowdOf(t, perTask[i] as number[]))
  const allCrowd = crowds.every(c => c)
  const crowdTotal = allCrowd
    ? crowds.reduce((a, c) => a + (c as Crowd).points, 0)
    : null
  const crowdError = allCrowd
    ? tasks.reduce(
        (a, t, i) =>
          a + Math.abs((crowds[i] as Crowd).median - truthOf(t)) / truthOf(t),
        0,
      ) / tasks.length
    : null
  const finished = finishedTotals(tasks, users)
  return {
    day,
    dayNo: dayNo(day),
    players: users.size,
    tasks: tasks.map((t, i) => ({
      type: t.type,
      prompt: t.prompt,
      unit: t.unit,
      min: t.min,
      max: t.max,
      truth: truthOf(t),
      crowd: crowds[i] ?? null,
    })),
    crowdError,
    crowdBeats:
      crowdTotal !== null && finished.length
        ? finished.filter(f => f.p < crowdTotal).length / finished.length
        : null,
    crowdTotal,
    top: finished.slice(0, 3).map(f => ({n: f.n, p: f.p})),
    resolvedAt: new Date().toISOString(),
  }
}

/** Finished players with their day totals, best first, ties by name. */
function finishedTotals(
  tasks: Task[],
  users: Map<string, (number | undefined)[]>,
): {n: string; p: number}[] {
  const out: {n: string; p: number}[] = []
  for (const [n, row] of users) {
    const p = totalOf(
      tasks,
      row.map(g => g ?? null),
    )
    if (p !== null) out.push({n, p})
  }
  return out.sort((a, b) => b.p - a.p || (a.n < b.n ? -1 : 1))
}

/**
 * Close a UTC day once per source. Safe to call again: the result is frozen
 * once, and each Reddit step is skipped once its marker exists, so a run that
 * died half way is finished by the next call. The cron run and the moderator's
 * manual run keep separate markers, so a test close never consumes the
 * scheduled one (the scheduled run replaces a manually frozen result).
 */
export async function closeDay(
  day: string,
  source: CloseSource,
): Promise<CloseOutcome> {
  const lockKey = Key.lock(day)
  const locked = await redis.set(lockKey, '1', {
    nx: true,
    expiration: new Date(Date.now() + LOCK_MS),
  })
  if (!locked) return {closed: false, reason: 'already being closed'}
  try {
    const froze = await redis.hGetAll(Key.froze(day))
    const reuse = source === 'cron' ? froze.cron : froze.manual || froze.cron
    let result = reuse ? await getJson<DayResult>(Key.result(day)) : null
    if (!result) {
      result = await freeze(day)
      await setJson(Key.result(day), result)
      await redis.hSet(Key.froze(day), {[source]: '1'})
    }

    const socialKey = Key.social(day, source)
    const done = await redis.hGetAll(socialKey)
    let postId = done.post as `t3_${string}` | undefined
    if (!postId) {
      const post = await submit(
        dayTitle(result.dayNo + 1, result),
        {day},
        summaryText(result),
      )
      if (post) {
        postId = post.id
        await redis.hSet(socialKey, {post: postId})
      }
    }
    if (postId && !done.comment)
      if (await summaryComment(postId, summaryText(result)))
        await redis.hSet(socialKey, {comment: '1'})
    if (!done.flairs && (await flairsFor(day, result)))
      await redis.hSet(socialKey, {flairs: '1'})
    return {closed: true, result, postId}
  } finally {
    await redis.del(lockKey)
  }
}

/** True when there is nothing left to set or all flairs landed. */
async function flairsFor(day: string, r: DayResult): Promise<boolean> {
  const tasks = tasksFor(day)
  const {users} = await collect(day)
  const ranked = finishedTotals(tasks, users)
  const flairs: {username: string; text: string}[] = []
  const first = ranked[0]
  if (first)
    flairs.push({username: first.n, text: `Sharpest eye · #${r.dayNo}`})
  if (r.crowdTotal !== null) {
    const crowdTotal = r.crowdTotal
    ranked
      .filter(x => x.p > crowdTotal && x.n !== first?.n)
      .slice(0, BEAT_FLAIR_CAP)
      .forEach(x => {
        flairs.push({username: x.n, text: `Beat the crowd · #${r.dayNo}`})
      })
  }
  if (!flairs.length) return true
  return setFlairs(flairs)
}

/** The day the scheduler closes: the one that just ended, tolerant of an early or late run. */
export function dayJustEnded(now: number = Date.now()): string {
  return utcDay(Math.round(now / DAY_MS) * DAY_MS - DAY_MS)
}

/** Post for the current day without a result, for the menu and the install trigger. */
export function postToday() {
  return postFirst(dayNo(utcDay(Date.now())))
}
