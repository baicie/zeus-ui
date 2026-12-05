import type { Diagnostic, Result } from '../types'
import { fail } from '../diagnostic'
import { isRecord } from '../json'
// @ts-expect-error Ajv standalone output has no TypeScript declaration.
import createSurface from './generated/CreateSurfaceMessage'
// @ts-expect-error Ajv standalone output has no TypeScript declaration.
import deleteSurface from './generated/DeleteSurfaceMessage'
// @ts-expect-error Ajv standalone output has no TypeScript declaration.
import updateComponents from './generated/UpdateComponentsMessage'
// @ts-expect-error Ajv standalone output has no TypeScript declaration.
import updateDataModel from './generated/UpdateDataModelMessage'

export const A2UI_SCHEMA_SNAPSHOT = '07cedd297cea06a0c0a6ce29469e222b893884c9'

export interface SchemaError {
  instancePath?: string
  keyword?: string
  message?: string
  schemaPath?: string
  params?: {
    additionalProperty?: string
    missingProperty?: string
    [key: string]: unknown
  }
}

export type SchemaValidator = ((value: unknown) => boolean) & {
  errors?: SchemaError[] | null
}

const validators: Readonly<Record<string, SchemaValidator>> = {
  createSurface: createSurface as unknown as SchemaValidator,
  deleteSurface: deleteSurface as unknown as SchemaValidator,
  updateComponents: updateComponents as unknown as SchemaValidator,
  updateDataModel: updateDataModel as unknown as SchemaValidator,
}

const KNOWN_COMPONENTS = new Set([
  'Text',
  'Row',
  'Column',
  'Card',
  'Button',
  'TextField',
  'ChoicePicker',
  'Markdown',
  'Table',
  'Metric',
  'LineChart',
  'LogViewer',
])

export function validateOfficialEnvelope(
  input: unknown,
  path: string,
): Result<true> {
  if (!isRecord(input)) {
    return fail('GENUI_ENVELOPE', '消息必须是 JSON 对象', {
      source: 'protocol',
      path,
    })
  }
  const operation = Object.keys(input).find(key => key !== 'version')
  if (!operation || !validators[operation]) {
    return fail('GENUI_OPERATION', '不支持或缺少 A2UI 操作', {
      source: 'protocol',
      path,
    })
  }
  const validate = validators[operation]
  const candidate = sanitizeUnknownComponents(input, operation)
  if (validate(candidate)) return { ok: true, value: true }
  const first = validate.errors?.[0] ?? undefined
  return fail(
    'GENUI_SCHEMA_INVALID',
    first?.message ? `A2UI Schema：${first.message}` : 'A2UI Schema 校验失败',
    location(first, path, operation),
  )
}

/**
 * Unknown component types are a supported downgrade, not a malformed
 * envelope. The official schema has no branch for them, so replace each one
 * with a minimal valid Text node at the same array index. Its index and all
 * surrounding fields stay in place, which preserves the schema error paths for
 * the components that *are* known. The local normalizer still sees the original
 * message and turns the unknown entry into a read-only placeholder.
 */
function sanitizeUnknownComponents(
  input: Record<string, unknown>,
  operation: string,
): Record<string, unknown> {
  const body = input[operation]
  if (!isRecord(body) || !Array.isArray(body.components)) return input
  let changed = false
  const components = body.components.map(component => {
    if (!isRecord(component)) return component
    const name = component.component
    if (typeof name !== 'string' || KNOWN_COMPONENTS.has(name)) return component
    const id = component.id
    if (typeof id !== 'string' || id.length === 0) return component
    changed = true
    return { id, component: 'Text', text: '' }
  })
  if (!changed) return input
  return {
    ...input,
    [operation]: {
      ...body,
      components,
    },
  }
}

function location(
  error: SchemaError | undefined,
  base: string,
  operation: string,
): Omit<Diagnostic, 'code' | 'message'> {
  const instancePath = error?.instancePath || ''
  const normalized = instancePath ? instancePath.replace(/^\//, '/') : ''
  const path =
    normalized.length > 0
      ? `${base === '/' ? '' : base}${normalized}`
      : base === '/'
        ? `/${operation}`
        : `${base}/${operation}`
  return {
    source: 'protocol',
    path,
  }
}
