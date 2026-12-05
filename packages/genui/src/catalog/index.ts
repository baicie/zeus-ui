import type { JsonObject, JsonValue, Result } from '../types'
import { fail, succeed } from '../diagnostic'
import { cloneJson, hasOwn, isJsonValue, isRecord } from '../json'
import { GENUI_LIMITS } from '../limits'
import { tokens } from '../pointer'

export const BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
export const ZEUS_CATALOG_ID =
  'https://github.com/baicie/zeus-ui/catalogs/genui/v1'

const BASIC_COMPONENTS: Readonly<Record<string, true>> = {
  Button: true,
  Card: true,
  ChoicePicker: true,
  Column: true,
  Row: true,
  Text: true,
  TextField: true,
}

const ZEUS_COMPONENTS: Readonly<Record<string, true>> = {
  LineChart: true,
  LogViewer: true,
  Markdown: true,
  Metric: true,
  Table: true,
}

export interface NormalizedComponent {
  readonly id: string
  readonly component: string
  readonly catalogId: string
  readonly raw: JsonObject
  readonly children: readonly string[]
  readonly unknown: boolean
}

const componentFields: Readonly<Record<string, readonly string[]>> = {
  Button: ['action', 'child', 'variant'],
  Card: ['child'],
  ChoicePicker: ['label', 'options', 'value', 'variant'],
  Column: ['align', 'children', 'justify'],
  LineChart: ['label', 'points'],
  LogViewer: ['entries'],
  Markdown: ['text'],
  Metric: ['label', 'unit', 'value'],
  Row: ['align', 'children', 'justify'],
  Table: ['columns', 'rows'],
  Text: ['text', 'variant'],
  TextField: ['label', 'placeholder', 'value', 'variant'],
}

const commonFields: Readonly<Record<string, true>> = {
  '@accessibility': true,
  '@catalogId': true,
  component: true,
  id: true,
}

const rowJustify: Readonly<Record<string, boolean>> = {
  center: true,
  end: true,
  spaceAround: true,
  spaceBetween: true,
  spaceEvenly: true,
  start: true,
  stretch: true,
}

const rowAlign: Readonly<Record<string, boolean>> = {
  center: true,
  end: true,
  start: true,
  stretch: true,
}

function textValue(value: unknown, path: string): Result<true> {
  if (typeof value === 'string') return succeed(true)
  return binding(value, path)
}

function binding(value: unknown, path: string): Result<true> {
  if (!isRecord(value)) {
    return fail(
      'GENUI_BINDING_SHAPE',
      '必须是字符串或 {"@path": "/绝对路径"}',
      {
        source: 'protocol',
        path,
      },
    )
  }
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== '@path') {
    return fail('GENUI_BINDING_SHAPE', '绑定必须是唯一键 @path', {
      source: 'protocol',
      path,
    })
  }
  const target = value['@path']
  if (typeof target !== 'string' || target.charAt(0) !== '/') {
    return fail('GENUI_POINTER_ABSOLUTE', '绑定必须是绝对 JSON Pointer', {
      source: 'protocol',
      path: `${path}/@path`,
    })
  }
  try {
    tokens(target)
  } catch (error) {
    return fail('GENUI_PATH_INVALID', String(error), {
      source: 'protocol',
      path: `${path}/@path`,
    })
  }
  return succeed(true)
}

function stringOrBinding(value: unknown, path: string): Result<true> {
  return textValue(value, path)
}

function optionalString(value: unknown, path: string): Result<true> {
  if (value === undefined || typeof value === 'string') return succeed(true)
  return fail('GENUI_FIELD_TYPE', '必须是字符串', {
    source: 'protocol',
    path,
  })
}

function enumValue(
  value: unknown,
  allowed: Readonly<Record<string, boolean>>,
  path: string,
): Result<true> {
  if (typeof value === 'string' && allowed[value]) return succeed(true)
  return fail('GENUI_ENUM', '字段值不在支持的枚举中', {
    source: 'protocol',
    path,
  })
}

function accessibility(value: unknown, path: string): Result<true> {
  if (value === undefined) return succeed(true)
  if (!isRecord(value)) {
    return fail('GENUI_ACCESSIBILITY', '@accessibility 必须是对象', {
      source: 'protocol',
      path,
    })
  }
  for (const key of Object.keys(value)) {
    if (key !== 'label') {
      return fail('GENUI_FIELD_UNSUPPORTED', `不支持的辅助字段：${key}`, {
        source: 'protocol',
        path: `${path}/${key}`,
      })
    }
  }
  if (value.label !== undefined) {
    const checked = stringOrBinding(value.label, `${path}/label`)
    if (!checked.ok) return checked
  }
  return succeed(true)
}

