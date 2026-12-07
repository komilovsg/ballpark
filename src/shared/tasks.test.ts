import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import vm from 'node:vm'
import type {Task, TaskType} from './api.ts'
import {
  addDays,
  dayNo,
  histogram,
  median,
  scoreOf,
  signedError,
  TRUTH_RANGE,
  TYPES,
  tasksFor,
  truthOf,
} from './tasks.ts'

const START = '2026-12-08'
const DAYS = 200

function allTasks(): {day: string; tasks: Task[]}[] {
  return Array.from({length: DAYS}, (_, i) => {
    const day = addDays(START, i)
    return {day, tasks: tasksFor(day)}
  })
}

const edgeGuess = (t: Task, truth: number, frac: number): number => {
  const rel = t.type === 'count' || t.type === 'area'
  const tol = rel ? 0.5 : t.type === 'angle' ? 35 : 20
  return rel ? truth * (1 + tol * frac) : truth + tol * frac
}

test('day numbers', () => {
  assert.equal(dayNo('2026-12-07'), 1)
  assert.equal(dayNo('2026-12-08'), 2)
  assert.equal(dayNo('2026-12-20'), 14)
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})

test('deterministic, five distinct types, order varies', () => {
  const orders = new Set<string>()
  for (const {tasks} of allTasks()) {
    assert.equal(tasks.length, 5)
    assert.deepEqual(
      [...new Set(tasks.map(t => t.type))].sort(),
      [...TYPES].sort(),
    )
    orders.add(tasks.map(t => t.type).join())
  }
  assert.ok(orders.size > 20)
  const a = JSON.stringify(tasksFor('2027-03-01'))
  tasksFor('2027-03-02')
  assert.equal(JSON.stringify(tasksFor('2027-03-01')), a)
  assert.notEqual(a, JSON.stringify(tasksFor('2027-03-02')))
})

test('truths stay in range and spread across it', () => {
  const seen: {[t in TaskType]: number[]} = {
    count: [],
    share: [],
    angle: [],
    length: [],
    area: [],
  }
  for (const {tasks} of allTasks())
    for (const t of tasks) {
      const v = truthOf(t)
      const [lo, hi] = TRUTH_RANGE[t.type]
      assert.ok(v >= lo && v <= hi, `${t.type} ${v}`)
      assert.ok(Number.isInteger(v))
      seen[t.type].push(v)
    }
  for (const type of TYPES) {
    const [lo, hi] = TRUTH_RANGE[type]
    const bins = histogram(seen[type], lo, hi + 1, 4)
    for (const n of bins) assert.ok(n >= 20, `${type} bins ${bins}`)
  }
})

test('stimulus data matches the truth', () => {
  for (const {tasks} of allTasks())
    for (const t of tasks) {
      assert.equal(scoreOf(t, truthOf(t)), 100)
      assert.ok(t.max > truthOf(t) && t.min === 0)
      assert.ok(t.showFor === (t.type === 'count' ? 4 : 6))
      for (const v of Object.values(t.params))
        for (const x of [v].flat()) assert.ok(Number.isFinite(x))
    }
})

test('dots never overlap and stay in the box', () => {
  for (const {tasks} of allTasks()) {
    const t = tasks.find(x => x.type === 'count') as Task
    const xs = t.params.xs as number[]
    const ys = t.params.ys as number[]
    const r = t.params.r as number
    const aspect = t.params.aspect as number
    assert.equal(xs.length, ys.length)
    for (let i = 0; i < xs.length; i++) {
      assert.ok((xs[i] as number) >= 0 && (xs[i] as number) <= 1)
      assert.ok((ys[i] as number) >= 0 && (ys[i] as number) <= 1)
      for (let j = i + 1; j < xs.length; j++) {
        const d = Math.hypot(
          ((xs[i] as number) - (xs[j] as number)) * aspect,
          (ys[i] as number) - (ys[j] as number),
        )
        assert.ok(d >= 2 * r, `dots ${i},${j} overlap`)
      }
    }
  }
})

