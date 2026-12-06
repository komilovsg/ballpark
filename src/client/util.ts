import type {TaskType} from '../shared/api.ts'

export const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id)
  if (!el) throw new Error(`#${id} missing`)
  return el
}

export const esc = (s: string | number): string =>
  String(s).replace(
    /[&<>"]/g,
    c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c] ?? c,
  )

export const reduced = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function announce(s: string): void {
  const live = $('live')
  live.textContent = ''
  setTimeout(() => {
    live.textContent = s
  }, 30)
}

export const fmtDate = (d: string): string =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

const pad = (x: number): string => (x < 10 ? '0' : '') + x
/** hh:mm:ss until an ISO time. */
export function countdown(iso: string): string {
  const ms = Math.max(0, new Date(iso).getTime() - Date.now())
  return `${pad(Math.floor(ms / 36e5))}:${pad(Math.floor(ms / 6e4) % 60)}:${pad(Math.floor(ms / 1e3) % 60)}`
}

export const LABEL: Record<TaskType, string> = {
  count: 'Count',
  share: 'Share',
  angle: 'Angle',
  length: 'Length',
  area: 'Area',
}

/** count, length and area are judged relative to the truth; share and angle in absolute units. */
const isRel = (t: TaskType): boolean =>
  t === 'count' || t === 'length' || t === 'area'

export function offText(t: TaskType, guess: number, truth: number): string {
  const e = isRel(t)
    ? Math.abs(guess - truth) / Math.max(1, truth)
    : Math.abs(guess - truth)
  if (guess === truth) return 'spot on'
  if (isRel(t)) return `off by ${Math.round(e * 100)}%`
  return `off by ${Math.round(e)}${t === 'share' ? ' pts' : '°'}`
}

export function verdict(points: number): string {
  if (points >= 90) return 'ON THE NOSE'
  if (points >= 50) return 'BALLPARK'
  return 'WAY OFF'
}

/** Mean signed error as text; relative biases arrive as fractions. */
export function biasText(t: TaskType, v: number): string {
  const n = Math.round(isRel(t) ? v * 100 : v)
  if (n === 0) return 'spot on'
  const unit = isRel(t)
    ? '%'
    : t === 'share'
      ? Math.abs(n) === 1
        ? ' pt'
        : ' pts'
      : '°'
  return `${n > 0 ? 'over' : 'under'} by ${Math.abs(n)}${unit}`
}

/** Bias scaled to -1..1 for the little bar. */
export function biasFrac(t: TaskType, v: number): number {
  const max = isRel(t) ? 0.15 : t === 'share' ? 8 : 10
  return Math.max(-1, Math.min(1, v / max))
}

export const pct = (x: number): number => Math.round(x * 100)
export const err1 = (x: number): string =>
  x * 100 < 10 ? (x * 100).toFixed(1) : String(Math.round(x * 100))
