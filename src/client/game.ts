import {context} from '@devvit/web/client'
import {
  type Answer,
  type Crowd,
  type DayResult,
  Endpoint,
  type GuessReq,
  type GuessRsp,
  type StateRsp,
  type Task,
} from '../shared/api.ts'
import {
  counterValue,
  ease,
  miniHistSVG,
  nlineSVG,
  Stage,
  stampSVG,
} from './draw.ts'
import {MOCK_SUB, mockMode} from './mock.ts'
import {get, lsGet, lsSet, post} from './net.ts'
import {
  $,
  announce,
  biasFrac,
  biasText,
  countdown,
  err1,
  esc,
  fmtDate,
  LABEL,
  offText,
  pct,
  reduced,
  verdict,
} from './util.ts'

const SCREENS = [
  'loading',
  'error',
  'morning',
  'task',
  'reveal',
  'result',
] as const
type Screen = (typeof SCREENS)[number]

let st: StateRsp
let phase: 'idle' | 'view' | 'guess' | 'sending' | 'locked' = 'idle'
let curIdx = 0
let timerRaf = 0
let revRaf = 0
let cdTimer = 0

const range = $('g-range') as HTMLInputElement
const num = $('g-num') as HTMLInputElement
const tStage = new Stage($('t-canvas') as HTMLCanvasElement)
const rStage = new Stage($('r-canvas') as HTMLCanvasElement)

const mock = mockMode()
const sub = (() => {
  if (mock !== null) return MOCK_SUB
  try {
    return context.subredditName ?? null
  } catch {
    return null
  }
})()

/** The morning sheet is shown once per result day; in the mock only for ?mock=morning. */
const seenKey = (day: string): string => `seen:${day}`
const wasSeen = (day: string): boolean =>
  mock !== null ? mock !== 'morning' : lsGet(seenKey(day)) !== null
const markSeen = (day: string): void => {
  if (mock === null) lsSet(seenKey(day), '1')
}

function show(name: Screen): void {
  for (const s of SCREENS) $(`s-${s}`).hidden = s !== name
  document.body.dataset.screen = name
  clearInterval(cdTimer)
  if (name === 'task') tStage.resize()
  if (name === 'reveal') rStage.resize()
  if (name === 'result') {
    tickCd()
    cdTimer = window.setInterval(tickCd, 1000)
  }
  const f = document.querySelector<HTMLElement>(`#s-${name} [data-focus]`)
  if (f && name !== 'task') f.focus({preventScroll: true})
}

function fail(msg: string): void {
  $('err-msg').textContent = msg
  show('error')
}

/* ---------- routing ---------- */
const firstOpen = (): number => st.me.answers.findIndex(a => !a)
const answeredCount = (): number => st.me.answers.filter(Boolean).length

function route(): void {
  const i = firstOpen()
  if (i === -1 && st.tasks.length > 0) {
    renderResult()
    show('result')
    return
  }
  if (answeredCount() === 0 && st.result && !wasSeen(st.result.day)) {
    markSeen(st.result.day)
    renderMorning('intro')
    show('morning')
    return
  }
  startTask(Math.max(0, i))
}

async function loadState(): Promise<void> {
  cancelAnimationFrame(timerRaf)
  cancelAnimationFrame(revRaf)
  show('loading')
  const r = await get<StateRsp>(Endpoint.State)
  if (!r.ok) {
    fail(
      r.status === 0
        ? "Couldn't reach the server. Check your connection."
        : "Couldn't load today's five.",
    )
    return
  }
  st = r.data
  route()
}

/* ---------- pips ---------- */
function pips(id: string, idx: number, doneThrough: number): void {
  let h = ''
  for (let i = 0; i < st.tasks.length; i++) {
    const cls = i < doneThrough ? 'done' : i === idx ? 'cur' : ''
    const lab = cls === 'done' ? ' done' : cls === 'cur' ? ' current' : ''
    h += `<li class="${cls}" aria-label="Task ${i + 1}${lab}">${i + 1}</li>`
  }
  $(id).innerHTML = h
}

