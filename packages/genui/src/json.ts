import type { JsonObject, JsonValue } from './types'

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function hasOwn(value: object, key: string): boolean {
  // ES2016 target: Object.hasOwn is ES2022.
  // eslint-disable-next-line e18e/prefer-object-has-own
  return Object.prototype.hasOwnProperty.call(value, key)
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return true
  }
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isJsonValue(item)) return false
    }
    return true
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      if (!isJsonValue(value[key])) return false
    }
    return true
  }
  return false
}

export function cloneJson<T extends JsonValue>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => cloneJson(item)) as unknown as T
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Readonly<Record<string, JsonValue>>
    const copy: Record<string, JsonValue> = {}
    for (const key of Object.keys(source)) {
      copy[key] = cloneJson(source[key])
    }
    return copy as T
  }
  return value
}

export function cloneObject(value: JsonObject): JsonObject {
  return cloneJson(value) as JsonObject
}

export function ownValue(value: Record<string, unknown>, key: string): unknown {
  if (!hasOwn(value, key)) return undefined
  return value[key]
}

export function jsonEqual(
  a: JsonValue | undefined,
  b: JsonValue | undefined,
): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!jsonEqual(a[index], b[index])) return false
    }
    return true
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) {
      if (!hasOwn(b, key)) return false
      if (!jsonEqual(a[key] as JsonValue, b[key] as JsonValue)) return false
    }
    return true
  }
  return false
}

export function safeDictionary(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>
}
