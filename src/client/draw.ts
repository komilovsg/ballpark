/**
 * Stimulus and reveal drawing, driven only by `Task.params` (see src/shared/tasks.ts).
 * Unit space: the stimulus box is W (= 4/3) wide and 1 tall.
 *
 * Params read per type (numbers, or flat number arrays):
 *  count  xs, ys (dot centres, x as a fraction of box width, y of height), r, aspect
 *  share  kind (0 pie, 1 strip), frac; pie: start, cx, cy, R;
 *         strip: x0, y0, w, h, wa1..wa3, wp1..wp3
 *  angle  vx, vy, a1, a2 (ray angles, radians), l1, l2
 *  length ax1, ay1, ax2, ay2 (short segment), bx1, by1, bx2, by2 (long segment)
 *  area   px, py (polygon vertices), s (unit square side), sqx, sqy (unit square corner)
 */
import type {Crowd, Task, TaskType} from '../shared/api.ts'

export const W = 4 / 3
const TAU = Math.PI * 2
export const C = {
  ink: '#1b2a4a',
  verm: '#d9482b',
  vermd: '#b8351b',
  graph: '#4a4f57',
  pencil: '#0b6e99',
  paper: '#fbf6ea',
}
const SERIF =
  '"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif'
const MONO = 'ui-monospace,"SF Mono","Cascadia Mono",Menlo,Consolas,monospace'

type Params = Task['params']
const num = (p: Params, k: string, d = 0): number => {
  const v = p[k]
  return typeof v === 'number' ? v : d
}
const arr = (p: Params, k: string): number[] => {
  const v = p[k]
  return Array.isArray(v) ? v : []
}
const at = (xs: number[], i: number): number => xs[i] ?? 0
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const ease = (u: number): number =>
  u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2

/** Uniform fit of the 4:3 stimulus box into a w x h stage (no stretching, so geometry is never distorted). */
export function boxFit(
  w: number,
  h: number,
): {scale: number; ox: number; oy: number} {
  const scale = Math.min(w / W, h)
  return {scale, ox: (w - W * scale) / 2, oy: (h - scale) / 2}
}

type Mode = 'stim' | 'hidden' | 'reveal'
type Ctx = CanvasRenderingContext2D

/** Unit-space rectangle plus text labels (centre in unit space, size in screen px). */
type Extent = {
  pts: [number, number][]
  labels: {x: number; y: number; w: number; h: number}[]
}
const FIT_MARGIN = 24
const FIT_MAX = 4

/** Fit-to-bounds for the sparse stimuli: one uniform scale + shift that fills the stage. */
function fitExtent(
  e: Extent,
  w: number,
  h: number,
  base: number,
): {scale: number; ox: number; oy: number} {
  let scale = base
  let b = {x0: 0, y0: 0, x1: 1, y1: 1}
  for (let it = 0; it < 6; it++) {
    const xs = e.pts.map(q => q[0])
    const ys = e.pts.map(q => q[1])
    let x0 = Math.min(...xs)
    let x1 = Math.max(...xs)
    let y0 = Math.min(...ys)
    let y1 = Math.max(...ys)
    for (const l of e.labels) {
      x0 = Math.min(x0, l.x - l.w / 2 / scale)
      x1 = Math.max(x1, l.x + l.w / 2 / scale)
      y0 = Math.min(y0, l.y - l.h / 2 / scale)
      y1 = Math.max(y1, l.y + l.h / 2 / scale)
    }
    b = {x0, y0, x1, y1}
    const sw = (w - 2 * FIT_MARGIN) / Math.max(1e-6, x1 - x0)
    const sh = (h - 2 * FIT_MARGIN) / Math.max(1e-6, y1 - y0)
    const next = Math.min(sw, sh, base * FIT_MAX)
    if (Math.abs(next - scale) < 0.01) {
      scale = next
      break
    }
    scale = next
  }
  return {
    scale,
    ox: (w - (b.x1 - b.x0) * scale) / 2 - b.x0 * scale,
    oy: (h - (b.y1 - b.y0) * scale) / 2 - b.y0 * scale,
  }
}

/** Label size in px: monospace/serif average glyph width times the character count. */
const lab = (
  x: number,
  y: number,
  str: string,
  px: number,
  k = 0.62,
): Extent['labels'][number] => ({x, y, w: str.length * px * k + 6, h: px * 1.3})

export class Stage {
  c: HTMLCanvasElement
  ctx: Ctx
  task: Task | null = null
  mode: Mode = 'stim'
  p = 0
  dpr = 0
  scale = 1
  /** Scale of the plain 4:3 box fit; font sizes follow it so text stays the same size when a stimulus is zoomed. */
  base = 1
  ox = 0
  oy = 0
  w = 0
  h = 0

  constructor(canvas: HTMLCanvasElement) {
    this.c = canvas
    this.ctx = canvas.getContext('2d') as Ctx
    const box = canvas.parentElement
    if (box && window.ResizeObserver)
      new ResizeObserver(() => this.resize()).observe(box)
    window.addEventListener('resize', () => this.resize())
  }

  resize(): void {
    const box = this.c.parentElement
    if (!box) return
    const w = box.clientWidth
    const h = box.clientHeight
    if (!w || !h) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.dpr = dpr
    this.c.width = Math.round(w * dpr)
    this.c.height = Math.round(h * dpr)
    this.w = w
    this.h = h
    this.render()
  }