function contextValue(value: unknown, path: string): Result<true> {
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === '@path') {
      return binding(value, path)
    }
    for (const key of keys) {
      const item = contextValue(value[key], `${path}/${key}`)
      if (!item.ok) return item
    }
    return succeed(true)
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item = contextValue(value[index], `${path}/${index}`)
      if (!item.ok) return item
    }
    return succeed(true)
  }
  if (isJsonValue(value)) return succeed(true)
  return fail('GENUI_ACTION_CONTEXT', '动作上下文必须是 JSON 值', {
    source: 'protocol',
    path,
  })
}

function validateAction(value: unknown, path: string): Result<true> {
  if (!isRecord(value)) {
    return fail('GENUI_ACTION_SHAPE', 'action 必须是对象', {
      source: 'protocol',
      path,
    })
  }
  const actionKeys = Object.keys(value)
  if (actionKeys.length !== 1 || actionKeys[0] !== 'event') {
    return fail('GENUI_ACTION_UNSUPPORTED', '首版仅支持 action.event', {
      source: 'protocol',
      path,
    })
  }
  const event = value.event
  if (!isRecord(event)) {
    return fail('GENUI_ACTION_SHAPE', 'action.event 必须是对象', {
      source: 'protocol',
      path: `${path}/event`,
    })
  }
  for (const key of Object.keys(event)) {
    if (key !== 'name' && key !== 'context') {
      return fail('GENUI_ACTION_UNSUPPORTED', `不支持的 action 字段：${key}`, {
        source: 'protocol',
        path: `${path}/event/${key}`,
      })
    }
  }
  if (typeof event.name !== 'string' || event.name.length === 0) {
    return fail('GENUI_ACTION_NAME', 'action.event.name 必须是非空字符串', {
      source: 'protocol',
      path: `${path}/event/name`,
    })
  }
  if (event.context !== undefined) {
    const checked = contextValue(event.context, `${path}/event/context`)
    if (!checked.ok) return checked
  }
  return succeed(true)
}

function validateOptions(value: unknown, path: string): Result<true> {
  if (!Array.isArray(value)) {
    return fail('GENUI_OPTIONS', 'options 必须是数组', {
      source: 'protocol',
      path,
    })
  }
  if (value.length > GENUI_LIMITS.maxOptions) {
    return fail('GENUI_OPTIONS_LIMIT', 'options 数量超过上限', {
      source: 'protocol',
      path,
    })
  }
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const option = value[index]
    const itemPath = `${path}/${index}`
    if (!isRecord(option)) {
      return fail('GENUI_OPTIONS', 'option 必须是对象', {
        source: 'protocol',
        path: itemPath,
      })
    }
    for (const key of Object.keys(option)) {
      if (key !== 'label' && key !== 'value') {
        return fail('GENUI_OPTIONS', `不支持的 option 字段：${key}`, {
          source: 'protocol',
          path: `${itemPath}/${key}`,
        })
      }
    }
    const label = stringOrBinding(option.label, `${itemPath}/label`)
    if (!label.ok) return label
    if (typeof option.value !== 'string') {
      return fail('GENUI_OPTIONS', 'option.value 必须是字符串', {
        source: 'protocol',
        path: `${itemPath}/value`,
      })
    }
    if (seen.has(option.value)) {
      return fail('GENUI_OPTIONS', 'option.value 必须唯一', {
        source: 'protocol',
        path: `${itemPath}/value`,
      })
    }
    seen.add(option.value)
  }
  return succeed(true)
}

