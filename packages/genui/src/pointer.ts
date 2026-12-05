import type { JsonObject, JsonValue, Result } from './types'
import { fail, succeed } from './diagnostic'
import { hasOwn, isRecord, ownValue } from './json'

export type Path = readonly string[]

export interface WriteResult {
  changed: Path | null
  model: JsonObject
}

export function tokens(pointer: string): Path {
  if (pointer === '' || pointer === '/') return []
  if (pointer.charAt(0) !== '/' || /~(?![01])/.test(pointer)) {
    throw new Error('绝对 JSON Pointer 非法')
  }
  return pointer
    .slice(1)
    .split('/')
    .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
}

export function pointer(path: Path): string {
  if (path.length === 0) return '/'
  return `/${path
    .map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1'))
    .join('/')}`
}

export function parsePointer(value: string | undefined): Result<Path> {
  if (value === undefined || value === '' || value === '/') {
    return succeed([])
  }
  try {
    return succeed(tokens(value))
  } catch (error) {
    return fail('GENUI_PATH_INVALID', String(error), {
      source: 'protocol',
      path: value,
    })
  }
}

export function at(root: JsonValue, path: Path): JsonValue | undefined {
  let value: JsonValue | undefined = root
  for (const key of path) {
    if (value === null || typeof value !== 'object') return undefined
    if (Array.isArray(value)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key)) return undefined
      value = value[Number(key)]
      continue
    }
    if (!isRecord(value)) return undefined
    value = ownValue(value, key) as JsonValue | undefined
  }
  return value
}

function isArrayIndex(segment: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(segment)
}

function copyObject(value: JsonObject): Record<string, JsonValue> {
  const copy: Record<string, JsonValue> = {}
  for (const key of Object.keys(value)) copy[key] = value[key]
  return copy
}

function writeAt(
  current: JsonValue | undefined,
  path: Path,
  index: number,
  value: JsonValue,
): Result<{ changed: Path | null; value: JsonValue | undefined }> {
  if (index === path.length) {
    if (value === null) {
      return succeed({ changed: null, value: undefined })
    }
    return succeed({ changed: path, value })
  }

  const key = path[index]
  const final = index === path.length - 1

  if (Array.isArray(current)) {
    if (!isArrayIndex(key)) {
      return fail('GENUI_ARRAY_INDEX', `数组索引非法：${key}`, {
        source: 'data',
        path: pointer(path),
      })
    }
    const arrayIndex = Number(key)
    if (arrayIndex > current.length) {
      return fail(
        'GENUI_ARRAY_INDEX',
        `数组索引越界：${arrayIndex} > ${current.length}`,
        { source: 'data', path: pointer(path) },
      )
    }
    const copy = current.slice()
    if (final && value === null) {
      if (arrayIndex >= copy.length) {
        return succeed({ changed: null, value: current })
      }
      copy.splice(arrayIndex, 1)
      return succeed({ changed: path.slice(0, -1), value: copy })
    }
    if (arrayIndex === copy.length) {
      copy.push(value)
      return succeed({ changed: path, value: copy })
    }
    const next = writeAt(copy[arrayIndex], path, index + 1, value)
    if (!next.ok) return next
    if (next.value.changed === null) {
      return succeed({ changed: null, value: current })
    }
    copy[arrayIndex] = next.value.value as JsonValue
    return succeed({ changed: next.value.changed, value: copy })
  }

  if (current !== undefined && current !== null && !isRecord(current)) {
    return fail('GENUI_PATH_SCALAR', '不能穿过标量写入更深路径', {
      source: 'data',
      path: pointer(path),
    })
  }

  const object = isRecord(current)
    ? copyObject(current as JsonObject)
    : ({} as Record<string, JsonValue>)

  if (final && value === null) {
    const exists = hasOwn(object, key)
    if (!exists) return succeed({ changed: null, value: current })
    delete object[key]
    return succeed({ changed: path, value: object })
  }

  const hasChild = hasOwn(object, key)
  const child = hasChild ? object[key] : undefined
  if (final) {
    if (Object.is(child, value)) {
      return succeed({ changed: null, value: current })
    }
    object[key] = value
    return succeed({ changed: path, value: object })
  }

  const next = writeAt(child, path, index + 1, value)
  if (!next.ok) return next
  if (next.value.changed === null) {
    return succeed({ changed: null, value: current })
  }
  if (next.value.value === undefined) {
    delete object[key]
  } else {
    object[key] = next.value.value
  }
  return succeed({ changed: next.value.changed, value: object })
}

export function setAt(
  root: JsonObject,
  path: Path,
  value: JsonValue,
): Result<WriteResult> {
  if (path.length === 0) {
    const next =
      value === null ? ({} as JsonObject) : (value as unknown as JsonObject)
    if (!isRecord(next)) {
      return fail('GENUI_ROOT_OBJECT', '数据模型根必须是 JSON 对象', {
        source: 'data',
        path: '/',
      })
    }
    if (jsonObjectEqual(root, next)) {
      return succeed({ changed: null, model: root })
    }
    return succeed({ changed: [], model: next })
  }

  const result = writeAt(root, path, 0, value)
  if (!result.ok) return result
  if (result.value.changed === null) {
    return succeed({ changed: null, model: root })
  }
  return succeed({
    changed: result.value.changed,
    model: result.value.value as JsonObject,
  })
}

function jsonObjectEqual(a: JsonObject, b: JsonObject): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!hasOwn(b, key)) return false
    if (!sameJson(a[key], b[key])) return false
  }
  return true
}

function sameJson(a: JsonValue, b: JsonValue): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!sameJson(a[index], b[index])) return false
    }
    return true
  }
  if (isRecord(a) && isRecord(b)) {
    return jsonObjectEqual(a as JsonObject, b as JsonObject)
  }
  return false
}

export function pathPrefix(prefix: Path, path: Path): boolean {
  if (prefix.length > path.length) return false
  for (let index = 0; index < prefix.length; index += 1) {
    if (prefix[index] !== path[index]) return false
  }
  return true
}