  render(): void {
    if (!this.dpr) return
    const c = this.ctx
    const d = this.dpr
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, this.c.width, this.c.height)
    framePanel(c, this)
    const f = boxFit(this.w, this.h)
    this.base = f.scale
    const ext =
      this.task && this.mode !== 'hidden' ? extentOf(this, this.task) : null
    const g = ext ? fitExtent(ext, this.w, this.h, f.scale) : f
    this.scale = g.scale
    this.ox = g.ox
    this.oy = g.oy
    c.setTransform(
      d * this.scale,
      0,
      0,
      d * this.scale,
      d * this.ox,
      d * this.oy,
    )
    if (!this.task) return
    if (this.mode === 'hidden') {
      hiddenFace(c, this)
      return
    }
    DRAW[this.task.type](
      c,
      this,
      this.task,
      this.mode === 'reveal' ? this.p : -1,
    )
  }
}

const lw = (S: Stage, n: number): number => n / S.scale

/** Text is drawn in device pixels so tiny unit-space font sizes never hit rendering limits. */
function text(
  c: Ctx,
  S: Stage,
  str: string,
  x: number,
  y: number,
  px: number,
  font: string,
  color: string,
  align: CanvasTextAlign = 'center',
  halo = false,
): void {
  c.save()
  c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0)
  c.font = font.replace('{px}', `${px}px`)
  c.fillStyle = color
  c.textAlign = align
  c.textBaseline = 'middle'
  const X = S.ox + x * S.scale
  const Y = S.oy + y * S.scale
  if (halo) {
    c.lineWidth = 4
    c.strokeStyle = C.paper
    c.lineJoin = 'round'
    c.strokeText(str, X, Y)
  }
  c.fillText(str, X, Y)
  c.restore()
}

/** Paper panel fills the stage; the 4:3 stimulus box sits centred inside it. */
function framePanel(c: Ctx, S: Stage): void {
  const d = S.dpr
  const w = S.c.width
  const h = S.c.height
  const m = 7 * d
  const L = 14 * d
  c.fillStyle = C.paper
  c.fillRect(0, 0, w, h)
  c.strokeStyle = 'rgba(27,42,74,.5)'
  c.lineWidth = d
  c.strokeRect(d / 2, d / 2, w - d, h - d)
  c.beginPath()
  const corners: [number, number, number, number][] = [
    [m, m, 1, 1],
    [w - m, m, -1, 1],
    [m, h - m, 1, -1],
    [w - m, h - m, -1, -1],
  ]
  for (const [x, y, dx, dy] of corners) {
    c.moveTo(x + dx * L, y)
    c.lineTo(x, y)
    c.lineTo(x, y + dy * L)
  }
  c.strokeStyle = 'rgba(27,42,74,.35)'
  c.stroke()
}

function hatch(c: Ctx, S: Stage, gap: number, color: string, alpha: number) {
  c.save()
  c.strokeStyle = color
  c.globalAlpha = alpha
  c.lineWidth = lw(S, 1)
  c.beginPath()
  for (let x = -1; x < W + 0.1; x += gap) {
    c.moveTo(x, 1)
    c.lineTo(x + 1, 0)
  }
  c.stroke()
  c.restore()
}

function hiddenFace(c: Ctx, S: Stage): void {
  hatch(c, S, 0.03, C.ink, 0.1)
  c.fillStyle = C.paper
  c.fillRect(W / 2 - 0.55, 0.36, 1.1, 0.28)
  c.strokeStyle = C.ink
  c.lineWidth = lw(S, 1.5)
  c.strokeRect(W / 2 - 0.55, 0.36, 1.1, 0.28)
  text(
    c,
    S,
    'Now, your guess',
    W / 2,
    0.45,
    Math.max(14, S.base * 0.075),
    `italic 600 {px} ${SERIF}`,
    C.ink,
  )
  text(
    c,
    S,
    S.task?.prompt ?? '',
    W / 2,
    0.55,
    Math.max(11, S.base * 0.048),
    `600 {px} ${SERIF}`,
    C.vermd,
  )
}

/**
 * Where the unit square is drawn. It only has to clear the blob, so it sits right next to it
 * (below on a portrait stage, to the right otherwise) instead of at the far edge of the 4:3 box.
 */
function squareAt(S: Stage, t: Task): [number, number] {
  const P = t.params
  const px = arr(P, 'px')
  const py = arr(P, 'py')
  if (!px.length || !S.w) return [num(P, 'sqx'), num(P, 'sqy')]
  const s = Math.max(0.01, num(P, 's', 0.08))
  const x0 = Math.min(...px)
  const x1 = Math.max(...px)
  const y0 = Math.min(...py)
  const y1 = Math.max(...py)
  if (S.h > S.w * 1.1) return [(x0 + x1) / 2 - s / 2, y1 + 0.08]
  return [x1 + 0.07, (y0 + y1) / 2 - s / 2]
}