function validateKnown(
  component: string,
  fields: Record<string, unknown>,
  basePath: string,
): Result<true> {
  const allowed = componentFields[component]
  for (const key of Object.keys(fields)) {
    if (commonFields[key]) continue
    if (!allowed || !allowed.includes(key)) {
      return fail('GENUI_FIELD_UNSUPPORTED', `不支持的字段：${key}`, {
        source: 'protocol',
        path: `${basePath}/${key}`,
      })
    }
  }

  const accessibilityResult = accessibility(
    fields['@accessibility'],
    `${basePath}/@accessibility`,
  )
  if (!accessibilityResult.ok) return accessibilityResult

  if (component === 'Text') {
    if (fields.text === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'Text.text 必填', {
        source: 'protocol',
        path: `${basePath}/text`,
      })
    }
    const text = stringOrBinding(fields.text, `${basePath}/text`)
    if (!text.ok) return text
    if (fields.variant !== undefined) {
      const variant = enumValue(
        fields.variant,
        { body: true, caption: true },
        `${basePath}/variant`,
      )
      if (!variant.ok) return variant
    }
  }
  if (component === 'Row' || component === 'Column') {
    if (!Array.isArray(fields.children)) {
      return fail('GENUI_CHILDREN', 'children 必须是字符串数组', {
        source: 'protocol',
        path: `${basePath}/children`,
      })
    }
    if (fields.justify !== undefined) {
      const checked = enumValue(
        fields.justify,
        rowJustify,
        `${basePath}/justify`,
      )
      if (!checked.ok) return checked
    }
    if (fields.align !== undefined) {
      const checked = enumValue(fields.align, rowAlign, `${basePath}/align`)
      if (!checked.ok) return checked
    }
  }
  if (component === 'Card') {
    if (typeof fields.child !== 'string') {
      return fail('GENUI_CHILD', 'Card.child 必须是组件 ID', {
        source: 'protocol',
        path: `${basePath}/child`,
      })
    }
  }
  if (component === 'Button') {
    if (typeof fields.child !== 'string') {
      return fail('GENUI_CHILD', 'Button.child 必须是组件 ID', {
        source: 'protocol',
        path: `${basePath}/child`,
      })
    }
    const action = validateAction(fields.action, `${basePath}/action`)
    if (!action.ok) return action
    if (fields.variant !== undefined) {
      const variant = enumValue(
        fields.variant,
        { borderless: true, default: true, primary: true },
        `${basePath}/variant`,
      )
      if (!variant.ok) return variant
    }
  }
  if (component === 'TextField') {
    if (fields.label === undefined || fields.value === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'TextField.label/value 必填', {
        source: 'protocol',
        path: basePath,
      })
    }
    const label = stringOrBinding(fields.label, `${basePath}/label`)
    if (!label.ok) return label
    const value = stringOrBinding(fields.value, `${basePath}/value`)
    if (!value.ok) return value
    const placeholder = optionalString(
      fields.placeholder,
      `${basePath}/placeholder`,
    )
    if (!placeholder.ok) return placeholder
    if (fields.variant !== undefined && fields.variant !== 'shortText') {
      return fail('GENUI_FIELD_UNSUPPORTED', 'TextField 首版仅支持 shortText', {
        source: 'protocol',
        path: `${basePath}/variant`,
      })
    }
  }
  if (component === 'ChoicePicker') {
    const options = validateOptions(fields.options, `${basePath}/options`)
    if (!options.ok) return options
    if (fields.value === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'ChoicePicker.value 必填', {
        source: 'protocol',
        path: `${basePath}/value`,
      })
    }
    if (Array.isArray(fields.value)) {
      for (let index = 0; index < fields.value.length; index += 1) {
        if (typeof fields.value[index] !== 'string') {
          return fail(
            'GENUI_FIELD_TYPE',
            'ChoicePicker.value 必须是字符串数组',
            {
              source: 'protocol',
              path: `${basePath}/value/${index}`,
            },
          )
        }
      }
    } else {
      const checked = binding(fields.value, `${basePath}/value`)
      if (!checked.ok) return checked
    }
    if (fields.label !== undefined) {
      const label = stringOrBinding(fields.label, `${basePath}/label`)
      if (!label.ok) return label
    }
    if (
      fields.variant !== undefined &&
      fields.variant !== 'mutuallyExclusive'
    ) {
      return fail(
        'GENUI_FIELD_UNSUPPORTED',
        'ChoicePicker 首版仅支持 mutuallyExclusive',
        { source: 'protocol', path: `${basePath}/variant` },
      )
    }
  }
  if (component === 'Metric') {
    if (fields.label === undefined || fields.value === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'Metric.label/value 必填', {
        source: 'protocol',
        path: basePath,
      })
    }
    const label = stringOrBinding(fields.label, `${basePath}/label`)
    if (!label.ok) return label
    if (typeof fields.value !== 'number' && fields.value !== null) {
      const value = binding(fields.value, `${basePath}/value`)
      if (!value.ok) return value
    } else if (
      typeof fields.value === 'number' &&
      !Number.isFinite(fields.value)
    ) {
      return fail('GENUI_FIELD_TYPE', 'Metric.value 必须是有限数字', {
        source: 'protocol',
        path: `${basePath}/value`,
      })
    }
    if (fields.unit !== undefined) {
      const unit = stringOrBinding(fields.unit, `${basePath}/unit`)
      if (!unit.ok) return unit
    }
  }
  if (component === 'Markdown') {
    if (fields.text === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'Markdown.text 必填', {
        source: 'protocol',
        path: `${basePath}/text`,
      })
    }
    const text = stringOrBinding(fields.text, `${basePath}/text`)
    if (!text.ok) return text
  }
  if (component === 'Table') {
    if (!Array.isArray(fields.columns) || fields.columns.length === 0) {
      return fail('GENUI_COLUMNS', 'columns 必须是非空数组', {
        source: 'protocol',
        path: `${basePath}/columns`,
      })
    }
    const seen = new Set<string>()
    for (let index = 0; index < fields.columns.length; index += 1) {
      const column = fields.columns[index]
      if (!isRecord(column)) {
        return fail('GENUI_COLUMNS', 'column 必须是对象', {
          source: 'protocol',
          path: `${basePath}/columns/${index}`,
        })
      }
      for (const key of Object.keys(column)) {
        if (key !== 'field' && key !== 'header') {
          return fail('GENUI_COLUMNS', `不支持的 column 字段：${key}`, {
            source: 'protocol',
            path: `${basePath}/columns/${index}/${key}`,
          })
        }
      }
      if (
        typeof column.field !== 'string' ||
        column.field.length === 0 ||
        typeof column.header !== 'string' ||
        column.header.length === 0
      ) {
        return fail('GENUI_COLUMNS', 'column.field/header 必须非空', {
          source: 'protocol',
          path: `${basePath}/columns/${index}`,
        })
      }
      if (seen.has(column.field)) {
        return fail('GENUI_COLUMNS', 'column.field 必须唯一', {
          source: 'protocol',
          path: `${basePath}/columns/${index}/field`,
        })
      }
      seen.add(column.field)
    }
    if ((fields.columns as unknown[]).length > GENUI_LIMITS.maxTableColumns) {
      return fail('GENUI_TABLE_COLUMN_LIMIT', 'columns 超过上限', {
        source: 'protocol',
        path: `${basePath}/columns`,
      })
    }
    const rows = binding(fields.rows, `${basePath}/rows`)
    if (!rows.ok) return rows
  }
  if (component === 'LineChart') {
    if (fields.label === undefined) {
      return fail('GENUI_FIELD_REQUIRED', 'LineChart.label 必填', {
        source: 'protocol',
        path: `${basePath}/label`,
      })
    }
    const label = stringOrBinding(fields.label, `${basePath}/label`)
    if (!label.ok) return label
    const points = binding(fields.points, `${basePath}/points`)
    if (!points.ok) return points
  }
  if (component === 'LogViewer') {
    const entries = binding(fields.entries, `${basePath}/entries`)
    if (!entries.ok) return entries
  }
  return succeed(true)
}