test('score bounds and monotonicity', () => {
  for (const {tasks} of allTasks().slice(0, 40))
    for (const t of tasks) {
      const truth = truthOf(t)
      assert.equal(scoreOf(t, edgeGuess(t, truth, 1)), 0)
      assert.equal(scoreOf(t, edgeGuess(t, truth, 0.5)), 35)
      assert.equal(scoreOf(t, edgeGuess(t, truth, 5)), 0)
      let prev = 101
      for (let g = truth; g <= t.max; g++) {
        const s = scoreOf(t, g)
        assert.ok(Number.isInteger(s) && s >= 0 && s <= 100 && s <= prev)
        prev = s
      }
      prev = 101
      for (let g = truth; g >= 0; g--) {
        const s = scoreOf(t, g)
        assert.ok(s <= prev)
        prev = s
      }
    }
})

test('signed error: relative for count, absolute for angle', () => {
  const t = allTasks()[0]?.tasks as Task[]
  const count = t.find(x => x.type === 'count') as Task
  const angle = t.find(x => x.type === 'angle') as Task
  const c = truthOf(count)
  assert.ok(Math.abs(signedError(count, c * 2) - 1) < 1e-9)
  assert.equal(signedError(angle, truthOf(angle) - 7), -7)
})

test('median and histogram', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([5]), 5)
  assert.ok(Number.isNaN(median([])))
  const h = histogram([0, 1, 5, 9, 10], 0, 10, 5)
  assert.deepEqual(h, [2, 0, 1, 0, 2])
  assert.deepEqual(histogram([-5, 99], 0, 10, 4), [1, 0, 0, 1])
})

// Parity with the prototype core.
const html = readFileSync(
  new URL('../../prototype/ballpark.html', import.meta.url),
  'utf8',
)
const m = html.match(/<script id="core">([\s\S]*?)<\/script>/)
assert.ok(m, 'prototype core not found')
// biome-ignore lint/suspicious/noExplicitAny: the prototype core is untyped script code
const ctx: Record<string, any> = {}
ctx.globalThis = ctx
vm.createContext(ctx)
vm.runInContext(m[1] as string, ctx)
const BP = ctx.BP

test('scoring and truths match the prototype core', () => {
  let checked = 0
  for (let i = 0; i < 40; i++) {
    const day = addDays(START, i)
    const mine = tasksFor(day)
    for (const p of BP.tasks(day)) {
      // length was redefined (short as a % of long) after the prototype
      if (p.type === 'length') continue
      const t = mine.find(x => x.type === p.type) as Task
      assert.equal(truthOf(t), p.truth, `${day} ${p.type} truth`)
      assert.equal(t.max, p.max)
      for (let g = -5; g <= p.max + 20; g++) {
        assert.equal(scoreOf(t, g), BP.score(p, g), `${day} ${p.type} ${g}`)
        checked++
      }
    }
  }
  assert.ok(checked > 20000)
  assert.equal(BP.median([1, 9, 3]), median([1, 9, 3]))
  assert.deepEqual(
    Array.from(BP.histogram([1, 4, 4, 9], 0, 10, 24)),
    histogram([1, 4, 4, 9], 0, 10, 24),
  )
})

test('scoring is forgiving: small misses keep most points', () => {
  const t = (type: TaskType) =>
    tasksFor('2026-12-08').find(x => x.type === type) as Task
  const share = t('share')
  const truth = truthOf(share)
  assert.equal(scoreOf(share, truth + 2), 85)
  assert.equal(scoreOf(share, truth - 2), 85)
  assert.equal(scoreOf(share, truth + 20), 0)
  const angle = t('angle')
  assert.equal(scoreOf(angle, truthOf(angle) + 10) > 50, true)
  const count = t('count')
  assert.equal(scoreOf(count, Math.round(truthOf(count) * 1.1)) > 60, true)
})

test('length: short line as a percentage of the long line, absolute error', () => {
  for (const {tasks} of allTasks()) {
    const t = tasks.find(x => x.type === 'length') as Task
    const len = (a: string, b: string, c: string, d: string) =>
      Math.hypot(
        (t.params[c] as number) - (t.params[a] as number),
        (t.params[d] as number) - (t.params[b] as number),
      )
    const short = len('ax1', 'ay1', 'ax2', 'ay2')
    const long = len('bx1', 'by1', 'bx2', 'by2')
    assert.ok(short < long)
    assert.equal(truthOf(t), Math.round((100 * short) / long))
    assert.equal(t.max, 100)
    assert.equal(signedError(t, truthOf(t) + 7), 7)
    assert.equal(scoreOf(t, truthOf(t) + 20), 0)
  }
})
