import type { Diagnostic, Result } from './types'

export function fail<T>(
  code: string,
  message: string,
  details: Omit<Diagnostic, 'code' | 'message'> = {},
): Result<T> {
  return {
    ok: false,
    error: Object.assign({ code, message }, details),
  }
}

export function succeed<T>(value: T): Result<T> {
  return { ok: true, value }
}

export function protocolError(
  surfaceId: string | undefined,
  path: string | undefined,
  code: string,
  message: string,
): Result<never> {
  return fail(code, message, {
    source: 'protocol',
    surfaceId,
    path,
  })
}