/** Unit-space extent of what a task draws (stimulus and reveal), or null to keep the plain 4:3 fit. */
function extentOf(S: Stage, t: Task): Extent | null {
  const P = t.params
  const b = S.base
  if (t.type === 'angle') {
    const a0 = num(P, 'a1')
    const a1 = num(P, 'a2')
    const vx = num(P, 'vx', W / 2)
    const vy = num(P, 'vy', 0.5)
    const signed = ((((a1 - a0 + Math.PI) % TAU) + TAU) % TAU) - Math.PI
    const pts: [number, number][] = [[vx, vy]]
    for (const [a, l] of [
      [a0, num(P, 'l1', 0.35)],
      [a1, num(P, 'l2', 0.35)],
    ] as [number, number][])
      pts.push([vx + Math.cos(a) * l, vy + Math.sin(a) * l])
    // protractor ticks and the sweeping ray on reveal
    for (let i = 0; i <= 12; i++) {
      const a = a0 + (signed * i) / 12
      pts.push([vx + Math.cos(a) * 0.285, vy + Math.sin(a) * 0.285])
    }
    const mid = a0 + signed / 2
    const px = Math.max(16, b * 0.07)
    return {
      pts,
      labels: [
        lab(vx + Math.cos(mid) * 0.16, vy + Math.sin(mid) * 0.16, '?', px),
      ],
    }
  }
  if (t.type === 'length') {
    const A = segOf(P, 'a')
    const B = segOf(P, 'b')
    const topA = A.cy < B.cy
    const pts: [number, number][] = []
    for (const s of [A, B]) {
      const q = segEnds(s)
      pts.push([q[0], q[1]], [q[2], q[3]])
    }
    const fs = Math.max(14, b * 0.055)
    const mono = Math.max(11, b * 0.04)
    return {
      pts,
      labels: [
        lab(A.cx, A.cy + (topA ? -0.09 : 0.09), 'short', fs),
        lab(B.cx, B.cy + (topA ? 0.09 : -0.09), 'long', fs),
        lab(B.cx, B.cy + (topA ? 0.15 : -0.15), 'long = 100%', mono),
      ],
    }
  }
  if (t.type === 'area') {
    const px = arr(P, 'px')
    const py = arr(P, 'py')
    const s = Math.max(0.01, num(P, 's', 0.08))
    const [sqx, sqy] = squareAt(S, t)
    const pts: [number, number][] = px.map((x, i) => [x, at(py, i)])
    pts.push([sqx, sqy], [sqx + s, sqy + s])
    return {
      pts,
      labels: [
        lab(sqx + s / 2, sqy + s + 0.05, '1 square', Math.max(11, b * 0.04)),
      ],
    }
  }
  return null
}

type DrawFn = (c: Ctx, S: Stage, t: Task, p: number) => void
const DRAW: Record<TaskType, DrawFn> = {
  count: drawCount,
  share: drawShare,
  angle: drawAngle,
  length: drawLength,
  area: drawArea,
}

/* ---------- count ---------- */
const dotCache = new WeakMap<Task, {order: number[]; rank: number[]}>()
function dotOrder(t: Task, n: number) {
  let o = dotCache.get(t)
  if (!o) {
    const xs = arr(t.params, 'xs')
    const order = Array.from({length: n}, (_, i) => i).sort(
      (a, b) => at(xs, a) - at(xs, b),
    )
    const rank: number[] = []
    order.forEach((idx, r) => {
      rank[idx] = r
    })
    o = {order, rank}
    dotCache.set(t, o)
  }
  return o
}
export const dotTotal = (t: Task): number => arr(t.params, 'xs').length

function drawCount(c: Ctx, S: Stage, t: Task, p: number): void {
  const xs = arr(t.params, 'xs')
  const ys = arr(t.params, 'ys')
  const asp = num(t.params, 'aspect', W)
  const r = num(t.params, 'r', 0.017)
  const n = xs.length
  const {order, rank} = dotOrder(t, n)
  const k = p < 0 ? 0 : Math.floor(p * n + 1e-9)
  for (let i = 0; i < n; i++) {
    c.beginPath()
    c.arc(at(xs, i) * asp, at(ys, i), r, 0, TAU)
    c.fillStyle = (rank[i] ?? 0) < k ? C.verm : C.ink
    c.fill()
  }
  if (p >= 0 && k > 0 && k < n) {
    const x = at(xs, order[k - 1] ?? 0) * asp + 0.03
    c.beginPath()
    c.moveTo(x, 0.03)
    c.lineTo(x, 0.97)
    c.strokeStyle = 'rgba(217,72,43,.55)'
    c.lineWidth = lw(S, 1.5)
    c.stroke()
  }
}

/* ---------- share ---------- */
function wedgePath(
  c: Ctx,
  cx: number,
  cy: number,
  R: number,
  a0: number,
  sw: number,
) {
  c.beginPath()
  c.moveTo(cx, cy)
  c.arc(cx, cy, R, a0, a0 + sw)
  c.closePath()
}

