import type { PathBindings } from './bindings'
import type { NormalizedComponent } from './catalog'
import type { ComponentInstance } from './dom'
import type { SurfaceRuntime } from './runtime'
import type {
  AgentActionEnvelope,
  Diagnostic,
  JsonObject,
  JsonValue,
  Result,
  SurfaceId,
} from './types'

import { batch } from '@zeus-web/zeus-compat'
import { createPathBindings } from './bindings'
import { fail, succeed } from './diagnostic'
import {
  compatibleInstance,
  createFaultInstance,
  createInstance,
  createMissingInstance,
  disposeInstance,
  updateInstance,
} from './dom'
import { cloneJson, isRecord } from './json'
import { parsePointer, setAt } from './pointer'

export interface Surface {
  readonly id: SurfaceId
  readonly catalogId: string
  definitions: ReadonlyMap<string, NormalizedComponent>
  readonly paths: PathBindings
  model: JsonObject
  readonly instances: Map<string, ComponentInstance>
  mount: MountRecord | null
  disposed: boolean
}

export interface MountRecord {
  readonly generation: number
  readonly container: Element | DocumentFragment
  readonly host: Element
}

export interface SurfaceOptions {
  onDiagnostic: (diagnostic: Diagnostic) => void
  onAction?: (action: AgentActionEnvelope) => void
}

export function createSurface(
  id: SurfaceId,
  catalogId: string,
  definitions: ReadonlyMap<string, NormalizedComponent>,
  model: JsonObject,
): Surface {
  return {
    id,
    catalogId,
    definitions,
    paths: createPathBindings(model),
    model,
    instances: new Map(),
    mount: null,
    disposed: false,
  }
}

export function writeData(
  surface: Surface,
  path: string | undefined,
  value: JsonValue,
): Result<void> {
  if (surface.disposed) {
    return fail('GENUI_SURFACE_DISPOSED', 'Surface 已释放', {
      source: 'data',
      surfaceId: surface.id,
    })
  }
  const parsed = parsePointer(path)
  if (!parsed.ok) return parsed
  const next = setAt(surface.model, parsed.value, cloneJson(value))
  if (!next.ok) return next
  if (next.value.changed === null) return succeed(undefined)
  surface.model = next.value.model
  surface.paths.commit(next.value.model, next.value.changed)
  return succeed(undefined)
}

export function dispatchComponentAction(
  surface: Surface,
  componentId: string,
): Result<AgentActionEnvelope> {
  if (surface.disposed) {
    return fail('GENUI_SURFACE_DISPOSED', 'Surface 已释放', {
      source: 'action',
      surfaceId: surface.id,
      componentId,
    })
  }
  const instance = surface.instances.get(componentId)
  if (!instance || !instance.interactive || instance.definition === null) {
    return fail('GENUI_ACTION_SOURCE', '动作来源已卸载或不可交互', {
      source: 'action',
      surfaceId: surface.id,
      componentId,
    })
  }
  const action = resolveAction(surface, instance.definition)
  if (!action.ok) return action
  return succeed({
    version: '1.0',
    action: {
      name: action.value.name,
      surfaceId: surface.id,
      sourceComponentId: componentId,
      timestamp: new Date().toISOString(),
      context: action.value.context,
    },
  })
}

function resolveAction(
  surface: Surface,
  definition: NormalizedComponent,
): Result<{ name: string; context: JsonObject }> {
  const action = definition.raw.action
  if (!isRecord(action) || !isRecord(action.event)) {
    return fail('GENUI_ACTION_DEFINITION', '动作定义缺失', {
      source: 'action',
      surfaceId: surface.id,
      componentId: definition.id,
    })
  }
  const name = action.event.name
  if (typeof name !== 'string' || name.length === 0) {
    return fail('GENUI_ACTION_DEFINITION', '动作名缺失', {
      source: 'action',
      surfaceId: surface.id,
      componentId: definition.id,
    })
  }
  const rawContext = action.event.context
  if (rawContext === undefined) return succeed({ name, context: {} })
  const resolved = resolveContext(surface, rawContext, '')
  if (!resolved.ok) return resolved
  return succeed({ name, context: resolved.value as JsonObject })
}

