import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo, Server} from 'node:net'
import {after, before, beforeEach, test} from 'node:test'
import {type Context, reddit, redis, runWithContext} from '@devvit/web/server'
import {
  type DayResult,
  Endpoint,
  type ErrorRsp,
  type StateRsp,
} from '../shared/api.ts'
import {scoreOf, tasksFor, truthOf} from '../shared/tasks.ts'

// ---------------------------------------------------------------------------
// In-memory Redis with the semantics the server relies on.

type Val =
  | {t: 'str'; v: string}
  | {t: 'hash'; v: Map<string, string>}
  | {t: 'zset'; v: Map<string, number>}

function must<T>(v: T | undefined): T {
  assert.ok(v !== undefined)
  return v
}

const store = new Map<string, Val>()
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

function hashOf(key: string, create: boolean): Map<string, string> | undefined {
  const val = store.get(key)
  if (val?.t === 'hash') return val.v
  if (!create) return undefined
  const v = new Map<string, string>()
  store.set(key, {t: 'hash', v})
  return v
}

function zsetOf(key: string, create: boolean): Map<string, number> | undefined {
  const val = store.get(key)
  if (val?.t === 'zset') return val.v
  if (!create) return undefined
  const v = new Map<string, number>()
  store.set(key, {t: 'zset', v})
  return v
}

function hSetNow(key: string, fields: {[f: string]: string}): number {
  const h = must(hashOf(key, true))
  let added = 0
  for (const [f, v] of Object.entries(fields)) {
    if (!h.has(f)) added++
    h.set(f, v)
  }
  return added
}

const fake = {
  async get(key: string) {
    await tick()
    const val = store.get(key)
    return val?.t === 'str' ? val.v : undefined
  },
  async set(key: string, value: string, opts?: {nx?: boolean}) {
    await tick()
    if (opts?.nx && store.has(key)) return ''
    store.set(key, {t: 'str', v: value})
    return 'OK'
  },
  async del(...keys: string[]) {
    await tick()
    for (const k of keys) store.delete(k)
  },
  async hGet(key: string, field: string) {
    await tick()
    return hashOf(key, false)?.get(field)
  },
  async hGetAll(key: string) {
    await tick()
    return Object.fromEntries(hashOf(key, false) ?? [])
  },
  async hLen(key: string) {
    await tick()
    return hashOf(key, false)?.size ?? 0
  },
  async hSet(key: string, fields: {[f: string]: string}) {
    await tick()
    return hSetNow(key, fields)
  },
  async hSetNX(key: string, field: string, value: string) {
    await tick()
    if (hashOf(key, false)?.has(field)) return 0
    return hSetNow(key, {[field]: value})
  },
  async zAdd(key: string, ...members: {member: string; score: number}[]) {
    await tick()
    const z = must(zsetOf(key, true))
    for (const m of members) z.set(m.member, m.score)
    return members.length
  },
  async zScore(key: string, member: string) {
    await tick()
    return zsetOf(key, false)?.get(member)
  },
  async zRange(
    key: string,
    start: number,
    stop: number,
    opts?: {by: string; reverse?: boolean},
  ) {
    await tick()
    const rows = [...(zsetOf(key, false) ?? [])]
      .map(([member, score]) => ({member, score}))
      .sort((a, b) => a.score - b.score || (a.member < b.member ? -1 : 1))
    if (opts?.reverse) rows.reverse()
    return rows.slice(start, stop < 0 ? rows.length + stop + 1 : stop + 1)
  },
}

// ---------------------------------------------------------------------------
// Reddit stubs.

type Post = {
  id: string
  title: string
  postData: unknown
  text: string
  stickied: boolean
}
const posts: Post[] = []
const comments: {id: string; text: string; runAs?: string; sticky: boolean}[] =
  []
const flairs: {username: string; text?: string}[] = []
let subscribed = 0
let redditDown = false
const down = () => {
  if (redditDown) throw Error('reddit is down')
}