export function normalizeComponent(
  input: unknown,
  surfaceCatalogId: string,
  basePath: string,
): Result<NormalizedComponent> {
  if (!isRecord(input)) {
    return fail('GENUI_COMPONENT_SHAPE', 'component 必须是对象', {
      source: 'protocol',
      path: basePath,
    })
  }
  const id = input.id
  if (typeof id !== 'string' || id.length === 0) {
    return fail('GENUI_COMPONENT_ID', 'component.id 必须是非空字符串', {
      source: 'protocol',
      path: `${basePath}/id`,
    })
  }
  const component = input.component
  if (typeof component !== 'string' || component.length === 0) {
    return fail(
      'GENUI_COMPONENT_NAME',
      'component.component 必须是非空字符串',
      {
        source: 'protocol',
        componentId: id,
        path: `${basePath}/component`,
      },
    )
  }
  let catalogId = surfaceCatalogId
  if (input['@catalogId'] !== undefined) {
    if (typeof input['@catalogId'] !== 'string') {
      return fail('GENUI_CATALOG', '@catalogId 必须是字符串', {
        source: 'protocol',
        componentId: id,
        path: `${basePath}/@catalogId`,
      })
    }
    catalogId = input['@catalogId']
  }
  if (catalogId !== BASIC_CATALOG_ID && catalogId !== ZEUS_CATALOG_ID) {
    return fail('GENUI_CATALOG_UNKNOWN', `未知 catalogId：${catalogId}`, {
      source: 'protocol',
      componentId: id,
      path: `${basePath}/@catalogId`,
    })
  }

  if (!isJsonValue(input)) {
    return fail('GENUI_COMPONENT_JSON', '组件定义必须是 JSON 值', {
      source: 'protocol',
      componentId: id,
      path: basePath,
    })
  }
  const raw = cloneJson(input) as JsonObject
  const known =
    (catalogId === BASIC_CATALOG_ID && BASIC_COMPONENTS[component] === true) ||
    (catalogId === ZEUS_CATALOG_ID && ZEUS_COMPONENTS[component] === true)
  const children: string[] = []

  if (known) {
    const checked = validateKnown(component, input, basePath)
    if (!checked.ok) {
      return fail(
        checked.error.code,
        checked.error.message,
        Object.assign({}, checked.error, { componentId: id }),
      )
    }
    if (component === 'Row' || component === 'Column') {
      const list = input.children as unknown[]
      if (list.length > GENUI_LIMITS.maxChildren) {
        return fail('GENUI_CHILDREN_LIMIT', 'children 数量超过上限', {
          source: 'protocol',
          componentId: id,
          path: `${basePath}/children`,
        })
      }
      const seen = new Set<string>()
      for (let index = 0; index < list.length; index += 1) {
        const child = list[index]
        if (typeof child !== 'string' || child.length === 0) {
          return fail('GENUI_CHILDREN', 'children 必须是非空组件 ID', {
            source: 'protocol',
            componentId: id,
            path: `${basePath}/children/${index}`,
          })
        }
        if (seen.has(child)) {
          return fail('GENUI_DUPLICATE_CHILD', '同一父节点不能重复引用 child', {
            source: 'protocol',
            componentId: id,
            path: `${basePath}/children/${index}`,
          })
        }
        seen.add(child)
        children.push(child)
      }
    } else if (component === 'Card' || component === 'Button') {
      children.push(input.child as string)
    }
  }
  // Unknown components stay read-only placeholders. Envelope, ID, catalog and
  // JSON shape were checked above; business fields are not interpreted until a
  // trusted local factory exists for this (catalog, component) pair.

  return succeed({
    id,
    component,
    catalogId,
    raw,
    children,
    unknown: !known,
  })
}