/* ---------- task screen ---------- */
const curTask = (): Task => st.tasks[curIdx] as Task
function setVal(v: number): void {
  const t = curTask()
  const x = Math.min(t.max, Math.max(t.min, Math.round(v)))
  range.value = String(x)
  num.value = String(x)
}
range.addEventListener('input', () => {
  num.value = range.value
})
num.addEventListener('input', () => {
  const v = Number.parseInt(num.value.replace(/\D/g, ''), 10)
  if (!Number.isNaN(v)) range.value = String(Math.min(curTask().max, v))
})
num.addEventListener('change', () => {
  const v = Number.parseInt(num.value, 10)
  setVal(Number.isNaN(v) ? Number(range.value) : v)
})
num.addEventListener('focus', () => num.select())
num.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    num.dispatchEvent(new Event('change'))
    void lockIn()
  }
})

/** Press-and-hold repeats; keyboard activation (click with detail 0) steps once. */
function holdBtn(btn: HTMLElement, dir: number): void {
  let to = 0
  let iv = 0
  let n = 0
  const step = (): void => setVal(Number(range.value) + dir * (n > 24 ? 3 : 1))
  const stop = (): void => {
    clearTimeout(to)
    clearInterval(iv)
  }
  btn.addEventListener('pointerdown', e => {
    if (e.button > 0) return
    e.preventDefault()
    n = 0
    step()
    stop()
    try {
      btn.setPointerCapture(e.pointerId)
    } catch {}
    to = window.setTimeout(() => {
      iv = window.setInterval(() => {
        n++
        step()
      }, 70)
    }, 380)
  })
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'])
    btn.addEventListener(ev, stop)
  btn.addEventListener('click', e => {
    if (e.detail === 0) {
      n = 0
      step()
    }
  })
}
holdBtn($('g-minus'), -1)
holdBtn($('g-plus'), 1)

function startTask(i: number): void {
  cancelAnimationFrame(revRaf)
  curIdx = i
  phase = 'view'
  const t = curTask()
  pips('t-pips', i, i)
  $('t-prompt').textContent = t.prompt
  $('t-note').textContent = `${t.showFor.toFixed(1)} s`
  $('t-timer').style.visibility = 'visible'
  $('t-bar').style.transform = 'scaleX(1)'
  ;($('t-guess') as HTMLElement & {inert: boolean}).inert = true
  hideErr()
  ;($('lock') as HTMLButtonElement).disabled = false
  range.min = String(t.min)
  range.max = String(t.max)
  setVal((t.min + t.max) / 2)
  $('g-unit').textContent = t.unit
  tStage.task = t
  tStage.mode = 'stim'
  show('task')
  tStage.render()
  $('t-canvas').setAttribute(
    'aria-label',
    `Stimulus for task ${i + 1}: ${t.prompt}`,
  )
  announce(`Task ${i + 1} of ${st.tasks.length}. ${t.prompt}`)
  cancelAnimationFrame(timerRaf)
  const coach = $('t-coach')
  coach.hidden = !needCoach()
  if (coach.hidden) beginView(t)
  else {
    $('t-note').textContent = 'ready'
    $('t-start').focus({preventScroll: true})
  }
}

/** Start the viewing timer; the stimulus is already on screen. */
function beginView(t: Task): void {
  const dur = t.showFor * 1000
  const t0 = performance.now()
  const tick = (now: number): void => {
    const left = Math.max(0, dur - (now - t0))
    $('t-bar').style.transform = `scaleX(${(left / dur).toFixed(4)})`
    $('t-note').textContent = `${(left / 1000).toFixed(1)} s`
    if (left > 0) timerRaf = requestAnimationFrame(tick)
    else endView()
  }
  tick(t0)
}

/** First-ever task: a one-line coach mark, the timer waits for Start. */
let coached = false
const needCoach = (): boolean =>
  !coached && (mock !== null ? mock === 'coach' : lsGet('coached') === null)
$('t-start').addEventListener('click', () => {
  coached = true
  if (mock === null) lsSet('coached', '1')
  $('t-coach').hidden = true
  if (phase === 'view') beginView(curTask())
})

function endView(): void {
  phase = 'guess'
  tStage.mode = 'hidden'
  tStage.render()
  $('t-timer').style.visibility = 'hidden'
  $('t-note').textContent = 'hidden'
  $('t-canvas').setAttribute('aria-label', 'Stimulus hidden. Enter your guess.')
  ;($('t-guess') as HTMLElement & {inert: boolean}).inert = false
  announce('Time is up. Now, your guess.')
  range.focus({preventScroll: true})
}