const fakeReddit = {
  async submitCustomPost(opts: {
    title: string
    postData?: unknown
    textFallback?: {text: string}
  }) {
    down()
    const post: Post = {
      id: `t3_p${posts.length + 1}`,
      title: opts.title,
      postData: opts.postData,
      text: opts.textFallback?.text ?? '',
      stickied: false,
    }
    posts.push(post)
    return {
      id: post.id,
      url: `https://reddit.com/${post.id}`,
      sticky: async () => {
        post.stickied = true
      },
    }
  },
  async submitComment(opts: {id: string; text: string; runAs?: string}) {
    down()
    const rec = {...opts, sticky: false}
    comments.push(rec)
    // Unapproved apps post user comments as the app account.
    return {
      authorName: 'ballpark-daily',
      distinguish: async () => {
        rec.sticky = true
      },
      edit: async (e: {text: string}) => {
        rec.text = e.text
      },
    }
  },
  async setUserFlair(opts: {username: string; text?: string}) {
    down()
    flairs.push(opts)
  },
  async subscribeToCurrentSubreddit() {
    down()
    subscribed++
  },
}

// ---------------------------------------------------------------------------
// Server under test.

let server: Server
let serverURL: string
const saved = new Map<string, unknown>()
const realNow = Date.now
let nowMs = 0
const at = (iso: string) => {
  nowMs = Date.parse(iso)
}

before(async () => {
  for (const [name, fn] of Object.entries(fake)) {
    saved.set(
      `redis.${name}`,
      (redis as unknown as Record<string, unknown>)[name],
    )
    ;(redis as unknown as Record<string, unknown>)[name] = fn
  }
  for (const [name, fn] of Object.entries(fakeReddit)) {
    saved.set(
      `reddit.${name}`,
      (reddit as unknown as Record<string, unknown>)[name],
    )
    ;(reddit as unknown as Record<string, unknown>)[name] = fn
  }
  Date.now = () => nowMs
  const {onReq} = await import('./server.ts')
  server = createServer(async (req, rsp) => {
    const user = req.headers['x-user']
    const postData = req.headers['x-post-data']
    await runWithContext(
      {
        appName: 'ballpark-daily',
        appSlug: 'ballpark-daily',
        subredditName: 'ballpark_dev',
        postId: 't3_123',
        userId: user ? 't2_1' : undefined,
        username: typeof user === 'string' ? user : undefined,
        postData:
          typeof postData === 'string' ? JSON.parse(postData) : undefined,
        metadata: {},
      } as unknown as Context,
      () => onReq(req, rsp),
    )
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  serverURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  Date.now = realNow
  for (const [path, fn] of saved) {
    const [obj, name] = path.split('.') as [string, string]
    const target = (obj === 'redis' ? redis : reddit) as unknown as Record<
      string,
      unknown
    >
    target[name] = fn
  }
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close(err => (err ? reject(err) : resolve()))
  })
})

const DAY = '2026-12-20'
const DAY_NO = 13

beforeEach(() => {
  store.clear()
  posts.length = 0
  comments.length = 0
  flairs.length = 0
  subscribed = 0
  redditDown = false
  at(`${DAY}T10:00:00Z`)
})

type Call = {user?: string; body?: unknown; postData?: unknown}