export function sameComponent(
  a: NormalizedComponent,
  b: NormalizedComponent,
): boolean {
  if (
    a.id !== b.id ||
    a.component !== b.component ||
    a.catalogId !== b.catalogId ||
    a.unknown !== b.unknown
  ) {
    return false
  }
  return jsonObjectSame(a.raw, b.raw)
}

function jsonObjectSame(a: JsonObject, b: JsonObject): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!hasOwn(b, key)) return false
    if (!jsonValueSame(a[key], b[key])) return false
  }
  return true
}

function jsonValueSame(a: JsonValue, b: JsonValue): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!jsonValueSame(a[index], b[index])) return false
    }
    return true
  }
  if (isRecord(a) && isRecord(b)) {
    return jsonObjectSame(a as JsonObject, b as JsonObject)
  }
  return false
}

export interface GraphStage {
  definitions: ReadonlyMap<string, NormalizedComponent>
  changed: ReadonlySet<string>
}

export type GraphResult =
  | { ok: true; value: GraphStage }
  | {
      ok: false
      error: {
        code: string
        message: string
        id?: string
        related?: string
        path?: string
      }
    }

export function stageComponents(
  current: ReadonlyMap<string, NormalizedComponent>,
  incoming: readonly NormalizedComponent[],
): GraphResult {
  const seen = new Set<string>()
  const changed = new Set<string>()
  const next = new Map(current)
  for (let index = 0; index < incoming.length; index += 1) {
    const node = incoming[index]
    if (seen.has(node.id)) {
      return {
        ok: false,
        error: {
          code: 'GENUI_DUPLICATE_ID',
          message: `同一消息重复定义 ${node.id}`,
          id: node.id,
          path: `/components/${index}/id`,
        },
      }
    }
    seen.add(node.id)
    const previous = current.get(node.id)
    if (previous && previous.unknown === false && node.unknown === true) {
      return {
        ok: false,
        error: {
          code: 'GENUI_UNKNOWN_REPLACEMENT',
          message: '不能用未知组件替换已有有效组件',
          id: node.id,
          path: `/components/${index}`,
        },
      }
    }
    if (previous && sameComponent(previous, node)) continue
    next.set(node.id, node)
    changed.add(node.id)
  }
  if (changed.size === 0) {
    return { ok: true, value: { definitions: current, changed } }
  }

  function hadEdge(parent: string, child: string): boolean {
    const old = current.get(parent)
    return old !== undefined && old.children.includes(child)
  }

  const parentOf = new Map<string, string>()
  for (const node of next.values()) {
    for (const child of node.children) {
      if (child === 'root') {
        return {
          ok: false,
          error: {
            code: 'GENUI_ROOT_AS_CHILD',
            message: 'root 不能作为 child',
            id: node.id,
            related: child,
            path: `/components/${componentsIndex(incoming, node.id)}/children`,
          },
        }
      }
      const parent = parentOf.get(child)
      if (parent !== undefined) {
        const reason =
          parent === node.id ? 'GENUI_DUPLICATE_CHILD' : 'GENUI_TWO_PARENTS'
        const id =
          reason === 'GENUI_TWO_PARENTS' && hadEdge(node.id, child)
            ? parent
            : node.id
        return {
          ok: false,
          error: {
            code: reason,
            message:
              reason === 'GENUI_TWO_PARENTS'
                ? `${child} 同时属于 ${parent} 和 ${node.id}`
                : `${node.id} 重复引用 ${child}`,
            id,
            related: child,
            path: `/components/${componentsIndex(incoming, node.id)}/children`,
          },
        }
      }
      parentOf.set(child, node.id)
    }
  }

  const checked = new Set<string>()
  for (const start of next.keys()) {
    if (checked.has(start)) continue
    const path = new Set<string>()
    let cursor: string | undefined = start
    while (cursor !== undefined && !checked.has(cursor)) {
      if (path.has(cursor)) {
        let child = cursor
        let parent = parentOf.get(child)
        while (parent !== undefined && hadEdge(parent, child)) {
          child = parent
          parent = parentOf.get(child)
        }
        return {
          ok: false,
          error: {
            code: 'GENUI_CYCLE',
            message: '组件图包含环',
            id: parent || cursor,
            related: child,
            path: `/components/${componentsIndex(incoming, parent || cursor)}`,
          },
        }
      }
      path.add(cursor)
      cursor = parentOf.get(cursor)
    }
    for (const id of path) checked.add(id)
  }

  return { ok: true, value: { definitions: next, changed } }
}

