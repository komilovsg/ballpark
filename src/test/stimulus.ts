/**
 * Headless renderer for the stimulus drawings: runs the real Stage/draw code
 * against a recording canvas context and measures what was actually drawn, in
 * device pixels, after the client's own box transform.
 */

import {Stage} from '../client/draw.ts'
import type {Task} from '../shared/api.ts'

type M = [number, number, number, number, number, number]
export type Pt = [number, number]
export type Seg =
  | {k: 'M' | 'L'; p: Pt}
  | {k: 'A'; c: Pt; r: number; a0: number; a1: number; ccw: boolean}
export type Op = {
  kind: 'fill' | 'stroke'
  segs: Seg[]
  color: string
  width: number
  alpha: number
}
export type Txt = {str: string; x: number; y: number}
export type Rec = {
  ops: Op[]
  rects: {
    kind: 'fill' | 'stroke'
    color: string
    x: number
    y: number
    w: number
    h: number
  }[]
  texts: Txt[]
  scale: number
  skew: number
}

class Recorder {
  ops: Op[] = []
  rects: Rec['rects'] = []
  texts: Txt[] = []
  skew = 0
  fillStyle = ''
  strokeStyle = ''
  lineWidth = 1
  globalAlpha = 1
  lineCap = ''
  lineJoin = ''
  font = ''
  textAlign = ''
  textBaseline = ''
  m: M = [1, 0, 0, 1, 0, 0]
  stack: M[] = []
  segs: Seg[] = []
  pt(x: number, y: number): Pt {
    const [a, b, c, d, e, f] = this.m
    return [a * x + c * y + e, b * x + d * y + f]
  }
  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) {
    this.m = [a, b, c, d, e, f]
  }
  save() {
    this.stack.push([...this.m])
  }
  restore() {
    this.m = this.stack.pop() ?? this.m
  }
  clearRect() {}
  beginPath() {
    this.segs = []
  }
  closePath() {}
  moveTo(x: number, y: number) {
    this.segs.push({k: 'M', p: this.pt(x, y)})
  }
  lineTo(x: number, y: number) {
    this.segs.push({k: 'L', p: this.pt(x, y)})
  }
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw = false) {
    this.skew = Math.max(this.skew, Math.abs(this.m[0] - this.m[3]))
    this.segs.push({k: 'A', c: this.pt(x, y), r: r * this.m[0], a0, a1, ccw})
  }
  private push(kind: 'fill' | 'stroke') {
    this.ops.push({
      kind,
      segs: [...this.segs],
      color: kind === 'fill' ? this.fillStyle : this.strokeStyle,
      width: this.lineWidth * this.m[0],
      alpha: this.globalAlpha,
    })
  }
  fill() {
    this.push('fill')
  }
  stroke() {
    this.push('stroke')
  }
  clip() {}
  private rect(
    kind: 'fill' | 'stroke',
    x: number,
    y: number,
    w: number,
    h: number,
  ) {
    const a = this.pt(x, y)
    const b = this.pt(x + w, y + h)
    this.rects.push({
      kind,
      color: kind === 'fill' ? this.fillStyle : this.strokeStyle,
      x: a[0],
      y: a[1],
      w: b[0] - a[0],
      h: b[1] - a[1],
    })
  }
  fillRect(x: number, y: number, w: number, h: number) {
    this.rect('fill', x, y, w, h)
  }
  strokeRect(x: number, y: number, w: number, h: number) {
    this.rect('stroke', x, y, w, h)
  }
  fillText(str: string, x: number, y: number) {
    const p = this.pt(x, y)
    this.texts.push({str, x: p[0], y: p[1]})
  }
  strokeText() {}
}

let installed = false
function install(): void {
  if (installed) return
  installed = true
  const g = globalThis as unknown as Record<string, unknown>
  g.window = {addEventListener() {}, devicePixelRatio: 1}
}

