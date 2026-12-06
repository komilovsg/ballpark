import {requestExpandedMode} from '@devvit/web/client'
import {Endpoint, type StateRsp} from '../shared/api.ts'
import {heroSVG} from './draw.ts'
import {get} from './net.ts'
import {$, err1, fmtDate} from './util.ts'

const load = $('load')
const fail = $('fail')
const card = $('card')

function expand(ev: MouseEvent): void {
  try {
    requestExpandedMode(ev, 'game')
  } catch {
    location.href = `game.html${location.search}`
  }
}

function render(s: StateRsp): void {
  const n = s.me.answers.filter(Boolean).length
  const total = s.tasks.length || 5
  $('hero').innerHTML = heroSVG()
  $('card-no').textContent = `#${s.dayNo}`
  $('card-date').textContent = `${fmtDate(s.day)} · UTC`
  $('card-played').innerHTML =
    s.playersToday > 0
      ? `<b>${s.playersToday}</b> ${s.playersToday === 1 ? 'player' : 'players'}`
      : 'Be the first today'
  const y = s.result
  $('y-dt').hidden = !y
  $('card-yday').hidden = !y
  if (y) {
    $('card-yday').innerHTML =
      y.crowdError !== null
        ? `the crowd was <b>${err1(y.crowdError)}%</b> off`
        : `<b>${y.players}</b> ${y.players === 1 ? 'player' : 'players'}`
  }
  const play = $('play')
  play.textContent =
    n >= total
      ? 'See today’s result'
      : n > 0
        ? `Finish today’s five (${n}/${total})`
        : 'Play today’s five'
  load.hidden = true
  fail.hidden = true
  card.hidden = false
}

async function boot(): Promise<void> {
  card.hidden = true
  fail.hidden = true
  load.hidden = false
  const r = await get<StateRsp>(Endpoint.State)
  if (r.ok) {
    render(r.data)
    return
  }
  load.hidden = true
  fail.hidden = false
}

$('play').addEventListener('click', expand)
$('retry').addEventListener('click', () => void boot())
void boot()
