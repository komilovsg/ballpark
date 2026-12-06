import {redis} from '@devvit/web/server'

/** Redis keys. One installation serves one subreddit, so keys carry no prefix. */
export const Key = {
  /** hash username -> guess, one per task */
  answers: (day: string, task: number) => `answers:${day}:${task}`,
  /** hash username -> '1' for everyone with at least one answer */
  played: (day: string) => `played:${day}`,
  /** zset username -> day total, finished players only */
  totals: (day: string) => `totals:${day}`,
  streak: (username: string) => `streak:${username}`,
  bias: (username: string) => `bias:${username}`,
  /** frozen DayResult */
  result: (day: string) => `result:${day}`,
  /** hash source -> '1' once that source froze the result */
  froze: (day: string) => `froze:${day}`,
  /** hash step -> done marker for the Reddit side of one close */
  social: (day: string, source: string) => `social:${day}:${source}`,
  lock: (day: string) => `lock:close:${day}`,
} as const

export async function getJson<T>(key: string): Promise<T | null> {
  const raw = await redis.get(key)
  return raw ? (JSON.parse(raw) as T) : null
}

export async function setJson(key: string, value: unknown): Promise<void> {
  await redis.set(key, JSON.stringify(value))
}
