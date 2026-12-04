import type {
  CreateSurfacePayload,
  JsonObject,
  JsonValue,
  Result,
} from './types'
import { fail, succeed } from './diagnostic'
import { cloneObject, isJsonValue, isRecord, ownValue } from './json'

export interface CreateSurfaceCommand {
  kind: 'createSurface'
  payload: CreateSurfacePayload
}

export interface UpdateComponentsCommand {
  kind: 'updateComponents'
  surfaceId: string
  components: readonly unknown[]
}

export interface UpdateDataModelCommand {
  kind: 'updateDataModel'
  surfaceId: string
  path?: string
  value: JsonValue
}

export interface DeleteSurfaceCommand {
  kind: 'deleteSurface'
  surfaceId: string
}

export type InboundCommand =
  | CreateSurfaceCommand
  | UpdateComponentsCommand
  | UpdateDataModelCommand
  | DeleteSurfaceCommand

const operations = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
] as const

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function parseCreateSurface(
  value: unknown,
  path = '/createSurface',
): Result<CreateSurfacePayload> {
  if (!isRecord(value)) {
    return fail('GENUI_CREATE_SURFACE', 'createSurface 必须是对象', {
      source: 'protocol',
      path,
    })
  }
  const surfaceId = value.surfaceId
  if (!nonEmptyString(surfaceId)) {
    return fail('GENUI_SURFACE_ID', 'surfaceId 必须是非空字符串', {
      source: 'protocol',
      path: `${path}/surfaceId`,
    })
  }
  const catalogId = value.catalogId
  if (!nonEmptyString(catalogId)) {
    return fail('GENUI_CATALOG', 'catalogId 必须是非空字符串', {
      source: 'protocol',
      surfaceId,
      path: `${path}/catalogId`,
    })
  }
  let components: readonly unknown[] | undefined
  if (value.components !== undefined) {
    if (!Array.isArray(value.components)) {
      return fail('GENUI_COMPONENTS', 'components 必须是数组', {
        source: 'protocol',
        surfaceId,
        path: `${path}/components`,
      })
    }
    components = value.components
  }
  let dataModel: JsonObject | undefined
  if (value.dataModel !== undefined) {
    if (!isRecord(value.dataModel) || !isJsonValue(value.dataModel)) {
      return fail('GENUI_DATA_MODEL', 'dataModel 必须是 JSON 对象', {
        source: 'protocol',
        surfaceId,
        path: `${path}/dataModel`,
      })
    }
    dataModel = cloneObject(value.dataModel as JsonObject)
  }
  return succeed({ surfaceId, catalogId, components, dataModel })
}

export function parseEnvelope(input: unknown): Result<InboundCommand> {
  if (!isRecord(input)) {
    return fail('GENUI_ENVELOPE', '消息必须是 JSON 对象', {
      source: 'protocol',
      path: '/',
    })
  }
  if (input.version !== '1.0') {
    return fail('GENUI_VERSION', '仅支持 A2UI version 1.0', {
      source: 'protocol',
      path: '/version',
    })
  }
  const keys: string[] = []
  for (const key of Object.keys(input)) {
    if (key !== 'version') keys.push(key)
  }
  if (keys.length !== 1 || !operations.includes(keys[0] as never)) {
    return fail('GENUI_OPERATION', '每条消息必须且只能包含一个支持的操作', {
      source: 'protocol',
      path: '/',
    })
  }
  const kind = keys[0]
  const operation = ownValue(input, kind)
  if (!isRecord(operation)) {
    return fail('GENUI_OPERATION_SHAPE', `${kind} 必须是对象`, {
      source: 'protocol',
      path: `/${kind}`,
    })
  }

  if (kind === 'createSurface') {
    const payload = parseCreateSurface(operation, '/createSurface')
    if (!payload.ok) return payload
    return succeed({ kind: 'createSurface', payload: payload.value })
  }

  const surfaceId = operation.surfaceId
  if (!nonEmptyString(surfaceId)) {
    return fail('GENUI_SURFACE_ID', 'surfaceId 必须是非空字符串', {
      source: 'protocol',
      path: `/${kind}/surfaceId`,
    })
  }

  if (kind === 'updateComponents') {
    if (!Array.isArray(operation.components)) {
      return fail('GENUI_COMPONENTS', 'components 必须是数组', {
        source: 'protocol',
        surfaceId,
        path: '/updateComponents/components',
      })
    }
    return succeed({
      kind: 'updateComponents',
      surfaceId,
      components: operation.components,
    })
  }

  if (kind === 'updateDataModel') {
    if (operation.path !== undefined && typeof operation.path !== 'string') {
      return fail('GENUI_PATH_INVALID', 'path 必须是字符串', {
        source: 'protocol',
        surfaceId,
        path: '/updateDataModel/path',
      })
    }
    if (!isJsonValue(operation.value)) {
      return fail('GENUI_DATA_VALUE', 'value 必须是 JSON 值', {
        source: 'protocol',
        surfaceId,
        path: '/updateDataModel/value',
      })
    }
    return succeed({
      kind: 'updateDataModel',
      surfaceId,
      path: operation.path,
      value: operation.value,
    })
  }

  return succeed({ kind: 'deleteSurface', surfaceId })
}
