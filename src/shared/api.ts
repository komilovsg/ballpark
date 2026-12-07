/** Contract between the Ballpark client and server. */

export type TaskType = 'count' | 'share' | 'angle' | 'length' | 'area'

/**
 * One daily task. `params` is everything the client needs to draw the
 * stimulus; it is generated from the day seed and is the same for everyone.
 */
export type Task = {
  type: TaskType
  /** Short question shown above the stimulus. */
  prompt: string
  /** Unit label for the answer: 'dots', '%', '°', 'squares'. */
  unit: string
  /** Allowed answer range and step for the input. */
  min: number
  max: number
  /** Seconds the stimulus stays visible. */
  showFor: number
  params: {[k: string]: number | number[]}
}

/** Crowd numbers for one task; only sent once at least CROWD_MIN players answered. */
export type Crowd = {
  n: number
  median: number
  /** Histogram of guesses over [min, max], BINS equal bins. */
  bins: number[]
  /** Points the median itself would score. */
  points: number
}

/** A locked answer with its outcome. */
export type Answer = {
  guess: number
  truth: number
  points: number
}

export type BiasRow = {
  type: TaskType
  /** Mean signed error over recent days: relative (0.12 = over by 12%) for count/area, absolute for share and length (points) and angle (degrees). */
  bias: number
  days: number
}

/** Frozen result of a finished day, shown in the morning post. */
export type DayResult = {
  day: string
  dayNo: number
  players: number
  tasks: {
    type: TaskType
    prompt: string
    unit: string
    min: number
    max: number
    truth: number
    crowd: Crowd | null
  }[]
  /** Mean relative error of the crowd median across tasks, 0..1. Null without a crowd. */
  crowdError: number | null
  /** Share of players whose day total is below the crowd's total, 0..1. */
  crowdBeats: number | null
  crowdTotal: number | null
  top: {n: string; p: number}[]
  resolvedAt: string
}

export type StateRsp = {
  /** UTC date 'YYYY-MM-DD' and running number of the daily set. */
  day: string
  dayNo: number
  tasks: Task[]
  /** Players who locked at least one answer today. */
  playersToday: number
  /** ISO time of the next set (next 00:00 UTC). */
  nextAt: string
  me: {
    username: string | null
    /** One slot per task; null until locked. */
    answers: (Answer | null)[]
    streak: number
    bias: BiasRow[]
    /** Share of today's finished players with a lower total, 0..1; null until I finish or nobody else has. */
    percentile: number | null
  }
  /** Crowd per task; null for tasks I have not answered yet or with too few answers. */
  crowd: (Crowd | null)[]
  /** Result this post should show: the post's own day for a morning post, else yesterday's. */
  result: DayResult | null
  /** My answers on the day of `result`, if I played it. */
  myResult: (Answer | null)[] | null
}

export type GuessReq = {task: number; guess: number}
/** Fresh state after the answer is locked. 409 ErrorRsp with GuessError otherwise. */
export type GuessRsp = StateRsp
export type GuessError =
  | 'already-answered'
  | 'bad-task'
  | 'out-of-range'
  | 'not-logged-in'
  | 'day-over'

export type ErrorRsp = {error: string; status: number}
export type CommentReq = {text: string}
export type OkRsp = {ok: true}
export type PostData = {day?: string}

export const CROWD_MIN = 3
export const BINS = 24

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  State: 'api/state',
  Guess: 'api/guess',
  Comment: 'api/comment',
  Subscribe: 'api/subscribe',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
  OnMenuCloseDay: 'internal/on/menu/close-day',
  OnSchedulerDay: 'internal/scheduler/day',
} as const

export const EndpointMethod = {
  [Endpoint.State]: 'GET',
  [Endpoint.Guess]: 'POST',
  [Endpoint.Comment]: 'POST',
  [Endpoint.Subscribe]: 'POST',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
  [Endpoint.OnMenuCloseDay]: 'POST',
  [Endpoint.OnSchedulerDay]: 'POST',
} as const satisfies {[endpoint: string]: 'GET' | 'POST'}