function componentsIndex(
  incoming: readonly NormalizedComponent[],
  id: string,
): number {
  for (let index = 0; index < incoming.length; index += 1) {
    if (incoming[index].id === id) return index
  }
  return 0
}

export function normalizeComponentList(
  input: unknown,
  surfaceCatalogId: string,
  basePath: string,
): Result<NormalizedComponent[]> {
  if (!Array.isArray(input)) {
    return fail('GENUI_COMPONENTS', 'components 必须是数组', {
      source: 'protocol',
      path: basePath,
    })
  }
  if (input.length > GENUI_LIMITS.maxComponents) {
    return fail('GENUI_COMPONENT_LIMIT', '组件数量超过上限', {
      source: 'protocol',
      path: basePath,
    })
  }
  const result: NormalizedComponent[] = []
  for (let index = 0; index < input.length; index += 1) {
    const normalized = normalizeComponent(
      input[index],
      surfaceCatalogId,
      `${basePath}/${index}`,
    )
    if (!normalized.ok) return normalized
    result.push(normalized.value)
  }
  return succeed(result)
}

export function componentGraphDepth(
  definitions: ReadonlyMap<string, NormalizedComponent>,
  maxDepth = GENUI_LIMITS.maxGraphDepth,
): number {
  // The graph has already passed the cycle check, so one traversal per root
  // is enough; the graph may contain several disconnected subtrees.
  const depths = new Map<string, number>()
  let max = 0
  for (const start of definitions.keys()) {
    if (depths.has(start)) continue
    const stack: Array<{ id: string; next: number }> = [{ id: start, next: 0 }]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const node = definitions.get(top.id)
      if (!node || top.next >= node.children.length) {
        let depth = 1
        if (node) {
          for (const child of node.children) {
            depth = Math.max(depth, (depths.get(child) || 0) + 1)
          }
        }
        depths.set(top.id, depth)
        max = Math.max(max, depth)
        if (max > maxDepth) return max
        stack.pop()
        continue
      }
      const child = node.children[top.next]
      top.next += 1
      if (!depths.has(child)) stack.push({ id: child, next: 0 })
    }
  }
  return max
}