function drawShare(c: Ctx, S: Stage, t: Task, p: number): void {
  const P = t.params
  const frac = num(P, 'frac')
  const m = Math.max(0, p)
  if (num(P, 'kind') !== 1) {
    const cx = num(P, 'cx', W / 2)
    const cy = num(P, 'cy', 0.5)
    const R = num(P, 'R', 0.4)
    const start = num(P, 'start')
    const sw = frac * TAU
    wedgePath(c, cx, cy, R, start, sw)
    c.fillStyle = 'rgba(27,42,74,.14)'
    c.fill()
    c.save()
    c.clip()
    hatch(c, S, 0.02, C.ink, 0.35)
    c.restore()
    if (m > 0) {
      wedgePath(c, cx, cy, R, start, sw * m)
      c.fillStyle = 'rgba(217,72,43,.22)'
      c.fill()
    }
    wedgePath(c, cx, cy, R, start, sw)
    c.strokeStyle = C.ink
    c.lineWidth = lw(S, 2)
    c.stroke()
    c.beginPath()
    c.arc(cx, cy, R, 0, TAU)
    c.stroke()
    if (m > 0) {
      c.globalAlpha = 0.85
      c.strokeStyle = C.ink
      c.lineWidth = lw(S, 1)
      for (let i = 0; i < 20; i++) {
        const a = start + (i * TAU) / 20
        const l = i % 5 === 0 ? 0.06 : 0.03
        c.beginPath()
        c.moveTo(cx + Math.cos(a) * (R + 0.004), cy + Math.sin(a) * (R + 0.004))
        c.lineTo(
          cx + Math.cos(a) * (R + 0.004 + l),
          cy + Math.sin(a) * (R + 0.004 + l),
        )
        c.stroke()
      }
      c.globalAlpha = 1
      c.beginPath()
      c.arc(cx, cy, R + 0.075, start, start + sw * m)
      c.strokeStyle = C.verm
      c.lineWidth = lw(S, 4)
      c.stroke()
    }
    return
  }
  // irregular strip: the shaded part is left of a wavy edge
  const x0 = num(P, 'x0', (W - 1) / 2)
  const y0 = num(P, 'y0', 0.22)
  const w = num(P, 'w', 1)
  const h = num(P, 'h', 0.56)
  const edge = (y01: number): number => {
    let v = frac
    for (let k = 1; k <= 3; k++)
      v += num(P, `wa${k}`) * Math.sin(TAU * k * y01 + num(P, `wp${k}`))
    return v
  }
  const X = (y01: number, mm: number): number =>
    x0 + w * lerp(edge(y01), frac, mm)
  const e = ease(m)
  c.beginPath()
  c.moveTo(x0, y0)
  for (let j = 0; j <= 60; j++) c.lineTo(X(j / 60, e), y0 + (h * j) / 60)
  c.lineTo(x0, y0 + h)
  c.closePath()
  if (m > 0) {
    c.fillStyle = 'rgba(217,72,43,.2)'
    c.fill()
  } else {
    c.fillStyle = 'rgba(27,42,74,.14)'
    c.fill()
    c.save()
    c.clip()
    hatch(c, S, 0.02, C.ink, 0.35)
    c.restore()
  }
  c.beginPath()
  c.moveTo(X(0, e), y0)
  for (let i = 1; i <= 60; i++) c.lineTo(X(i / 60, e), y0 + (h * i) / 60)
  c.strokeStyle = m > 0 ? C.verm : C.ink
  c.lineWidth = lw(S, m > 0 ? 3 : 2)
  c.stroke()
  c.strokeStyle = C.ink
  c.lineWidth = lw(S, 2)
  c.strokeRect(x0, y0, w, h)
  if (m > 0) {
    c.save()
    c.globalAlpha = Math.min(1, m * 2)
    c.strokeStyle = C.ink
    c.lineWidth = lw(S, 1)
    for (let i = 0; i <= 10; i++) {
      const xx = x0 + (w * i) / 10
      c.beginPath()
      c.moveTo(xx, y0 - 0.005)
      c.lineTo(xx, y0 - (i % 5 === 0 ? 0.05 : 0.03))
      c.stroke()
    }
    const mx = x0 + w * frac
    c.fillStyle = C.verm
    c.beginPath()
    c.moveTo(mx, y0 - 0.005)
    c.lineTo(mx - 0.022, y0 - 0.06)
    c.lineTo(mx + 0.022, y0 - 0.06)
    c.closePath()
    c.fill()
    c.restore()
  }
}