/** Render a task exactly as the client does in a w x h stage; p < 0 is the stimulus. */
export function render(
  task: Task,
  w: number,
  h: number,
  p = -1,
): Rec & {S: Stage} {
  install()
  const rec = new Recorder()
  const canvas = {
    parentElement: {clientWidth: w, clientHeight: h},
    width: 0,
    height: 0,
    getContext: () => rec,
  }
  const S = new Stage(canvas as unknown as HTMLCanvasElement)
  S.task = task
  S.mode = p < 0 ? 'stim' : 'reveal'
  S.p = p
  S.resize()
  // keep only what the task drew: ops after the panel frame
  return {
    S,
    ops: rec.ops,
    rects: rec.rects,
    texts: rec.texts,
    scale: S.scale,
    skew: rec.skew,
  }
}

const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const shoelace = (pts: Pt[]): number => {
  let s = 0
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    s +=
      (pts[j] as Pt)[0] * (pts[i] as Pt)[1] -
      (pts[i] as Pt)[0] * (pts[j] as Pt)[1]
  return Math.abs(s) / 2
}
const pts = (o: Op): Pt[] =>
  o.segs.filter(s => s.k !== 'A').map(s => (s as {p: Pt}).p)
const TAU = Math.PI * 2

export type Measured = {value: number; detail: string}

