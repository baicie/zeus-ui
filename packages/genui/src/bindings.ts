import type { Accessor } from '@zeus-web/zeus-compat'
import type { Path } from './pointer'
import type { JsonObject, JsonValue } from './types'
import {
  batch,
  createEffect,
  createRoot,
  createSignal,
  onCleanup,
} from '@zeus-web/zeus-compat'
import { at, pathPrefix, tokens } from './pointer'

export type Stop = () => void

interface Cell {
  path: Path
  read: Accessor<JsonValue | undefined>
  write: (value: JsonValue | undefined) => void
  last: JsonValue | undefined
  users: number
}

export interface PathBindings {
  watch: (
    pointer: string,
    paint: (value: JsonValue | undefined) => void,
  ) => Stop
  read: (pointer: string) => JsonValue | undefined
  commit: (next: JsonObject, changed: Path) => void
  getModel: () => JsonObject
  dispose: () => void
}

export function createPathBindings(initial: JsonObject): PathBindings {
  let model = initial
  let disposed = false
  const live = new Map<string, Cell>()

  function makeCell(pointer: string): Cell {
    const path = tokens(pointer)
    const last = at(model, path)
    const [read, write] = createSignal<JsonValue | undefined>(last)
    return { path, read, write, last, users: 0 }
  }

  function refresh(cell: Cell, next: JsonObject): void {
    const value = at(next, cell.path)
    if (Object.is(value, cell.last)) return
    cell.last = value
    cell.write(value)
  }

  return {
    watch(
      pointer: string,
      paint: (value: JsonValue | undefined) => void,
    ): Stop {
      if (disposed) return () => {}
      const cell = live.get(pointer) || makeCell(pointer)
      live.set(pointer, cell)
      cell.users += 1
      let stopped = false
      const stop = createRoot(dispose => {
        createEffect(() => {
          paint(cell.read())
        })
        onCleanup(() => {
          if (stopped) return
          stopped = true
          cell.users -= 1
          if (cell.users <= 0 && live.get(pointer) === cell) {
            live.delete(pointer)
          }
        })
        return dispose
      })
      return () => {
        if (stopped) return
        stop()
      }
    },
    read(pointer: string): JsonValue | undefined {
      return at(model, tokens(pointer))
    },
    commit(next: JsonObject, changed: Path): void {
      if (disposed || next === model) return
      batch(() => {
        model = next
        for (const cell of live.values()) {
          if (
            pathPrefix(changed, cell.path) ||
            pathPrefix(cell.path, changed)
          ) {
            refresh(cell, next)
          }
        }
      })
    },
    getModel(): JsonObject {
      return model
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      live.clear()
    },
  }
}