/* ---------- angle ---------- */
function drawAngle(c: Ctx, S: Stage, t: Task, p: number): void {
  const P = t.params
  const a0 = num(P, 'a1')
  const a1 = num(P, 'a2')
  const vx = num(P, 'vx', W / 2)
  const vy = num(P, 'vy', 0.5)
  // signed sweep from the first ray to the second, in (-pi, pi]
  const signed = ((((a1 - a0 + Math.PI) % TAU) + TAU) % TAU) - Math.PI
  const dir = signed < 0 ? -1 : 1
  const sw = Math.abs(signed)
  const deg = (sw * 180) / Math.PI
  const l1 = num(P, 'l1', 0.35)
  const l2 = num(P, 'l2', 0.35)
  const ends: [number, number][] = [
    [vx + Math.cos(a0) * l1, vy + Math.sin(a0) * l1],
    [vx + Math.cos(a1) * l2, vy + Math.sin(a1) * l2],
  ]
  if (p < 0) {
    // mark which angle is asked: the smaller one between the rays
    c.beginPath()
    c.moveTo(vx, vy)
    c.arc(vx, vy, 0.1, a0, a0 + dir * sw, dir < 0)
    c.closePath()
    c.fillStyle = 'rgba(217,72,43,.12)'
    c.fill()
    c.beginPath()
    c.arc(vx, vy, 0.1, a0, a0 + dir * sw, dir < 0)
    c.strokeStyle = C.verm
    c.lineWidth = lw(S, 2)
    c.stroke()
    const mid = a0 + (dir * sw) / 2
    text(
      c,
      S,
      '?',
      vx + Math.cos(mid) * 0.16,
      vy + Math.sin(mid) * 0.16,
      Math.max(16, S.base * 0.07),
      `italic 700 {px} ${SERIF}`,
      C.vermd,
      'center',
      true,
    )
  }
  if (p >= 0) {
    const cur = sw * p
    c.beginPath()
    c.moveTo(vx, vy)
    c.arc(vx, vy, 0.19, a0, a0 + dir * cur, dir < 0)
    c.closePath()
    c.fillStyle = 'rgba(217,72,43,.16)'
    c.fill()
    c.strokeStyle = C.ink
    c.lineWidth = lw(S, 1)
    for (let d = 0; d <= deg * p + 1e-6; d += 5) {
      const a = a0 + (dir * d * Math.PI) / 180
      const l = d % 10 === 0 ? 0.045 : 0.025
      c.beginPath()
      c.moveTo(vx + Math.cos(a) * 0.24, vy + Math.sin(a) * 0.24)
      c.lineTo(vx + Math.cos(a) * (0.24 + l), vy + Math.sin(a) * (0.24 + l))
      c.stroke()
    }
    c.beginPath()
    c.arc(vx, vy, 0.19, a0, a0 + dir * cur, dir < 0)
    c.strokeStyle = C.verm
    c.lineWidth = lw(S, 4)
    c.stroke()
  }
  c.lineCap = 'round'
  c.strokeStyle = C.ink
  c.lineWidth = lw(S, 2.6)
  for (const e of ends) {
    c.beginPath()
    c.moveTo(vx, vy)
    c.lineTo(e[0], e[1])
    c.stroke()
  }
  c.beginPath()
  c.arc(vx, vy, lw(S, 4), 0, TAU)
  c.fillStyle = C.ink
  c.fill()
  c.lineCap = 'butt'
  if (p >= 0) {
    const ac = a0 + dir * sw * p
    c.beginPath()
    c.moveTo(vx, vy)
    c.lineTo(vx + Math.cos(ac) * 0.3, vy + Math.sin(ac) * 0.3)
    c.strokeStyle = C.verm
    c.lineWidth = lw(S, 2)
    c.stroke()
  }
}

/* ---------- length ---------- */
type Seg = {cx: number; cy: number; ang: number; len: number}
const segOf = (P: Params, k: 'a' | 'b'): Seg => {
  const x1 = num(P, `${k}x1`)
  const y1 = num(P, `${k}y1`)
  const x2 = num(P, `${k}x2`)
  const y2 = num(P, `${k}y2`)
  return {
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    ang: Math.atan2(y2 - y1, x2 - x1),
    len: Math.hypot(x2 - x1, y2 - y1),
  }
}
const segEnds = (s: Seg): [number, number, number, number] => {
  const dx = (Math.cos(s.ang) * s.len) / 2
  const dy = (Math.sin(s.ang) * s.len) / 2
  return [s.cx - dx, s.cy - dy, s.cx + dx, s.cy + dy]
}

function drawLength(c: Ctx, S: Stage, t: Task, p: number): void {
  const A = segOf(t.params, 'a')
  const B = segOf(t.params, 'b')
  const topA = A.cy < B.cy
  const seg = (s: Seg, color: string, upto = 1): void => {
    const q = segEnds(s)
    c.beginPath()
    c.moveTo(q[0], q[1])
    c.lineTo(lerp(q[0], q[2], upto), lerp(q[1], q[3], upto))
    c.strokeStyle = color
    c.lineWidth = lw(S, 3.2)
    c.stroke()
  }
  const bar = (
    x: number,
    y: number,
    ang: number,
    color: string,
    len: number,
  ) => {
    const nx = -Math.sin(ang) * len
    const ny = Math.cos(ang) * len
    c.beginPath()
    c.moveTo(x - nx, y - ny)
    c.lineTo(x + nx, y + ny)
    c.strokeStyle = color
    c.lineWidth = lw(S, 1.6)
    c.stroke()
  }
  for (const s of [A, B]) {
    const e = segEnds(s)
    seg(s, C.ink)
    bar(e[0], e[1], s.ang, C.ink, 0.02)
    bar(e[2], e[3], s.ang, C.ink, 0.02)
  }
  const fs = Math.max(14, S.base * 0.055)
  text(
    c,
    S,
    'short',
    A.cx,
    A.cy + (topA ? -0.09 : 0.09),
    fs,
    `italic 700 {px} ${SERIF}`,
    C.ink,
    'center',
    true,
  )
  text(
    c,
    S,
    'long',
    B.cx,
    B.cy + (topA ? 0.09 : -0.09),
    fs,
    `italic 700 {px} ${SERIF}`,
    C.ink,
    'center',
    true,
  )
  const mono = Math.max(11, S.base * 0.04)
  text(
    c,
    S,
    'long = 100%',
    B.cx,
    B.cy + (topA ? 0.15 : -0.15),
    mono,
    `700 {px} ${MONO}`,
    C.vermd,
    'center',
    true,
  )
  if (p < 0) return
  const u = B.len / 10
  const st1 = Math.min(1, p / 0.4)
  const st2 = p < 0.4 ? 0 : (p - 0.4) / 0.6
  const qb = segEnds(B)
  const qa = segEnds(A)
  const cb = Math.cos(B.ang)
  const sb = Math.sin(B.ang)
  seg(B, C.verm, st1)
  for (let k = 0; k <= Math.floor(st1 * 10 + 1e-9); k++)
    bar(qb[0] + cb * u * k, qb[1] + sb * u * k, B.ang, C.verm, 0.026)
  if (st2 > 0) {
    seg(A, C.verm, st2)
    const ca = Math.cos(A.ang)
    const sa = Math.sin(A.ang)
    const lenNow = st2 * A.len
    for (let k = 0; k * u <= lenNow + 1e-9; k++)
      bar(qa[0] + ca * u * k, qa[1] + sa * u * k, A.ang, C.verm, 0.026)
  }
}

