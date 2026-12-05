import type { ComponentInstance } from '../dom'
import type { SurfaceRuntime } from '../runtime'
import type { JsonValue } from '../types'

import { isRecord } from '../json'
import { byteLength, GENUI_LIMITS } from '../limits'

interface LogEntry {
  id: string
  text: string
  level: string
}

export function mountLogViewer(
  runtime: SurfaceRuntime,
  definition: Readonly<Record<string, JsonValue>>,
  instance: ComponentInstance,
): void {
  const document = runtime.document
  const element = instance.element
  element.setAttribute('data-zw-genui', 'log-viewer')
  const list = document.createElement('ol')
  list.setAttribute('role', 'log')
  element.append(list)
  const entries = definition.entries
  if (!isPath(entries)) return
  instance.stops.push(
    runtime.paths.watch(entries['@path'], value => {
      const parsed = normalizeEntries(value)
      if (!parsed.ok) {
        runtime.report({
          code: parsed.code,
          message: parsed.message,
          surfaceId: runtime.id,
          componentId: instance.id,
          path: entries['@path'],
          source: 'render',
        })
        return
      }
      patchLogs(list, parsed.value, document)
    }),
  )
}

function patchLogs(
  list: Element,
  entries: readonly LogEntry[],
  document: Document,
): void {
  const keep = new Set(entries.map(entry => entry.id))
  for (const child of Array.from(list.children)) {
    if (!keep.has(child.getAttribute('data-log-id') || '')) child.remove()
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    let row = list.children[index] as HTMLElement | undefined
    if (!row || row.getAttribute('data-log-id') !== entry.id) {
      const existing = list.querySelector(
        `[data-log-id="${escapeAttribute(entry.id)}"]`,
      ) as HTMLElement | null
      if (existing) {
        row = existing
        list.insertBefore(existing, list.children[index] || null)
      } else {
        row = document.createElement('li')
        row.setAttribute('data-log-id', entry.id)
        row.setAttribute('data-level', entry.level)
        list.insertBefore(row, list.children[index] || null)
      }
    }
    row.setAttribute('data-level', entry.level)
    if (row.textContent !== entry.text) row.textContent = entry.text
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/["\\]/g, '\\$&')
}

function normalizeEntries(
  value: JsonValue | undefined,
):
  | { ok: true; value: LogEntry[] }
  | { ok: false; code: string; message: string } {
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value)) {
    return { ok: false, code: 'GENUI_LOGS', message: 'entries 必须是数组' }
  }
  if (value.length > GENUI_LIMITS.maxLogEntries) {
    return {
      ok: false,
      code: 'GENUI_LOG_LIMIT',
      message: `entries 超过上限 ${GENUI_LIMITS.maxLogEntries}`,
    }
  }
  const seen = new Set<string>()
  const result: LogEntry[] = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (!isRecord(entry)) {
      return {
        ok: false,
        code: 'GENUI_LOGS',
        message: `entries/${index} 必须是对象`,
      }
    }
    const id = entry.id
    const text = entry.text
    const level = entry.level
    if (typeof id !== 'string' || id.length === 0) {
      return {
        ok: false,
        code: 'GENUI_LOGS',
        message: `entries/${index}/id 必须非空`,
      }
    }
    if (seen.has(id)) {
      return {
        ok: false,
        code: 'GENUI_LOGS',
        message: `entries/${index}/id 重复`,
      }
    }
    if (typeof text !== 'string') {
      return {
        ok: false,
        code: 'GENUI_LOGS',
        message: `entries/${index}/text 必须是字符串`,
      }
    }
    if (byteLength(text) > GENUI_LIMITS.maxLogTextBytes) {
      return {
        ok: false,
        code: 'GENUI_LOG_TEXT_LIMIT',
        message: `entries/${index}/text 超过字节上限`,
      }
    }
    if (
      level !== undefined &&
      level !== 'debug' &&
      level !== 'info' &&
      level !== 'warn' &&
      level !== 'error'
    ) {
      return {
        ok: false,
        code: 'GENUI_LOGS',
        message: `entries/${index}/level 无效`,
      }
    }
    seen.add(id)
    result.push({ id, text, level: typeof level === 'string' ? level : 'info' })
  }
  return { ok: true, value: result }
}

function isPath(
  value: JsonValue | undefined,
): value is Readonly<{ '@path': string }> {
  return (
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    typeof value['@path'] === 'string'
  )
}