async function call<T>(
  path: string,
  opts: Call = {},
): Promise<{status: number; json: T}> {
  const method = opts.body === undefined ? 'GET' : 'POST'
  const headers: Record<string, string> = {'Content-Type': 'application/json'}
  if (opts.user) headers['x-user'] = opts.user
  if (opts.postData) headers['x-post-data'] = JSON.stringify(opts.postData)
  const rsp = await fetch(`${serverURL}/${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  return {status: rsp.status, json: (await rsp.json()) as T}
}

const state = (user?: string, postData?: unknown) =>
  call<StateRsp>(Endpoint.State, {user, postData})
const guess = (user: string | undefined, task: number, g: unknown) =>
  call<StateRsp | ErrorRsp>(Endpoint.Guess, {user, body: {task, guess: g}})
const cron = () => call<object>(Endpoint.OnSchedulerDay, {body: {}})
const menuClose = () =>
  call<{showToast: {text: string}}>(Endpoint.OnMenuCloseDay, {body: {}})

const tasks = () => tasksFor(DAY)
const truths = () => tasks().map(truthOf)

/** Play all five tasks with a guess function of the truth. */
async function playAll(
  user: string,
  f: (truth: number, i: number) => number = t => t,
): Promise<StateRsp> {
  let last: StateRsp | undefined
  for (const [i, t] of truths().entries()) {
    const r = await guess(user, i, f(t, i))
    assert.equal(r.status, 200, JSON.stringify(r.json))
    last = r.json as StateRsp
  }
  return must(last)
}

const resultOf = (day: string): DayResult => {
  const val = store.get(`result:${day}`)
  assert.ok(val?.t === 'str')
  return JSON.parse(val.v)
}

// ---------------------------------------------------------------------------

test('state shows the day and hides truth and crowd before answering', async () => {
  const {status, json} = await state('ann')
  assert.equal(status, 200)
  assert.equal(json.day, DAY)
  assert.equal(json.dayNo, DAY_NO)
  assert.equal(json.tasks.length, 5)
  assert.equal(json.nextAt, '2026-12-21T00:00:00.000Z')
  assert.deepEqual(json.me.answers, [null, null, null, null, null])
  assert.deepEqual(json.crowd, [null, null, null, null, null])
  assert.equal(json.result, null)
  assert.equal(json.myResult, null)
  assert.equal(json.me.username, 'ann')
  const raw = JSON.stringify(json)
  assert.ok(!raw.includes('"truth"'))
  const anon = (await state()).json
  assert.equal(anon.me.username, null)
  assert.equal(anon.me.streak, 0)
})

test('guess requires login and a valid task and value', async () => {
  const r0 = await guess(undefined, 0, 5)
  assert.equal(r0.status, 401)
  assert.equal((r0.json as ErrorRsp).error, 'not-logged-in')
  for (const bad of [5, -1, 1.5, 'x'])
    assert.equal(
      ((await guess('ann', bad as number, 5)).json as ErrorRsp).error,
      'bad-task',
    )
  const t0 = tasks()[0] as {max: number; min: number}
  for (const bad of [t0.max + 1, t0.min - 1, 2.5, '7', null, Number.NaN]) {
    const r = await guess('ann', 0, bad)
    assert.equal(r.status, 409)
    assert.equal((r.json as ErrorRsp).error, 'out-of-range')
  }
  const rb = await call<ErrorRsp>(Endpoint.Guess, {user: 'ann', body: 'nope'})
  assert.equal(rb.status, 400)
  assert.equal((await state('ann')).json.playersToday, 0)
})

test('a locked answer reveals truth and points; second answer is refused', async () => {
  const truth = truths()[0] as number
  const r = await guess('ann', 0, truth)
  assert.equal(r.status, 200)
  const s = r.json as StateRsp
  assert.deepEqual(s.me.answers[0], {guess: truth, truth, points: 100})
  assert.equal(s.me.answers[1], null)
  assert.equal(s.playersToday, 1)
  assert.equal(s.me.streak, 0)
  const again = await guess('ann', 0, truth + 1)
  assert.equal(again.status, 409)
  assert.equal((again.json as ErrorRsp).error, 'already-answered')
  assert.equal(
    ((await state('ann')).json.me.answers[0] as {guess: number}).guess,
    truth,
  )
})

test('concurrent duplicate answers: exactly one wins', async () => {
  const rs = await Promise.all([3, 4, 5, 6, 7, 8].map(g => guess('ann', 1, g)))
  assert.equal(rs.filter(r => r.status === 200).length, 1)
  assert.equal(rs.filter(r => r.status === 409).length, 5)
  const s = (await state('ann')).json
  assert.equal(s.playersToday, 1)
  const won = s.me.answers[1] as {guess: number}
  assert.ok([3, 4, 5, 6, 7, 8].includes(won.guess))
})

test('crowd shows from 3 answers, only to those who answered', async () => {
  await guess('a', 2, 10)
  await guess('b', 2, 20)
  assert.equal((await state('a')).json.crowd[2], null)
  await guess('c', 2, 30)
  const sa = (await state('a')).json
  const crowd = sa.crowd[2]
  assert.ok(crowd)
  assert.equal(crowd.n, 3)
  assert.equal(crowd.median, 20)
  assert.equal(crowd.bins.length, 24)
  assert.equal(
    crowd.bins.reduce((x, y) => x + y, 0),
    3,
  )
  assert.equal(crowd.points, scoreOf(tasks()[2] as never, 20))
  assert.equal(sa.crowd[0], null)
  const sd = (await state('d')).json
  assert.equal(sd.crowd[2], null)
  assert.equal(sd.playersToday, 3)
})

test('fifth answer finishes the day: totals, streak, bias, percentile', async () => {
  const s = await playAll('ann')
  const totals = store.get(`totals:${DAY}`)
  assert.ok(totals?.t === 'zset')
  assert.equal(totals.v.get('ann'), 500)
  assert.equal(s.me.streak, 1)
  assert.equal(s.me.bias.length, 5)
  for (const b of s.me.bias) assert.equal(b.bias, 0)
  assert.equal(s.me.percentile, null)
  const lower = await playAll('bob', t => t + 2)
  assert.equal(lower.me.percentile, 0)
  assert.equal((await state('ann')).json.me.percentile, 1)
  assert.equal((await state('ann')).json.playersToday, 2)
})

test('streak counts consecutive days and resets after a gap', async () => {
  await playAll('ann')
  at('2026-12-21T09:00:00Z')
  const two = tasksFor('2026-12-21').map(truthOf)
  let s!: StateRsp
  for (const [i, t] of two.entries())
    s = (await guess('ann', i, t + 1)).json as StateRsp
  assert.equal(s.me.streak, 2)
  assert.equal(
    s.me.bias.every(b => b.days === 2),
    true,
  )
  at('2026-12-24T09:00:00Z')
  assert.equal((await state('ann')).json.me.streak, 0)
  for (const [i, t] of tasksFor('2026-12-24').map(truthOf).entries())
    s = (await guess('ann', i, t)).json as StateRsp
  assert.equal(s.me.streak, 1)
})

test('bias keeps the last 14 days per type and is signed', async () => {
  for (let d = 0; d < 16; d++) {
    const day = `2027-01-${String(d + 1).padStart(2, '0')}`
    at(`${day}T08:00:00Z`)
    for (const [i, t] of tasksFor(day).entries()) {
      const truth = truthOf(t)
      await guess('ann', i, Math.min(t.max, truth + 3))
    }
  }
  const s = (await state('ann')).json
  assert.equal(s.me.streak, 16)
  for (const b of s.me.bias) {
    assert.equal(b.days, 14)
    assert.ok(b.bias > 0)
  }
  const angle = s.me.bias.find(b => b.type === 'angle')
  assert.ok(angle && Math.abs(angle.bias - 3) < 1e-9)
})

test('finish heals missing totals on the next state read', async () => {
  await playAll('ann')
  store.delete(`totals:${DAY}`)
  const s = (await state('ann')).json
  assert.equal(s.me.percentile, null)
  assert.equal(store.has(`totals:${DAY}`), true)
})

test('close day: freezes result, posts once, idempotent', async () => {
  await playAll('aaa')
  await playAll('bbb', t => t + 1)
  await playAll('ccc', t => t + 1)
  at('2026-12-21T00:00:05Z')
  assert.equal((await cron()).status, 200)
  const first = resultOf(DAY)
  assert.equal(first.players, 3)
  assert.equal(first.dayNo, DAY_NO)
  assert.equal(first.tasks.length, 5)
  assert.ok(first.crowdTotal !== null && first.crowdError !== null)
  assert.equal(posts.length, 1)
  const post = posts[0] as Post
  assert.match(
    post.title,
    /^Ballpark #14 — five quick guesses · yesterday the crowd was \d+\.\d% off$/,
  )
  assert.deepEqual(post.postData, {day: DAY})
  assert.ok(post.stickied && post.text.length > 0)
  assert.equal(comments.length, 1)
  assert.equal(comments[0]?.runAs, 'APP')
  assert.ok(comments[0]?.sticky)
  assert.match(comments[0]?.text ?? '', /u\/aaa/)
  await cron()
  await cron()
  assert.equal(posts.length, 1)
  assert.equal(comments.length, 1)
  assert.equal(resultOf(DAY).resolvedAt, first.resolvedAt)
  // The new day's state shows yesterday's result with my answers.
  const s = (await state('aaa')).json
  assert.equal(s.day, '2026-12-21')
  assert.equal(s.result?.day, DAY)
  assert.equal(s.myResult?.length, 5)
  assert.equal(s.myResult?.[0]?.points, 100)
  assert.deepEqual(s.me.answers, [null, null, null, null, null])
  assert.equal((await state('nobody')).json.myResult, null)
  // A morning post shows its own day even once a newer result exists.
  const own = (await state('aaa', {day: DAY})).json
  assert.equal(own.result?.day, DAY)
})

test('concurrent close runs create one post', async () => {
  await playAll('aaa')
  at('2026-12-21T00:00:05Z')
  await Promise.all([cron(), cron(), cron()])
  assert.equal(posts.length, 1)
})

test('crash after the result was stored: retry finishes the Reddit side', async () => {
  await playAll('aaa')
  at('2026-12-21T00:00:05Z')
  redditDown = true
  assert.equal((await cron()).status, 200)
  assert.ok(resultOf(DAY))
  assert.equal(posts.length, 0)
  const frozen = resultOf(DAY).resolvedAt
  redditDown = false
  await cron()
  assert.equal(posts.length, 1)
  assert.equal(comments.length, 1)
  assert.ok(flairs.some(f => f.username === 'aaa'))
  assert.equal(resultOf(DAY).resolvedAt, frozen)
  await cron()
  assert.equal(posts.length, 1)
  assert.equal(comments.length, 1)
})

test('a half-done close resumes: post exists, comment and flairs are retried', async () => {
  await playAll('aaa')
  at('2026-12-21T00:00:05Z')
  await call(Endpoint.OnSchedulerDay, {body: {}})
  const key = `social:${DAY}:cron`
  const marks = store.get(key)
  assert.ok(marks?.t === 'hash')
  marks.v.delete('comment')
  marks.v.delete('flairs')
  const flairCount = flairs.length
  await cron()
  assert.equal(posts.length, 1)
  assert.equal(comments.length, 2)
  assert.ok(flairs.length > flairCount)
})

test('manual close does not consume the scheduled close', async () => {
  await playAll('aaa')
  const m = await menuClose()
  assert.match(m.json.showToast.text, /closed/)
  assert.equal(posts.length, 1)
  assert.equal(resultOf(DAY).players, 1)
  await menuClose()
  assert.equal(posts.length, 1)
  // More players join before midnight; the cron run still closes the day.
  await playAll('bbb')
  at('2026-12-21T00:00:02Z')
  await cron()
  assert.equal(posts.length, 2)
  assert.equal(resultOf(DAY).players, 2)
  await cron()
  assert.equal(posts.length, 2)
})

test('an early cron run still closes the day that is ending', async () => {
  await playAll('aaa')
  at('2026-12-20T23:59:50Z')
  await cron()
  assert.equal(resultOf(DAY).players, 1)
})

test('flairs follow day totals against the crowd total', async () => {
  const off = (t: number) => t + Math.max(2, Math.round(t * 0.1))
  await playAll('aaa')
  await playAll('bbb')
  await playAll('ccc', off)
  await playAll('ddd', off)
  await playAll('eee', off)
  at('2026-12-21T00:00:05Z')
  await cron()
  const r = resultOf(DAY)
  assert.ok(r.crowdTotal !== null && r.crowdTotal < 500)
  assert.equal(r.players, 5)
  assert.equal(r.crowdBeats, 0)
  assert.deepEqual(
    r.top.map(t => t.n),
    ['aaa', 'bbb', 'ccc'],
  )
  assert.equal(r.top[0]?.p, 500)
  assert.deepEqual(flairs.map(f => `${f.username}:${f.text}`).sort(), [
    `aaa:Sharpest eye · #${DAY_NO}`,
    `bbb:Beat the crowd · #${DAY_NO}`,
  ])
  assert.ok(r.crowdError !== null && r.crowdError > 0)
  for (const t of r.tasks) assert.ok(t.crowd && t.crowd.n === 5)
})