/* ---------- area ---------- */
function inPoly(x: number, y: number, px: number[], py: number[]): boolean {
  const n = px.length
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = at(px, i)
    const yi = at(py, i)
    const xj = at(px, j)
    const yj = at(py, j)
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside
  }
  return inside
}

type Tiles = {cells: {x: number; y: number; cov: number}[]; total: number}
const tileCache = new WeakMap<Task, Tiles>()
function areaTiles(t: Task): Tiles {
  const hit = tileCache.get(t)
  if (hit) return hit
  const px = arr(t.params, 'px')
  const py = arr(t.params, 'py')
  const s = Math.max(0.01, num(t.params, 's', 0.08))
  let minx = 9
  let miny = 9
  let maxx = -9
  let maxy = -9
  for (let i = 0; i < px.length; i++) {
    minx = Math.min(minx, at(px, i))
    maxx = Math.max(maxx, at(px, i))
    miny = Math.min(miny, at(py, i))
    maxy = Math.max(maxy, at(py, i))
  }
  const cells: Tiles['cells'] = []
  let total = 0
  const S = 5
  for (let y = miny; y < maxy; y += s) {
    for (let x = minx; x < maxx; x += s) {
      let n = 0
      for (let a = 0; a < S; a++)
        for (let b = 0; b < S; b++)
          if (inPoly(x + ((a + 0.5) * s) / S, y + ((b + 0.5) * s) / S, px, py))
            n++
      if (n) {
        const cov = n / (S * S)
        cells.push({x, y, cov})
        total += cov
      }
    }
  }
  const res = {cells, total: total || 1}
  tileCache.set(t, res)
  return res
}

function drawArea(c: Ctx, S: Stage, t: Task, p: number): void {
  const P = t.params
  const px = arr(P, 'px')
  const py = arr(P, 'py')
  const s = Math.max(0.01, num(P, 's', 0.08))
  const [sqx, sqy] = squareAt(S, t)
  const blob = (): void => {
    c.beginPath()
    for (let i = 0; i < px.length; i++)
      i ? c.lineTo(at(px, i), at(py, i)) : c.moveTo(at(px, i), at(py, i))
    c.closePath()
  }
  blob()
  c.fillStyle = 'rgba(27,42,74,.1)'
  c.fill()
  c.save()
  c.clip()
  hatch(c, S, 0.03, C.ink, 0.18)
  if (p >= 0) {
    const T = areaTiles(t)
    const g = lw(S, 1)
    let cum = 0
    c.lineWidth = g
    for (const cell of T.cells) {
      cum += cell.cov
      if (cum / T.total > p + 1e-9) break
      c.fillStyle = `rgba(217,72,43,${0.12 + 0.3 * cell.cov})`
      c.fillRect(cell.x, cell.y, s, s)
      c.strokeStyle = 'rgba(184,53,27,.8)'
      c.strokeRect(cell.x + g / 2, cell.y + g / 2, s - g, s - g)
      if (cell.cov >= 0.5)
        text(
          c,
          S,
          String(Math.round(cum)),
          cell.x + s / 2,
          cell.y + s / 2,
          Math.min(16, Math.max(9, S.scale * 0.032)),
          `700 {px} ${MONO}`,
          C.vermd,
        )
    }
  }
  c.restore()
  blob()
  c.strokeStyle = C.ink
  c.lineWidth = lw(S, 2.2)
  c.lineJoin = 'round'
  c.stroke()
  c.fillStyle = 'rgba(27,42,74,.1)'
  c.fillRect(sqx, sqy, s, s)
  c.strokeStyle = C.ink
  c.lineWidth = lw(S, 2)
  c.strokeRect(sqx, sqy, s, s)
  text(
    c,
    S,
    '1',
    sqx + s / 2,
    sqy + s / 2,
    Math.min(26, Math.max(13, S.scale * 0.06)),
    `italic 700 {px} ${SERIF}`,
    C.ink,
  )
  text(
    c,
    S,
    '1 square',
    sqx + s / 2,
    sqy + s + 0.05,
    Math.max(11, S.base * 0.04),
    `600 {px} ${MONO}`,
    C.ink,
  )
}

