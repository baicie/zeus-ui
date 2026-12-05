import type { SurfaceRuntime } from '../runtime'
import type { JsonObject, JsonValue } from '../types'
import { isRecord } from '../json'

export function labelOf(
  runtime: SurfaceRuntime,
  value: JsonValue | undefined,
  fallback: string,
): string {
  if (typeof value === 'string') return value
  if (isRecord(value)) {
    const target = (value as JsonObject)['@path']
    if (typeof target === 'string') {
      const resolved = runtime.paths.read(target)
      return typeof resolved === 'string' ? resolved : fallback
    }
  }
  return fallback
}