function resolveContext(
  surface: Surface,
  value: unknown,
  path: string,
): Result<JsonValue> {
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === '@path') {
      const target = value['@path']
      if (typeof target !== 'string') {
        return fail('GENUI_ACTION_CONTEXT', '动作绑定路径非法', {
          source: 'action',
          surfaceId: surface.id,
          path,
        })
      }
      const resolved = surface.paths.read(target)
      if (resolved === undefined) {
        return fail(
          'GENUI_ACTION_CONTEXT_UNRESOLVED',
          `动作参数 ${target} 尚无可解析值`,
          { source: 'action', surfaceId: surface.id, path: target },
        )
      }
      return succeed(cloneJson(resolved))
    }
    const object: Record<string, JsonValue> = {}
    for (const key of keys) {
      const child = resolveContext(surface, value[key], `${path}/${key}`)
      if (!child.ok) return child
      object[key] = child.value
    }
    return succeed(object)
  }
  if (Array.isArray(value)) {
    const array: JsonValue[] = []
    for (let index = 0; index < value.length; index += 1) {
      const child = resolveContext(surface, value[index], `${path}/${index}`)
      if (!child.ok) return child
      array.push(child.value)
    }
    return succeed(array)
  }
  return succeed(value as JsonValue)
}

export function mountSurface(
  surface: Surface,
  container: Element | DocumentFragment,
  generation: number,
  options: SurfaceOptions,
): Result<MountRecord> {
  if (surface.disposed) {
    return fail('GENUI_SURFACE_DISPOSED', 'Surface 已释放', {
      source: 'protocol',
      surfaceId: surface.id,
    })
  }
  if (
    container === null ||
    typeof container !== 'object' ||
    typeof (container as { append?: unknown }).append !== 'function' ||
    !container.ownerDocument
  ) {
    return fail('GENUI_MOUNT_CONTAINER', 'mount 容器不可用', {
      source: 'protocol',
      surfaceId: surface.id,
    })
  }
  const host = container.ownerDocument.createElement('div')
  host.setAttribute('data-zw-genui-surface', surface.id)
  host.setAttribute('data-surface-id', surface.id)
  host.style.display = 'block'
  container.append(host)
  surface.mount = { generation, container, host }
  try {
    reconcile(surface, host, options)
  } catch (error) {
    // `reconcile` may have created a root and some children before a factory
    // threw. Removing only the host would leave those instances, their roots and
    // their path subscriptions alive against a detached tree. Release them through
    // the same owner path used by a normal unmount, then drop this mount record.
    unmountSurface(surface)
    return fail(
      'GENUI_RENDER_FAILED',
      error instanceof Error ? error.message : String(error),
      { source: 'render', surfaceId: surface.id },
    )
  }
  return succeed(surface.mount)
}

export function unmountSurface(surface: Surface): void {
  if (surface.mount) {
    surface.mount.host.remove()
    surface.mount = null
  }
  for (const instance of surface.instances.values()) {
    try {
      disposeInstance(instance)
    } catch {
      // Keep releasing the remaining owners.
    }
  }
  surface.instances.clear()
}

export function updateDefinitions(
  surface: Surface,
  definitions: ReadonlyMap<string, NormalizedComponent>,
  changed: ReadonlySet<string>,
  options: SurfaceOptions,
): void {
  if (surface.disposed || changed.size === 0) return
  batch(() => {
    surface.definitions = definitions
  })
  if (surface.mount) reconcile(surface, surface.mount.host, options)
}