/** Number shown in the big counter while the reveal runs (0..1 progress). */
export function counterValue(t: Task, p: number, truth: number): number {
  if (p >= 1) return truth
  if (t.type === 'count') return Math.floor(p * dotTotal(t) + 1e-9)
  if (t.type === 'length')
    return Math.round(truth * (p < 0.4 ? 0 : (p - 0.4) / 0.6))
  if (t.type === 'area') {
    const T = areaTiles(t)
    let cum = 0
    let tot = 0
    for (const cell of T.cells) {
      cum += cell.cov
      if (cum / T.total > p + 1e-9) break
      tot = cum
    }
    return Math.round((truth * tot) / T.total)
  }
  return Math.round(truth * p)
}

/* ---------- SVG: stamps, number line, histograms, hero ---------- */
export function stampSVG(word: string): string {
  const col =
    word === 'ON THE NOSE' || word === 'BEAT THE CROWD'
      ? C.vermd
      : word === 'BALLPARK'
        ? C.ink
        : C.graph
  return `<svg viewBox="0 0 220 76" width="100%" role="presentation"><g filter="url(#ink)" fill="none" stroke="${col}"><rect x="4" y="4" width="212" height="68" rx="7" stroke-width="4"/><rect x="11" y="11" width="198" height="54" rx="3" stroke-width="1.5"/><text x="110" y="47" text-anchor="middle" textLength="176" lengthAdjust="spacingAndGlyphs" fill="${col}" stroke="none" font-family="Arial Black,Impact,Helvetica Neue,Arial,sans-serif" font-weight="900" font-size="27">${word}</text></g></svg>`
}

type Span = {type: TaskType; min: number; max: number}

/** Number line with You / Truth and, when there is a crowd, its histogram and median. */
export function nlineSVG(
  t: Span,
  truth: number,
  guess: number,
  crowd: Crowd | null,
): string {
  const Wd = 340
  const x0 = 14
  const x1 = 326
  const ay = crowd ? 70 : 56
  const H = ay + 26
  const span = Math.max(1, t.max - t.min)
  const X = (v: number): number =>
    x0 + ((x1 - x0) * (Math.min(Math.max(v, t.min), t.max) - t.min)) / span
  let s = ''
  if (crowd) {
    const bins = crowd.bins.length
    const bw = (x1 - x0) / bins
    const mx = Math.max(1, ...crowd.bins)
    crowd.bins.forEach((v, i) => {
      const h = (26 * v) / mx
      s += `<rect x="${(x0 + i * bw + 0.5).toFixed(1)}" y="${(ay - h).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="#4a4f57" opacity=".22"/>`
    })
  }
  s += `<line x1="${x0}" y1="${ay}" x2="${x1}" y2="${ay}" stroke="#1b2a4a" stroke-width="1.2"/>`
  for (let i = 0; i <= 20; i++) {
    const xx = x0 + ((x1 - x0) * i) / 20
    s += `<line x1="${xx.toFixed(1)}" y1="${ay}" x2="${xx.toFixed(1)}" y2="${ay + (i % 2 ? 4 : 8)}" stroke="#1b2a4a" stroke-width="1"/>`
  }
  s += `<text x="${x0}" y="${ay + 21}" font-size="10" font-family='${MONO}' fill="#4b5266" text-anchor="start">${t.min}</text>`
  s += `<text x="${x1}" y="${ay + 21}" font-size="10" font-family='${MONO}' fill="#4b5266" text-anchor="end">${t.max}</text>`
  const marks = [
    {
      v: truth,
      lab: `TRUTH ${truth}`,
      col: C.vermd,
      row: 11,
      shape: 'd',
      fill: C.verm,
    },
    ...(crowd
      ? [
          {
            v: crowd.median,
            lab: `CROWD ${Math.round(crowd.median)}`,
            col: C.graph,
            row: 25,
            shape: 's',
            fill: C.graph,
          },
        ]
      : []),
    {
      v: guess,
      lab: `YOU ${guess}`,
      col: C.pencil,
      row: crowd ? 39 : 25,
      shape: 'c',
      fill: C.pencil,
    },
  ]
  for (const m of marks) {
    const x = X(m.v)
    const lx = Math.min(Math.max(x, 36), Wd - 36)
    s += `<line x1="${x.toFixed(1)}" y1="${m.row + 4}" x2="${x.toFixed(1)}" y2="${ay}" stroke="${m.fill}" stroke-width="${m.shape === 'd' ? 2.2 : 1.6}"${m.shape === 's' ? ' stroke-dasharray="3 2"' : ''}/>`
    s += `<text x="${lx.toFixed(1)}" y="${m.row + 3}" text-anchor="middle" font-size="11" font-weight="700" font-family='${MONO}' fill="${m.col}" stroke="#fbf6ea" stroke-width="3" paint-order="stroke">${m.lab}</text>`
    if (m.shape === 'd')
      s += `<path d="M${x.toFixed(1)} ${ay - 6} l5 6 l-5 6 l-5 -6z" fill="${m.fill}"/>`
    else if (m.shape === 's')
      s += `<rect x="${(x - 4).toFixed(1)}" y="${ay - 4}" width="8" height="8" fill="${m.fill}"/>`
    else s += `<circle cx="${x.toFixed(1)}" cy="${ay}" r="5" fill="${m.fill}"/>`
  }
  const lab = `Number line: truth ${truth}${crowd ? `, crowd median ${Math.round(crowd.median)}` : ''}, you ${guess}`
  return `<svg class="nline" viewBox="0 0 ${Wd} ${H}" role="img" aria-label="${lab}">${s}</svg>`
}