function showErr(msg: string): void {
  const e = $('t-err')
  e.textContent = msg
  e.hidden = false
}
function hideErr(): void {
  $('t-err').hidden = true
}

async function lockIn(): Promise<void> {
  if (phase !== 'guess') return
  const t = curTask()
  let v = Number.parseInt(num.value, 10)
  if (Number.isNaN(v)) v = Number(range.value)
  v = Math.min(t.max, Math.max(t.min, v))
  const i = curIdx
  phase = 'sending'
  hideErr()
  const lock = $('lock') as HTMLButtonElement
  lock.disabled = true
  const r = await post<GuessRsp>(Endpoint.Guess, {
    task: i,
    guess: v,
  } satisfies GuessReq)
  if (r.ok) {
    st = r.data
    const a = st.me.answers[i]
    if (a) {
      phase = 'locked'
      startReveal(i, a, st.crowd[i] ?? null)
      return
    }
  }
  const code = r.ok ? 'bad-task' : r.error
  const status = r.ok ? 409 : r.status
  if (status === 409 && (code === 'already-answered' || code === 'bad-task')) {
    showErr('That one is already locked in. Syncing your answers...')
    await syncSoon()
    return
  }
  if (status === 409 && code === 'day-over') {
    showErr("Today's set just closed. Loading the new one...")
    await syncSoon()
    return
  }
  phase = 'guess'
  lock.disabled = false
  if (code === 'out-of-range')
    showErr(`Pick a number from ${t.min} to ${t.max}.`)
  else if (code === 'not-logged-in')
    showErr('Log in to Reddit to lock in your guesses.')
  else if (status === 0) showErr("Couldn't reach the server. Try again.")
  else showErr("Couldn't lock that in. Try again.")
}
$('lock').addEventListener('click', () => void lockIn())

/** Pause so the message can be read, then reload state and carry on from the first open task. */
async function syncSoon(): Promise<void> {
  await new Promise(r => setTimeout(r, reduced() ? 600 : 1400))
  const r = await get<StateRsp>(Endpoint.State)
  if (!r.ok) {
    fail("Couldn't refresh your answers.")
    return
  }
  const prevDay = st.day
  st = r.data
  if (st.day !== prevDay) route()
  else if (firstOpen() === -1) {
    renderResult()
    show('result')
  } else startTask(firstOpen())
}

/* ---------- reveal ---------- */
const DUR: Record<string, number> = {
  count: 2600,
  share: 1700,
  angle: 1700,
  length: 2600,
  area: 2600,
}
const FADES = ['r-line', 'r-nline', 'r-pts']

function startReveal(i: number, a: Answer, crowd: Crowd | null): void {
  const t = st.tasks[i] as Task
  const vd = verdict(a.points)
  pips('r-pips', -1, i + 1)
  rStage.task = t
  rStage.mode = 'reveal'
  rStage.p = 0
  $('r-count').textContent = '0'
  $('r-unit').textContent =
    t.type === 'share' ? '% shaded' : t.type === 'length' ? '% of long' : t.unit
  for (const id of FADES) $(id).classList.remove('on')
  $('stamp').className = 'stamp'
  $('stamp').innerHTML = ''
  const last = st.me.answers.filter(Boolean).length >= st.tasks.length
  $('next').textContent = last ? 'See results' : 'Next'
  show('reveal')
  rStage.render()
  $('r-line').textContent =
    `You ${a.guess} · Truth ${a.truth} · ${offText(t.type, a.guess, a.truth)}`
  $('r-pts').innerHTML =
    `+${a.points}<small>/ 100${crowd ? ` · crowd ${crowd.points}` : ''}</small>`
  $('r-nline').innerHTML =
    nlineSVG(t, a.truth, a.guess, crowd) +
    (crowd
      ? ''
      : '<p class="nocrowd">You’re among the first today — the crowd gathers by morning</p>')
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    rStage.p = 1
    rStage.render()
    $('r-count').textContent = String(a.truth)
    for (const id of FADES) $(id).classList.add('on')
    let h = 0
    for (const ch of `${st.day}${i}`) h = (h * 31 + ch.charCodeAt(0)) % 997
    const rot = (h / 997) * 8 - 11
    const el = $('stamp')
    el.style.setProperty('--rot', `${rot.toFixed(1)}deg`)
    el.style.transform = `rotate(${rot.toFixed(1)}deg)`
    el.innerHTML = stampSVG(vd)
    el.className = `stamp on${reduced() ? '' : ' slam'}`
    announce(
      `${vd}. ${$('r-line').textContent}. ${a.points} points.${crowd ? '' : ' You’re among the first today. The crowd gathers by morning.'}`,
    )
  }
  const dur = reduced() ? 0 : (DUR[t.type] ?? 1700)
  cancelAnimationFrame(revRaf)
  if (!dur) {
    finish()
    return
  }
  const t0 = performance.now()
  const frame = (now: number): void => {
    const u = Math.min(1, (now - t0) / dur)
    const p = t.type === 'count' ? 1 - (1 - u) ** 1.6 : ease(u)
    rStage.p = p
    rStage.render()
    $('r-count').textContent = String(counterValue(t, p, a.truth))
    if (u < 1) revRaf = requestAnimationFrame(frame)
    else finish()
  }
  frame(t0)
}

