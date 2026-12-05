import type { NormalizedComponent } from './catalog'
import type { Surface } from './surface'
import type {
  AgentActionEnvelope,
  CreateSurfacePayload,
  Diagnostic,
  GenUiController,
  GenUiControllerOptions,
  JsonValue,
  Result,
  SurfaceId,
} from './types'

import {
  componentGraphDepth,
  normalizeComponentList,
  stageComponents,
} from './catalog'
import { fail, succeed } from './diagnostic'
import { GENUI_LIMITS } from './limits'
import { parseCreateSurface, parseEnvelope } from './protocol'
import {
  createSurface,
  dispatchComponentAction,
  disposeSurface,
  mountSurface,
  unmountSurface,
  updateDefinitions,
  writeData,
} from './surface'

export function createGenUiController(
  options: GenUiControllerOptions = {},
): GenUiController {
  const surfaces = new Map<SurfaceId, Surface>()
  const retired = new Set<SurfaceId>()
  let generation = 0
  let disposed = false

  function diagnostic(value: Diagnostic): void {
    if (disposed) return
    options.onDiagnostic?.(value)
  }

  function failDisposed<T>(): Result<T> {
    return fail('GENUI_CONTROLLER_DISPOSED', 'GenUI controller 已释放', {
      source: 'protocol',
    })
  }

  function liveSurface(id: SurfaceId): Result<Surface> {
    if (disposed) return failDisposed()
    const surface = surfaces.get(id)
    if (surface && !surface.disposed) return succeed(surface)
    return fail('GENUI_SURFACE_UNKNOWN', `未知 Surface：${id}`, {
      source: 'protocol',
      surfaceId: id,
    })
  }

  function createAndMount(payload: CreateSurfacePayload): Result<SurfaceId> {
    const id = payload.surfaceId
    if (surfaces.has(id) || retired.has(id)) {
      return fail('GENUI_INTEGRITY', `Surface 已存在：${id}`, {
        source: 'protocol',
        surfaceId: id,
      })
    }
    const empty = new Map<string, NormalizedComponent>()
    let definitions: ReadonlyMap<string, NormalizedComponent> = empty
    if (payload.components !== undefined) {
      const normalized = normalizeComponentList(
        payload.components,
        payload.catalogId,
        '/createSurface/components',
      )
      if (!normalized.ok) return normalized
      const staged = stageComponents(empty, normalized.value)
      if (!staged.ok) {
        return fail(staged.error.code, staged.error.message, {
          source: 'protocol',
          surfaceId: id,
          componentId: staged.error.id,
          path: staged.error.path,
        })
      }
      definitions = staged.value.definitions
      const depth = componentGraphDepth(definitions)
      if (depth > GENUI_LIMITS.maxGraphDepth) {
        return fail('GENUI_GRAPH_DEPTH_LIMIT', '组件图深度超过上限', {
          source: 'protocol',
          surfaceId: id,
          path: '/createSurface/components',
        })
      }
    }
    const surface = createSurface(
      id,
      payload.catalogId,
      definitions,
      payload.dataModel || {},
    )
    surfaces.set(id, surface)
    return succeed(id)
  }

  return {
    createSurface(payload: CreateSurfacePayload): Result<SurfaceId> {
      if (disposed) return failDisposed()
      const checked = parseCreateSurface(payload)
      if (!checked.ok) return checked
      return createAndMount(checked.value)
    },
    mount(
      surfaceId: SurfaceId,
      container: Element | DocumentFragment,
    ): Result<() => void> {
      const surface = liveSurface(surfaceId)
      if (!surface.ok) return surface
      const current = surface.value.mount
      if (current) unmountSurface(surface.value)
      const mountGeneration = ++generation
      const mounted = mountSurface(surface.value, container, mountGeneration, {
        onDiagnostic: diagnostic,
        onAction: options.onAction,
      })
      if (!mounted.ok) return mounted
      let stopped = false
      return succeed(() => {
        if (stopped) return
        stopped = true
        if (
          surface.value.mount &&
          surface.value.mount.generation === mountGeneration
        ) {
          unmountSurface(surface.value)
        }
      })
    },
    applyMessage(input: unknown): Result<void> {
      if (disposed) return failDisposed()
      const envelope = parseEnvelope(input)
      if (!envelope.ok) return envelope
      const command = envelope.value
      if (command.kind === 'createSurface') {
        const created = createAndMount(command.payload)
        return created.ok ? succeed(undefined) : created
      }
      const live = liveSurface(command.surfaceId)
      if (!live.ok) return live
      const surface = live.value

      if (command.kind === 'updateComponents') {
        const normalized = normalizeComponentList(
          command.components,
          surface.catalogId,
          '/updateComponents/components',
        )
        if (!normalized.ok) return normalized
        const staged = stageComponents(surface.definitions, normalized.value)
        if (!staged.ok) {
          return fail(staged.error.code, staged.error.message, {
            source: 'protocol',
            surfaceId: surface.id,
            componentId: staged.error.id,
            path: staged.error.path,
          })
        }
        const depth = componentGraphDepth(staged.value.definitions)
        if (depth > GENUI_LIMITS.maxGraphDepth) {
          return fail('GENUI_GRAPH_DEPTH_LIMIT', '组件图深度超过上限', {
            source: 'protocol',
            surfaceId: surface.id,
            path: '/updateComponents/components',
          })
        }
        updateDefinitions(
          surface,
          staged.value.definitions,
          staged.value.changed,
          {
            onDiagnostic: diagnostic,
            onAction: options.onAction,
          },
        )
        return succeed(undefined)
      }

      if (command.kind === 'updateDataModel') {
        return writeData(surface, command.path, command.value)
      }

      surfaces.delete(surface.id)
      retired.add(surface.id)
      disposeSurface(surface)
      return succeed(undefined)
    },
    updateData(
      surfaceId: SurfaceId,
      path: string | undefined,
      value: JsonValue,
    ): Result<void> {
      if (disposed) return failDisposed()
      const live = liveSurface(surfaceId)
      if (!live.ok) return live
      return writeData(live.value, path, value)
    },
    dispatchAction(
      surfaceId: SurfaceId,
      componentId: string,
    ): Result<AgentActionEnvelope> {
      if (disposed) return failDisposed()
      const live = liveSurface(surfaceId)
      if (!live.ok) return live
      const action = dispatchComponentAction(live.value, componentId)
      if (!action.ok) return action
      options.onAction?.(action.value)
      return action
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      for (const surface of surfaces.values()) disposeSurface(surface)
      surfaces.clear()
      for (const id of retired) {
        if (!surfaces.has(id)) retired.add(id)
      }
    },
  }
}