function reconcile(
  surface: Surface,
  host: Element,
  options: SurfaceOptions,
): void {
  const document = host.ownerDocument
  const reachable = new Set<string>()
  const runtime = surfaceRuntime(surface, document, options)

  function visit(
    id: string,
    parentId: string | null,
    parentHost: Element,
  ): ComponentInstance {
    reachable.add(id)
    const definition = surface.definitions.get(id)
    const previous = surface.instances.get(id)
    let instance: ComponentInstance

    if (
      previous &&
      previous.parentId === parentId &&
      definition !== undefined &&
      compatibleInstance(previous, definition)
    ) {
      try {
        updateInstance(previous, definition)
        instance = previous
      } catch (error) {
        disposeInstance(previous)
        surface.instances.delete(id)
        instance = createFaultInstance(runtime, definition, parentId, error)
        surface.instances.set(id, instance)
      }
    } else {
      if (previous) {
        try {
          disposeInstance(previous)
        } finally {
          surface.instances.delete(id)
        }
      }
      try {
        instance =
          definition === undefined
            ? createMissingInstance(runtime, id, parentId)
            : createInstance(runtime, definition, parentId)
      } catch (error) {
        instance = createFaultInstance(
          runtime,
          definition || unknownDefinition(id, surface.catalogId),
          parentId,
          error,
        )
      }
      surface.instances.set(id, instance)
    }

    const definitionNow = surface.definitions.get(id)
    if (definitionNow && instance.childrenHost) {
      const childIds = definitionNow.children
      for (let childIndex = 0; childIndex < childIds.length; childIndex += 1) {
        visit(childIds[childIndex], id, instance.childrenHost)
      }
      for (const childId of instance.children.keys()) {
        if (!childIds.includes(childId)) {
          const child = surface.instances.get(childId)
          instance.children.delete(childId)
          if (child) {
            try {
              disposeInstance(child)
            } finally {
              surface.instances.delete(childId)
            }
          }
        }
      }
      instance.children.clear()
      for (const childId of childIds) {
        const child = surface.instances.get(childId)
        if (child) instance.children.set(childId, child)
      }
      sortChildren(instance.childrenHost, childIds)
    }

    if (instance.element.parentNode !== parentHost) {
      parentHost.append(instance.element)
    }
    return instance
  }

  visit('root', null, host)
  for (const [id, instance] of surface.instances) {
    if (!reachable.has(id)) {
      try {
        disposeInstance(instance)
      } finally {
        surface.instances.delete(id)
      }
    }
  }
}

function sortChildren(host: Element, order: readonly string[]): void {
  const children = Array.from(host.children)
  let cursor = 0
  for (const id of order) {
    const child = children.find(
      item => item.getAttribute('data-zw-genui-id') === id,
    )
    if (!child) continue
    const current = host.children[cursor]
    if (current !== child) host.insertBefore(child, current || null)
    cursor += 1
  }
}

function unknownDefinition(id: string, catalogId: string): NormalizedComponent {
  return {
    id,
    component: 'Unknown',
    catalogId,
    raw: {},
    children: [],
    unknown: true,
  }
}

function surfaceRuntime(
  surface: Surface,
  document: Document,
  options: SurfaceOptions,
): SurfaceRuntime {
  return {
    id: surface.id,
    catalogId: surface.catalogId,
    document,
    paths: surface.paths,
    getDefinition: id => surface.definitions.get(id),
    writePath: (path, value) => writeData(surface, path, value),
    dispatchAction: componentId =>
      surface.disposed
        ? fail('GENUI_SURFACE_DISPOSED', 'Surface 已释放', {
            source: 'action',
            surfaceId: surface.id,
            componentId,
          })
        : notifyAction(
            dispatchComponentAction(surface, componentId),
            options.onAction,
          ),
    report: diagnostic => {
      if (surface.disposed) return
      options.onDiagnostic(diagnostic)
    },
  }
}

function notifyAction(
  result: Result<AgentActionEnvelope>,
  onAction?: (action: AgentActionEnvelope) => void,
): Result<AgentActionEnvelope> {
  if (result.ok) onAction?.(result.value)
  return result
}

export function disposeSurface(surface: Surface): void {
  if (surface.disposed) return
  surface.disposed = true
  unmountSurface(surface)
  surface.paths.dispose()
}
