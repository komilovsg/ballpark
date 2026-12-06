import {mockMode, mockRequest} from './mock.ts'

export type Res<T> =
  | {ok: true; data: T}
  | {ok: false; status: number; error: string}

/** One JSON request to the Devvit server (or the local mock when ?mock is in the URL). */
export async function request<T>(
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
): Promise<Res<T>> {
  try {
    if (mockMode() !== null) {
      const m = await mockRequest(method, url, body)
      return m.status < 400
        ? {ok: true, data: m.body as T}
        : {ok: false, status: m.status, error: String(m.body)}
    }
    const rsp = await fetch(url, {
      method,
      headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json: unknown = await rsp.json().catch(() => null)
    if (rsp.ok) return {ok: true, data: json as T}
    const err = (json as {error?: string} | null)?.error
    return {ok: false, status: rsp.status, error: err ?? rsp.statusText}
  } catch (err) {
    return {ok: false, status: 0, error: String(err)}
  }
}

export const get = <T>(url: string) => request<T>('GET', url)
export const post = <T>(url: string, body: unknown) =>
  request<T>('POST', url, body)

/** localStorage is wiped on app updates: cosmetic flags only. */
export const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
export const lsSet = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v)
  } catch {}
}
