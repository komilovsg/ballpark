import assert from 'node:assert/strict'
import {test} from 'node:test'
import {boxFit} from '../client/draw.ts'
import type {Task, TaskType} from '../shared/api.ts'
import {addDays, TYPES, tasksFor, truthOf} from '../shared/tasks.ts'
import {measure, measureReveal, render} from './stimulus.ts'

const START = '2026-12-07'
const DAYS = 60
// Portrait phone, wide letterboxed stage, near-square stage.
const SIZES: [number, number][] = [
  [390, 292],
  [600, 300],
  [300, 300],
]

function all(): Task[] {
  return Array.from({length: DAYS}, (_, i) =>
    tasksFor(addDays(START, i)),
  ).flat()
}

test('box fit is uniform and centred', () => {
  for (const [w, h] of SIZES) {
    const f = boxFit(w, h)
    assert.ok(f.scale * (4 / 3) <= w + 1e-9 && f.scale <= h + 1e-9)
    assert.ok(Math.abs(f.ox * 2 + f.scale * (4 / 3) - w) < 1e-9)
    assert.ok(Math.abs(f.oy * 2 + f.scale - h) < 1e-9)
  }
})

test('what is drawn matches the truth, at every stage size', () => {
  const tol: {[t in TaskType]: number} = {
    count: 0,
    share: 0.01,
    angle: 0.01,
    length: 0.01,
    area: 0.5,
  }
  for (const t of all())
    for (const [w, h] of SIZES) {
      const m = measure(t, w, h)
      const truth = truthOf(t)
      assert.ok(
        Math.abs(m.value - truth) <= tol[t.type],
        `${t.type} drawn ${m.value} truth ${truth} @${w}x${h}`,
      )
      assert.notEqual(m.detail, 'OUT OF BOX')
    }
})

test('the reveal shows the truth number', () => {
  const tol: {[t in TaskType]: number} = {
    count: 0,
    share: 0.01,
    angle: 0.01,
    length: 0.01,
    area: 0.6,
  }
  for (const t of all()) {
    const v = measureReveal(t)
    const truth = truthOf(t)
    assert.ok(
      Math.abs(v - truth) <= tol[t.type],
      `${t.type} reveal ${v} truth ${truth}`,
    )
  }
})

test('stimulus is labelled so the question cannot be misread', () => {
  for (const t of all()) {
    assert.ok(t.prompt.split(' ').length <= 8, t.prompt)
    const R = render(t, 390, 292)
    const labels = R.texts.map(x => x.str)
    if (t.type === 'length') {
      assert.ok(labels.includes('short') && labels.includes('long'))
      assert.ok(labels.includes('long = 100%'))
      assert.ok(truthOf(t) < 100)
    }
    if (t.type === 'area') {
      assert.ok(labels.includes('1'))
      // the "1 square" caption (about 0.26 wide) stays inside the box
      const cap = R.texts.find(x => x.str === '1 square')
      assert.ok(cap)
      const right = R.S.ox + (4 / 3) * R.S.scale
      assert.ok(cap.x + 0.14 * R.S.scale <= right, 'caption inside box')
      // the unit square clears the shape
      const sq = R.rects.filter(r => r.kind === 'fill').at(-1)
      const poly = R.ops.find(o => o.kind === 'fill' && o.segs.length > 100)
      assert.ok(sq && poly)
      const maxX = Math.max(
        ...poly.segs.map(g => (g as {p: [number, number]}).p[0]),
      )
      assert.ok(sq.x > maxX + 4, 'unit square clear of shape')
    }
    if (t.type === 'angle') {
      // an arc between the rays marks the asked angle
      const arc = R.ops.find(
        o => o.kind === 'stroke' && o.segs.length === 1 && o.segs[0]?.k === 'A',
      )
      assert.ok(arc, 'angle arc')
    }
  }
})

test('day 2026-12-07 is number one', async () => {
  const {dayNo} = await import('../shared/tasks.ts')
  assert.equal(dayNo('2026-12-07'), 1)
  assert.deepEqual(
    [...new Set(tasksFor('2026-12-07').map(t => t.type))].sort(),
    [...TYPES].sort(),
  )
})
