import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit} from '@devvit/web/server'
import type {TriggerResponse, UiResponse} from '@devvit/web/shared'
import {
  type CommentReq,
  Endpoint,
  EndpointMethod,
  type ErrorRsp,
  type OkRsp,
  type StateRsp,
} from '../shared/api.ts'
import {
  closeDay,
  dayJustEnded,
  getState,
  makeGuess,
  postToday,
  utcDay,
} from './game.ts'

type AnyRsp = StateRsp | OkRsp | UiResponse | TriggerResponse | ErrorRsp

const COMMENT_MAX = 500

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    await route(reqMsg, rspMsg)
  } catch (err) {
    console.error(`server error; ${err instanceof Error ? err.stack : err}`)
    const rsp: ErrorRsp = {error: 'server error', status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(reqMsg.url ?? '/', 'http://localhost')
  const endpoint = url.pathname.slice(1) as Endpoint
  const method = EndpointMethod[endpoint]

  let rsp: AnyRsp
  if (method !== reqMsg.method) {
    rsp = {error: 'not found', status: 404}
  } else {
    switch (endpoint) {
      case Endpoint.State:
        rsp = await getState(context.username, context.postData)
        break
      case Endpoint.Guess:
        rsp = await routeGuess(reqMsg)
        break
      case Endpoint.Comment:
        rsp = await routeComment(reqMsg)
        break
      case Endpoint.Subscribe:
        rsp = await routeSubscribe()
        break
      case Endpoint.OnAppInstall:
        await postToday()
        rsp = {}
        break
      case Endpoint.OnMenuNewPost:
        rsp = await routeMenuNewPost()
        break
      case Endpoint.OnMenuCloseDay:
        rsp = await routeMenuCloseDay()
        break
      case Endpoint.OnSchedulerDay:
        rsp = await routeSchedulerDay()
        break
      default:
        endpoint satisfies never
        rsp = {error: 'not found', status: 404}
        break
    }
  }

  writeJson('status' in rsp ? rsp.status : 200, rsp, rspMsg)
}

async function routeGuess(
  reqMsg: IncomingMessage,
): Promise<StateRsp | ErrorRsp> {
  const body = await readJson<unknown>(reqMsg).catch(() => null)
  const out = await makeGuess(context.username, body, context.postData)
  if (out.ok) return out.state
  const status =
    out.error === 'not-logged-in'
      ? 401
      : out.error === 'bad-request'
        ? 400
        : 409
  return {error: out.error, status}
}

async function routeComment(
  reqMsg: IncomingMessage,
): Promise<OkRsp | ErrorRsp> {
  const req = await readJson<Partial<CommentReq>>(reqMsg).catch(() => null)
  const text =
    typeof req?.text === 'string' ? req.text.trim().slice(0, COMMENT_MAX) : ''
  if (!text) return {error: 'empty comment', status: 400}
  const postId = context.postId
  if (!postId) return {error: 'no post', status: 400}
  try {
    const c = await reddit.submitComment({id: postId, text, runAs: 'USER'})
    // Until the app is approved for user actions, Reddit posts this as the
    // app account. Name the player so the thread knows who wrote it.
    const me = context.username
    if (me && c.authorName.toLowerCase() !== me.toLowerCase())
      await c.edit({text: `**u/${me}:** ${text}`}).catch(() => {})
    return {ok: true}
  } catch (err) {
    console.error(`comment failed; ${err}`)
    return {error: 'comment failed', status: 502}
  }
}

async function routeSubscribe(): Promise<OkRsp | ErrorRsp> {
  try {
    await reddit.subscribeToCurrentSubreddit()
    return {ok: true}
  } catch (err) {
    console.error(`subscribe failed; ${err}`)
    return {error: 'subscribe failed', status: 502}
  }
}

async function routeMenuNewPost(): Promise<UiResponse> {
  const post = await postToday()
  if (!post) return {showToast: 'Could not create the post.'}
  return {
    showToast: {text: 'Post created.', appearance: 'success'},
    navigateTo: post.url,
  }
}

async function routeMenuCloseDay(): Promise<UiResponse> {
  const out = await closeDay(utcDay(Date.now()), 'manual')
  if (!out.closed) return {showToast: `Day not closed: ${out.reason}.`}
  const text = `Day #${out.result.dayNo} closed · ${out.result.players} players.`
  return {showToast: {text, appearance: 'success'}}
}

async function routeSchedulerDay(): Promise<TriggerResponse> {
  const out = await closeDay(dayJustEnded(), 'cron')
  if (!out.closed) console.log(`day close skipped; ${out.reason}`)
  return {}
}

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  reqMsg.on('data', chunk => chunks.push(chunk))
  await once(reqMsg, 'end')
  return JSON.parse(`${Buffer.concat(chunks)}`)
}

function writeJson(status: number, json: unknown, rsp: ServerResponse): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