test('crowdBeats is the share of players below the crowd total', async () => {
  const off = (t: number) => t + Math.max(2, Math.round(t * 0.1))
  await playAll('aaa')
  await playAll('bbb', off)
  await playAll('ccc', off)
  await playAll('ddd', off)
  // Two players far off: below the crowd total.
  await playAll('eee', (t, i) => (i % 2 ? 0 : (tasks()[i]?.max ?? t)))
  at('2026-12-21T00:00:05Z')
  await cron()
  const r = resultOf(DAY)
  assert.ok(r.crowdTotal !== null)
  const below = r.crowdBeats
  assert.equal(below, 1 / 5)
})

test('no flairs without a crowd, but the sharpest player still gets one', async () => {
  await playAll('aaa')
  await playAll('bbb', t => t + 1)
  at('2026-12-21T00:00:05Z')
  await cron()
  const r = resultOf(DAY)
  assert.ok(r.tasks.every(t => t.crowd === null))
  assert.equal(r.crowdTotal, null)
  assert.equal(r.crowdError, null)
  assert.equal(r.crowdBeats, null)
  assert.deepEqual(
    flairs.map(f => f.username),
    ['aaa'],
  )
  assert.doesNotMatch(posts[0]?.title ?? '', /crowd/)
})

test('a day with no players still closes and posts', async () => {
  at('2026-12-21T00:00:05Z')
  await cron()
  const r = resultOf(DAY)
  assert.equal(r.players, 0)
  assert.deepEqual(r.top, [])
  assert.equal(r.crowdError, null)
  assert.equal(posts.length, 1)
  assert.equal(posts[0]?.title, 'Ballpark #14 — five quick guesses')
  assert.equal(flairs.length, 0)
  await cron()
  assert.equal(posts.length, 1)
})