$('next').addEventListener('click', () => {
  cancelAnimationFrame(revRaf)
  const i = firstOpen()
  if (i === -1) {
    renderResult()
    show('result')
  } else startTask(i)
})

/* ---------- result ---------- */
function biasBar(frac: number): string {
  const w = Math.abs(frac) * 27
  return `<svg viewBox="0 0 58 12" aria-hidden="true"><line x1="2" y1="6" x2="56" y2="6" stroke="rgba(27,42,74,.25)"/><rect x="${frac >= 0 ? 29 : 29 - w}" y="2" width="${Math.max(1, w)}" height="8" fill="#0b6e99"/><line x1="29" y1="0" x2="29" y2="12" stroke="#1b2a4a" stroke-width="1.5"/></svg>`
}

let shareLocked = false
function renderResult(): void {
  const answers = st.me.answers as Answer[]
  const total = answers.reduce((s, a) => s + a.points, 0)
  const crowds = st.crowd
  const withCrowd = crowds.map((c, i) => (c ? i : -1)).filter(i => i >= 0)
  const crowdTotal =
    withCrowd.length === st.tasks.length
      ? crowds.reduce((s, c) => s + (c?.points ?? 0), 0)
      : null
  const beat = withCrowd.filter(
    i => (answers[i]?.points ?? 0) > (crowds[i]?.points ?? 0),
  ).length
  $('res-title').textContent = `Ballpark #${st.dayNo} · day result`
  $('res-pct').innerHTML =
    st.me.percentile !== null
      ? `Sharper than <span class="pn">${pct(st.me.percentile)}%</span> of players today`
      : 'You’re the first to finish today'
  $('res-score').textContent = String(total)
  $('res-stamp').innerHTML =
    crowdTotal === null
      ? 'The crowd gathers by morning'
      : total > crowdTotal
        ? stampSVG('BEAT THE CROWD')
        : total === crowdTotal
          ? 'You tied the crowd'
          : `The crowd edged you by ${crowdTotal - total} ${crowdTotal - total === 1 ? 'point' : 'points'}`
  $('res-streak').textContent = `Streak ${st.me.streak}`
  $('res-beat').textContent = withCrowd.length
    ? `Beat the crowd on ${beat} of ${withCrowd.length} tasks${beat ? '' : ' (a rare feat)'}`
    : ''
  $('res-beat').hidden = !withCrowd.length
  $('res-rows').innerHTML = st.tasks
    .map((t, i) => {
      const a = answers[i] as Answer
      const c = crowds[i]
      const b = st.me.bias.find(x => x.type === t.type)
      const tick =
        c && a.points > c.points
          ? '<span class="tk" title="beat the crowd">&#10003;</span> '
          : ''
      return `<div class="row"><span class="lab">${LABEL[t.type]}</span><span><b>${a.points}</b> ${c ? `<span class="cr">${tick}crowd ${c.points}</span>` : ''}</span><span class="bias">${b ? `${biasBar(biasFrac(t.type, b.bias))}<span>${esc(biasText(t.type, b.bias))}</span>` : '<span class="cr">&ndash;</span>'}</span></div>`
    })
    .join('')

  $('share-text').textContent =
    `Ballpark #${st.dayNo} · ${total}/500${crowdTotal === null ? '' : ` · beat the crowd ${beat}/${st.tasks.length}`} · streak ${st.me.streak}`
  const share = $('share') as HTMLButtonElement
  if (!shareLocked) {
    share.textContent = 'Share result'
    share.disabled = false
    share.dataset.mode = 'post'
  }
  $('to-yday').hidden = !st.result
  const join = $('join') as HTMLButtonElement
  if (sub && !join.dataset.state) {
    join.textContent = `Join r/${sub}`
    join.hidden = false
  }
}