/** What the stimulus actually shows, measured from the drawn geometry. */
export function measure(task: Task, w = 390, h = 292): Measured {
  const R = render(task, w, h)
  const box = {x: 0, y: 0, w: R.S.w, h: R.S.h}
  const inside = (p: Pt, m = 0) =>
    p[0] >= box.x - m &&
    p[0] <= box.x + box.w + m &&
    p[1] >= box.y - m &&
    p[1] <= box.y + box.h + m
  if (R.skew > 1e-9) throw new Error('non-uniform transform')
  if (task.type === 'count') {
    const dots = R.ops.filter(
      o =>
        o.kind === 'fill' &&
        o.segs.length === 1 &&
        o.segs[0]?.k === 'A' &&
        Math.abs((o.segs[0] as {a1: number}).a1 - 0 - TAU) < 1e-6,
    )
    const vis = dots.filter(o => {
      const a = o.segs[0] as {c: Pt; r: number}
      return (
        inside([a.c[0] - a.r, a.c[1] - a.r]) &&
        inside([a.c[0] + a.r, a.c[1] + a.r])
      )
    })
    return {value: vis.length, detail: `${dots.length} dots drawn`}
  }
  if (task.type === 'angle') {
    const rays = R.ops.filter(
      o =>
        o.kind === 'stroke' &&
        o.segs.length === 2 &&
        o.segs[0]?.k === 'M' &&
        o.segs[1]?.k === 'L' &&
        Math.abs(o.width - 2.6) < 1e-6,
    )
    if (rays.length !== 2) throw new Error(`rays ${rays.length}`)
    const [a, b] = rays.map(o => pts(o)) as [Pt[], Pt[]]
    const v = a[0] as Pt
    const u1: Pt = [(a[1] as Pt)[0] - v[0], (a[1] as Pt)[1] - v[1]]
    const u2: Pt = [(b[1] as Pt)[0] - v[0], (b[1] as Pt)[1] - v[1]]
    const cos =
      (u1[0] * u2[0] + u1[1] * u2[1]) / (Math.hypot(...u1) * Math.hypot(...u2))
    return {
      value: (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI,
      detail: 'rays',
    }
  }
  if (task.type === 'length') {
    const segs = R.ops.filter(
      o =>
        o.kind === 'stroke' &&
        o.segs.length === 2 &&
        o.segs[0]?.k === 'M' &&
        o.segs[1]?.k === 'L' &&
        Math.abs(o.width - 3.2) < 1e-6,
    )
    if (segs.length !== 2) throw new Error(`segments ${segs.length}`)
    const lab = (s: string) => R.texts.find(t => t.str === s)
    const A = lab('short')
    const B = lab('long')
    if (!A || !B) throw new Error('no short/long labels')
    const mid = (o: Op): Pt => {
      const p = pts(o)
      return [
        ((p[0] as Pt)[0] + (p[1] as Pt)[0]) / 2,
        ((p[0] as Pt)[1] + (p[1] as Pt)[1]) / 2,
      ]
    }
    const near = (t: Txt) =>
      segs.reduce((best, o) =>
        dist(mid(o), [t.x, t.y]) < dist(mid(best), [t.x, t.y]) ? o : best,
      )
    const sa = near(A)
    const sb = near(B)
    if (sa === sb) throw new Error('short and long label the same segment')
    const len = (o: Op) => dist(pts(o)[0] as Pt, pts(o)[1] as Pt)
    return {value: (100 * len(sa)) / len(sb), detail: 'A/B'}
  }
  if (task.type === 'area') {
    const poly = R.ops.find(o => o.kind === 'fill' && o.segs.length > 100)
    if (!poly) throw new Error('no polygon')
    const sq = R.rects.filter(r => r.kind === 'fill').at(-1)
    if (!sq) throw new Error('no unit square')
    const allIn =
      pts(poly).every(p => inside(p)) &&
      inside([sq.x, sq.y]) &&
      inside([sq.x + sq.w, sq.y + sq.h])
    return {
      value: shoelace(pts(poly)) / (sq.w * sq.h),
      detail: allIn ? 'in box' : 'OUT OF BOX',
    }
  }
  // share: shaded fraction of the shape
  const frameRects = R.rects.filter(r => r.kind === 'stroke')
  const wedge = R.ops.find(
    o => o.kind === 'fill' && o.segs[0]?.k === 'M' && o.segs[1]?.k === 'A',
  )
  if (wedge) {
    const a = wedge.segs[1] as {a0: number; a1: number; ccw: boolean}
    return {value: (100 * Math.abs(a.a1 - a.a0)) / TAU, detail: 'pie sweep'}
  }
  const shade = R.ops.find(o => o.kind === 'fill' && o.segs.length > 50)
  const strip = frameRects.at(-1)
  if (!shade || !strip) throw new Error('no strip')
  return {
    value: (100 * shoelace(pts(shade))) / (strip.w * strip.h),
    detail: 'strip area',
  }
}

/** What the finished reveal animation shows, measured from the drawn geometry. */
export function measureReveal(task: Task, w = 390, h = 292): number {
  const R = render(task, w, h, 1)
  const verm = (o: Op) => o.color === '#d9482b'
  if (task.type === 'count')
    return R.ops.filter(
      o => o.kind === 'fill' && o.color === '#d9482b' && o.segs[0]?.k === 'A',
    ).length
  if (task.type === 'angle') {
    const arc = R.ops.find(
      o =>
        o.kind === 'stroke' &&
        verm(o) &&
        Math.abs(o.width - 4) < 1e-6 &&
        o.segs[0]?.k === 'A',
    )
    const a = arc?.segs[0] as {a0: number; a1: number}
    return (Math.abs(a.a1 - a.a0) * 180) / Math.PI
  }
  if (task.type === 'length') {
    const s = R.ops.filter(
      o =>
        o.kind === 'stroke' &&
        verm(o) &&
        o.segs.length === 2 &&
        Math.abs(o.width - 3.2) < 1e-6,
    )
    const len = (o: Op) => dist(pts(o)[0] as Pt, pts(o)[1] as Pt)
    // B is drawn first in the reveal, then A
    return (100 * len(s[1] as Op)) / len(s[0] as Op)
  }
  if (task.type === 'area') {
    const sq = R.rects.filter(r => r.kind === 'fill').at(-1)
    if (!sq) throw new Error('no unit square')
    let tiles = 0
    for (const r of R.rects) {
      if (
        r.kind !== 'fill' ||
        r === sq ||
        !r.color.startsWith('rgba(217,72,43')
      )
        continue
      const a = Number.parseFloat(r.color.split(',')[3] ?? '')
      tiles += (a - 0.12) / 0.3
    }
    return tiles
  }
  const wedge = R.ops.find(
    o => o.kind === 'fill' && o.color === 'rgba(217,72,43,.22)',
  )
  if (wedge) {
    const a = wedge.segs[1] as {a0: number; a1: number}
    return (100 * Math.abs(a.a1 - a.a0)) / TAU
  }
  const shade = R.ops.find(
    o => o.kind === 'fill' && o.color === 'rgba(217,72,43,.2)',
  )
  const strip = R.rects.filter(r => r.kind === 'stroke').at(-1)
  if (!shade || !strip) throw new Error('no strip')
  return (100 * shoelace(pts(shade))) / (strip.w * strip.h)
}
