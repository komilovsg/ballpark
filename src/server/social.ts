import {context, type Post, reddit} from '@devvit/web/server'
import type {DayResult, PostData} from '../shared/api.ts'

/** Reddit calls never decide game state: log and move on. */
export async function attempt<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await fn()
  } catch (err) {
    console.error(
      `${label} failed; ${err instanceof Error ? err.message : err}`,
    )
    return undefined
  }
}

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`

/** Post for the day after a closed one; it opens on the closed day's result. */
export function dayTitle(nextNo: number, r: DayResult | null): string {
  const base = `Ballpark #${nextNo} — five quick guesses`
  if (r && r.crowdError !== null)
    return `${base} · yesterday the crowd was ${pct(r.crowdError)} off`
  return base
}

export function summaryText(r: DayResult): string {
  const lines = [`**Ballpark #${r.dayNo} — results**`, '']
  if (!r.players) lines.push('Nobody played this one.')
  else
    lines.push(
      `${r.players} ${r.players === 1 ? 'player' : 'players'}.`,
      r.crowdError === null
        ? 'Too few answers for a crowd line.'
        : `The crowd was ${pct(r.crowdError)} off${
            r.crowdBeats === null
              ? ''
              : ` — sharper than ${Math.round(r.crowdBeats * 100)}% of its members`
          }.`,
    )
  lines.push('', '| Task | Truth | Crowd median |', '| --- | --- | --- |')
  for (const t of r.tasks)
    lines.push(
      `| ${t.prompt} | ${t.truth} ${t.unit} | ${
        t.crowd ? `${Math.round(t.crowd.median * 10) / 10} ${t.unit}` : '—'
      } |`,
    )
  if (r.top.length) {
    lines.push('', 'Sharpest eyes:')
    r.top.forEach((t, i) => {
      lines.push(`${i + 1}. u/${t.n} — ${t.p}/500`)
    })
  }
  return lines.join('\n')
}

/** Custom post, stickied. Returns undefined if Reddit refused. */
export async function submit(
  title: string,
  postData: PostData,
  text: string,
): Promise<Post | undefined> {
  const post = await attempt('submit post', () =>
    reddit.submitCustomPost({
      title,
      entry: 'default',
      postData,
      textFallback: {text},
    }),
  )
  if (post) await attempt('sticky post', () => post.sticky(1))
  return post
}

export function postFirst(no: number): Promise<Post | undefined> {
  return submit(
    `Ballpark #${no} — five quick guesses`,
    {},
    'Ballpark: five quick estimation tasks every day, and the whole subreddit plays as one crowd.',
  )
}

/** Sticky app comment under a post. True when it landed. */
export async function summaryComment(
  postId: `t3_${string}`,
  text: string,
): Promise<boolean> {
  const c = await attempt('summary comment', () =>
    reddit.submitComment({id: postId, text, runAs: 'APP'}),
  )
  if (!c) return false
  await attempt('sticky comment', () => c.distinguish(true))
  return true
}

/** Set flairs one by one; true only when all of them landed. */
export async function setFlairs(
  flairs: {username: string; text: string}[],
): Promise<boolean> {
  const subredditName = context.subredditName
  if (!subredditName) return false
  let ok = true
  for (const f of flairs) {
    const done = await attempt(`flair u/${f.username}`, async () => {
      await reddit.setUserFlair({
        subredditName,
        username: f.username,
        text: f.text,
      })
      return true
    })
    if (!done) ok = false
  }
  return ok
}