function tickCd(): void {
  $('cd').textContent = countdown(st.nextAt)
}

async function copyText(txt: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(txt)
    return true
  } catch {
    const ta = $('share-text') as HTMLTextAreaElement
    ta.focus()
    ta.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    }
  }
}

$('share').addEventListener('click', async () => {
  const btn = $('share') as HTMLButtonElement
  const txt = $('share-text').textContent ?? ''
  if (btn.dataset.mode === 'copy') {
    const ok = await copyText(txt)
    btn.textContent = ok ? 'Copied' : 'Select + copy'
    announce(ok ? 'Copied to clipboard' : 'Select the text and copy it')
    setTimeout(() => {
      btn.textContent = 'Copy text'
    }, 1800)
    return
  }
  btn.disabled = true
  btn.textContent = 'Posting...'
  const r = await post<{ok: true}>(Endpoint.Comment, {text: txt})
  if (r.ok) {
    shareLocked = true
    btn.textContent = 'Shared'
    announce('Shared as a comment')
    return
  }
  btn.disabled = false
  btn.dataset.mode = 'copy'
  btn.textContent = 'Copy text'
  announce("Couldn't post the comment. Copy the text instead.")
})

$('join').addEventListener('click', async () => {
  const btn = $('join') as HTMLButtonElement
  btn.disabled = true
  const r = await post<{ok: true}>(Endpoint.Subscribe, {})
  if (r.ok) {
    btn.dataset.state = 'joined'
    btn.textContent = `Joined r/${sub}`
    announce(`Joined r/${sub}`)
  } else {
    btn.dataset.state = 'failed'
    btn.hidden = true
  }
})

/* ---------- morning sheet ---------- */
let sheetFrom: 'intro' | 'result' = 'intro'
function renderMorning(from: 'intro' | 'result'): void {
  sheetFrom = from
  const r = st.result as DayResult
  const mine = st.myResult
  $('mo-back').hidden = from !== 'result'
  $('mo-skip').hidden = from !== 'intro'
  $('mo-go').hidden = from !== 'intro'
  $('mo-date').textContent = `Ballpark #${r.dayNo} · ${fmtDate(r.day)}`
  $('mo-title').textContent =
    r.crowdError !== null && r.crowdBeats !== null
      ? `The crowd was ${err1(r.crowdError)}% off — sharper than ${pct(r.crowdBeats)}% of its players`
      : `${r.players} played #${r.dayNo}. Too few for a crowd reading.`
  $('mo-rows').innerHTML = r.tasks
    .map((t, i) => {
      const g = mine?.[i]?.guess ?? null
      const c = t.crowd
      return `<div class="mrow"><span class="lab">${LABEL[t.type]}</span>${miniHistSVG(LABEL[t.type], t, t.truth, c, g)}<span class="vals"><span class="k-t">&#9670; ${t.truth}</span>${c ? `<br><span class="k-c">&#9632; ${Math.round(c.median)}</span>` : ''}${g !== null ? `<br><span class="k-y">&#9679; ${g}</span>` : ''}</span></div>`
    })
    .join('')
  const me = st.me.username
  $('mo-top').innerHTML = r.top
    .slice(0, 3)
    .map(
      (p, i) =>
        `<div${p.n === me ? ' class="me"' : ''}><b>#${i + 1} ${p.p}</b><span>u/${esc(p.n)}</span><small>${p.n === me ? 'you' : 'most accurate'}</small></div>`,
    )
    .join('')
}

function leaveMorning(): void {
  if (sheetFrom === 'result') {
    show('result')
    return
  }
  const i = firstOpen()
  if (i === -1) {
    renderResult()
    show('result')
  } else startTask(i)
}
$('mo-go').addEventListener('click', leaveMorning)
$('mo-skip').addEventListener('click', leaveMorning)
$('mo-back').addEventListener('click', leaveMorning)
$('to-yday').addEventListener('click', () => {
  renderMorning('result')
  show('morning')
})
$('retry').addEventListener('click', () => void loadState())

void loadState()