/** Compact histogram row for the morning sheet. */
export function miniHistSVG(
  label: string,
  t: Span,
  truth: number,
  crowd: Crowd | null,
  guess: number | null,
): string {
  const span = Math.max(1, t.max - t.min)
  const X = (v: number): number =>
    5 + (140 * (Math.min(Math.max(v, t.min), t.max) - t.min)) / span
  let s = ''
  if (crowd) {
    const mx = Math.max(1, ...crowd.bins)
    const bw = 140 / crowd.bins.length
    crowd.bins.forEach((v, i) => {
      const h = (28 * v) / mx
      s += `<rect x="${(5 + i * bw + 0.5).toFixed(1)}" y="${(35 - h).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="#4a4f57" opacity=".35"/>`
    })
  }
  s += '<line x1="5" y1="35.5" x2="145" y2="35.5" stroke="#1b2a4a"/>'
  const xt = X(truth)
  if (crowd) {
    const xc = X(crowd.median)
    s += `<line x1="${xc}" y1="3" x2="${xc}" y2="35" stroke="#4a4f57" stroke-width="1.6" stroke-dasharray="3 2"/>`
  }
  if (guess !== null) {
    const xy = X(guess)
    s += `<line x1="${xy}" y1="9" x2="${xy}" y2="35" stroke="#0b6e99" stroke-width="1.8"/><circle cx="${xy}" cy="8" r="3.4" fill="#0b6e99"/>`
  }
  s += `<line x1="${xt}" y1="5" x2="${xt}" y2="35" stroke="#d9482b" stroke-width="2.4"/><path d="M${xt} 0 l4 4 l-4 4 l-4 -4z" fill="#d9482b"/>`
  const lab = `${label} crowd histogram: truth ${truth}${crowd ? `, crowd median ${Math.round(crowd.median)}` : ''}${guess !== null ? `, you ${guess}` : ''}`
  return `<svg viewBox="0 0 150 38" preserveAspectRatio="none" role="img" aria-label="${lab}">${s}</svg>`
}

/** Splash illustration: a protractor, a scatter of dots and a truth needle. */
export function heroSVG(): string {
  const cx = 160
  const cy = 118
  const R = 104
  const pol = (deg: number, r: number): [number, number] => {
    const t = Math.PI - (deg * Math.PI) / 180
    return [cx + Math.cos(t) * r, cy - Math.sin(t) * r]
  }
  const f = (n: number): string => n.toFixed(1)
  let s = ''
  const p0 = pol(0, 52)
  const p1 = pol(62, 52)
  s += `<path d="M${cx} ${cy} L${f(p0[0])} ${f(p0[1])} A52 52 0 0 0 ${f(p1[0])} ${f(p1[1])} Z" fill="rgba(217,72,43,.14)"/>`
  s += `<path d="M${cx - R} ${cy} A${R} ${R} 0 0 1 ${cx + R} ${cy}" fill="none" stroke="#1b2a4a" stroke-width="1.6"/>`
  s += `<path d="M${cx - 70} ${cy} A70 70 0 0 1 ${cx + 70} ${cy}" fill="none" stroke="rgba(27,42,74,.35)" stroke-width="1"/>`
  for (let i = 0; i <= 180; i += 5) {
    const len = i % 30 === 0 ? 14 : i % 10 === 0 ? 9 : 5
    const o = pol(i, R)
    const n = pol(i, R - len)
    s += `<line x1="${f(o[0])}" y1="${f(o[1])}" x2="${f(n[0])}" y2="${f(n[1])}" stroke="#1b2a4a" stroke-width="${i % 30 === 0 ? 1.4 : 0.9}"/>`
  }
  let seed = 7
  const rnd = (): number => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const pts: [number, number][] = []
  for (let i = 0; i < 400 && pts.length < 22; i++) {
    const x = cx + (rnd() * 2 - 1) * 62
    const y = cy - 6 - rnd() * 58
    if ((x - cx) ** 2 + (y - cy) ** 2 > 60 * 60) continue
    if (pts.some(q => Math.hypot(q[0] - x, q[1] - y) < 11)) continue
    pts.push([x, y])
  }
  for (const q of pts)
    s += `<circle cx="${f(q[0])}" cy="${f(q[1])}" r="3" fill="#1b2a4a"/>`
  const tip = pol(62, 96)
  const cm = pol(60, R + 9)
  const yo = pol(51, R + 9)
  const T = pol(62, R + 9)
  s += `<line x1="${cx}" y1="${cy}" x2="${f(tip[0])}" y2="${f(tip[1])}" stroke="#d9482b" stroke-width="2.4"/>`
  s += `<line x1="${cx}" y1="${cy}" x2="${f(pol(0, 96)[0])}" y2="${cy}" stroke="#d9482b" stroke-width="2.4"/>`
  s += `<circle cx="${cx}" cy="${cy}" r="4" fill="#d9482b"/>`
  s += `<path d="M${f(T[0])} ${f(T[1] - 6)} l6 6 l-6 6 l-6 -6z" fill="#d9482b"/>`
  s += `<rect x="${f(cm[0] - 5)}" y="${f(cm[1] - 5)}" width="10" height="10" fill="#4a4f57"/>`
  s += `<circle cx="${f(yo[0])}" cy="${f(yo[1])}" r="5.5" fill="#0b6e99"/>`
  return s
}