test('reddit failures never break state or guesses', async () => {
  redditDown = true
  const s = await playAll('aaa')
  assert.equal(s.me.streak, 1)
  assert.equal((await state('aaa')).status, 200)
  const c = await call<ErrorRsp>('api/comment', {
    user: 'aaa',
    body: {text: 'hi'},
  })
  assert.equal(c.status, 502)
  const sub = await call<ErrorRsp>(Endpoint.Subscribe, {
    user: 'aaa',
    body: {},
  })
  assert.equal(sub.status, 502)
  at('2026-12-21T00:00:05Z')
  assert.equal((await menuClose()).status, 200)
  assert.equal((await cron()).status, 200)
  assert.equal(resultOf(DAY).players, 1)
})

test('comment is trimmed, runs as the user and is signed when posted by the app', async () => {
  const long = `  ${'x'.repeat(600)}  `
  const r = await call<{ok: boolean}>(Endpoint.Comment, {
    user: 'ann',
    body: {text: long},
  })
  assert.equal(r.status, 200)
  assert.equal(comments.length, 1)
  assert.equal(comments[0]?.runAs, 'USER')
  assert.equal(comments[0]?.id, 't3_123')
  assert.equal(comments[0]?.text, `**u/ann:** ${'x'.repeat(500)}`)
  const empty = await call<ErrorRsp>(Endpoint.Comment, {
    user: 'ann',
    body: {text: '   '},
  })
  assert.equal(empty.status, 400)
  const sub = await call<{ok: boolean}>(Endpoint.Subscribe, {
    user: 'ann',
    body: {},
  })
  assert.equal(sub.status, 200)
  assert.equal(subscribed, 1)
})

test('install trigger and new-post menu create a post for today', async () => {
  assert.equal((await call(Endpoint.OnAppInstall, {body: {}})).status, 200)
  assert.equal(posts.length, 1)
  assert.equal(posts[0]?.title, `Ballpark #${DAY_NO} — five quick guesses`)
  const m = await call<{showToast: unknown; navigateTo: string}>(
    Endpoint.OnMenuNewPost,
    {body: {}},
  )
  assert.equal(posts.length, 2)
  assert.match(m.json.navigateTo, /t3_p2/)
  redditDown = true
  const bad = await call<{showToast: string}>(Endpoint.OnMenuNewPost, {
    body: {},
  })
  assert.equal(bad.status, 200)
})

test('wrong method is 404', async () => {
  const rsp = await fetch(`${serverURL}/${Endpoint.Guess}`)
  assert.equal(rsp.status, 404)
})
