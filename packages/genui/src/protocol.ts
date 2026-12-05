import type {
  CreateSurfacePayload,
  JsonObject,
  JsonValue,
  Result,
} from './types'
import { fail, succeed } from './diagnostic'
import { cloneObject, isJsonValue, isRecord, ownValue } from './json'
import { GENUI_LIMITS } from './limits'
import { validateOfficialEnvelope } from './schema/validate'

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
const encoder = new TextEncoder()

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
  const limit = checkEnvelopeLimits(input)
  if (!limit.ok) return limit
  const official = validateOfficialEnvelope(input, '/')
  if (!official.ok) return official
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

function checkEnvelopeLimits(input: unknown): Result<true> {
  if (!isRecord(input)) {
    return fail('GENUI_ENVELOPE', '消息必须是 JSON 对象', {
      source: 'protocol',
      path: '/',
    })
  }
  const json = scanJson(input, '', 0, { nodes: 0 })
  if (!json.ok) return json
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(input)
  } catch {
    return fail('GENUI_DATA_VALUE', '消息必须是 JSON 值', {
      source: 'protocol',
      path: '/',
    })
  }
  if (serialized === undefined) {
    return fail('GENUI_DATA_VALUE', '消息必须是 JSON 值', {
      source: 'protocol',
      path: '/',
    })
  }
  if (encoder.encode(serialized).byteLength > GENUI_LIMITS.maxMessageBytes) {
    return fail('GENUI_MESSAGE_LIMIT', '消息超过允许的最大字节数', {
      source: 'protocol',
      path: '/',
    })
  }
  return succeed(true)
}

function scanJson(
  value: unknown,
  path: string,
  depth: number,
  budget: { nodes: number },
): Result<true> {
  budget.nodes += 1
  if (budget.nodes > GENUI_LIMITS.maxJsonNodes) {
    return fail('GENUI_JSON_NODE_LIMIT', 'JSON 值总数超过上限', {
      source: 'protocol',
      path,
    })
  }
  if (depth > GENUI_LIMITS.maxJsonDepth) {
    return fail('GENUI_NESTING_LIMIT', 'JSON 嵌套超过上限', {
      source: 'protocol',
      path,
    })
  }
  if (typeof value === 'string') {
    if (value.length > GENUI_LIMITS.maxStringLength) {
      return fail('GENUI_STRING_LIMIT', '字符串超过上限', {
        source: 'protocol',
        path,
      })
    }
    return succeed(true)
  }
  if (Array.isArray(value)) {
    if (value.length > GENUI_LIMITS.maxArrayItems) {
      return fail('GENUI_ARRAY_LIMIT', '数组项数超过上限', {
        source: 'protocol',
        path,
      })
    }
    for (let index = 0; index < value.length; index += 1) {
      const checked = scanJson(
        value[index],
        `${path}/${index}`,
        depth + 1,
        budget,
      )
      if (!checked.ok) return checked
    }
    return succeed(true)
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (keys.length > GENUI_LIMITS.maxObjectKeys) {
      return fail('GENUI_OBJECT_LIMIT', '对象字段数超过上限', {
        source: 'protocol',
        path,
      })
    }
    for (const key of keys) {
      const checked = scanJson(value[key], `${path}/${key}`, depth + 1, budget)
      if (!checked.ok) return checked
    }
  }
  return succeed(true)
}
