import type { ButtonElement } from '@zeus-web/button'
import type { CardElement } from '@zeus-web/card'
import type { DataGridElement } from '@zeus-web/data-grid'
import type { InputElement } from '@zeus-web/input'
import type { SelectElement } from '@zeus-web/select'
import type { Stop } from './bindings'
import type { NormalizedComponent } from './catalog'
import type { SurfaceRuntime } from './runtime'
import type { JsonValue } from './types'

import { BASIC_CATALOG_ID, ZEUS_CATALOG_ID } from './catalog'
import { labelOf } from './catalog/label'
import { mountLineChart } from './catalog/line-chart'
import { mountLogViewer } from './catalog/log-viewer'
import { paintMarkdown } from './catalog/zeus-markdown'
import { isRecord } from './json'
import { GENUI_LIMITS } from './limits'

interface DataGridColumn {
  id: string
  field?: string
  header?: string
}

interface InputValueChange {
  value: string
  nativeEvent: Event
}

interface SelectValueChange {
  value: string
  values: unknown[]
}

export interface ComponentInstance {
  readonly id: string
  parentId: string | null
  definition: NormalizedComponent | null
  element: Element
  childrenHost: Element | null
  children: Map<string, ComponentInstance>
  stops: Stop[]
  interactive: boolean
  disposed: boolean
  kind: string
  update: (definition: NormalizedComponent) => void
}

let fieldId = 0

function isBinding(
  value: JsonValue | undefined,
): value is Readonly<{ '@path': string }> {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  return (
    keys.length === 1 &&
    keys[0] === '@path' &&
    typeof (value as Record<string, unknown>)['@path'] === 'string'
  )
}

function bindingPointer(value: JsonValue | undefined): string | undefined {
  return isBinding(value) ? value['@path'] : undefined
}

function textOf(value: JsonValue | undefined): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return ''
}

function watchBinding(
  runtime: SurfaceRuntime,
  value: JsonValue | undefined,
  paint: (value: JsonValue | undefined) => void,
): Stop {
  if (isBinding(value)) return runtime.paths.watch(value['@path'], paint)
  paint(value)
  return () => {}
}

function reportOnce(
  runtime: SurfaceRuntime,
  instance: ComponentInstance,
  code: string,
  message: string,
  path?: string,
): void {
  const marker = instance as ComponentInstance & {
    diagnosticKey?: string
  }
  const key = `${code}:${path || ''}:${message}`
  if (marker.diagnosticKey === key) return
  marker.diagnosticKey = key
  runtime.report({
    code,
    message,
    surfaceId: runtime.id,
    componentId: instance.id,
    path,
    source: 'render',
  })
}

function createBase(
  definition: NormalizedComponent,
  parentId: string | null,
  kind: string,
  element: Element,
  childrenHost: Element | null,
): ComponentInstance {
  element.setAttribute('data-zw-genui', kind)
  element.setAttribute('data-zw-genui-id', definition.id)
  let applyUpdate: (definition: NormalizedComponent) => void = () => {}
  const instance: ComponentInstance = {
    id: definition.id,
    parentId,
    definition,
    element,
    childrenHost,
    children: new Map(),
    stops: [],
    interactive: false,
    disposed: false,
    kind,
    get update() {
      return applyUpdate
    },
    set update(next: (definition: NormalizedComponent) => void) {
      /*
       * Every component replaces its own `update` during construction. Wrapping
       * the assignment once means a reference kept past `disposeInstance` (an
       * in-flight framework callback, for example) cannot re-bind signals or
       * repaint a detached element after the owner has released it.
       */
      applyUpdate = definition => {
        if (instance.disposed) return
        next(definition)
      }
    },
  }
  return instance
}

function createPlaceholder(
  runtime: SurfaceRuntime,
  id: string,
  parentId: string | null,
  kind: 'missing' | 'fault',
  message: string,
): ComponentInstance {
  const element = runtime.document.createElement(
    kind === 'fault' ? 'div' : 'span',
  )
  element.setAttribute('role', kind === 'fault' ? 'alert' : 'note')
  element.setAttribute('data-zw-genui', kind)
  element.setAttribute('data-zw-genui-id', id)
  element.textContent = message
  if (kind === 'missing') element.hidden = true
  return {
    id,
    parentId,
    definition: null,
    element,
    childrenHost: null,
    children: new Map(),
    stops: [],
    interactive: false,
    disposed: false,
    kind,
    update: () => {},
  }
}

function createText(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('span')
  const text = runtime.document.createTextNode('')
  element.append(text)
  const instance = createBase(definition, parentId, 'text', element, null)

  const bind = (next: NormalizedComponent): void => {
    const hasBinding = isBinding(next.raw.text)
    const stop = watchBinding(runtime, next.raw.text, value => {
      if (value !== undefined && value !== null && typeof value === 'object') {
        reportOnce(
          runtime,
          instance,
          'GENUI_TEXT_TYPE',
          'Text.text 解析后必须是标量',
          hasBinding ? bindingPointer(next.raw.text) : undefined,
        )
        text.data = ''
        return
      }
      text.data = textOf(value)
    })
    instance.stops.push(stop)
  }

  const apply = (next: NormalizedComponent): void => {
    element.setAttribute('data-variant', String(next.raw.variant || 'body'))
    if (next.raw.variant === 'caption') {
      element.style.fontSize = '0.8125rem'
      element.style.color = '#57606a'
    } else {
      element.removeAttribute('style')
    }
  }

  bind(definition)
  apply(definition)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (!previous || previous.raw.text !== next.raw.text) {
      for (const stop of instance.stops.splice(0)) stop()
      bind(next)
    }
    apply(next)
  }
  return instance
}

function flexAlign(value: unknown): string {
  if (value === 'start') return 'flex-start'
  if (value === 'end') return 'flex-end'
  if (value === 'center') return 'center'
  if (value === 'stretch') return 'stretch'
  return 'stretch'
}

function flexJustify(value: unknown): string {
  if (value === 'start') return 'flex-start'
  if (value === 'end') return 'flex-end'
  if (value === 'center') return 'center'
  if (value === 'spaceBetween') return 'space-between'
  if (value === 'spaceAround') return 'space-around'
  if (value === 'spaceEvenly') return 'space-evenly'
  if (value === 'stretch') return 'stretch'
  return 'flex-start'
}

function createLayout(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
  direction: 'row' | 'column',
): ComponentInstance {
  const element = runtime.document.createElement('div')
  const instance = createBase(definition, parentId, direction, element, element)
  instance.update = next => {
    instance.definition = next
    element.style.display = 'flex'
    element.style.flexDirection = direction
    element.style.justifyContent = flexJustify(next.raw.justify)
    element.style.alignItems = flexAlign(next.raw.align)
    element.style.gap = direction === 'row' ? '12px' : '8px'
  }
  instance.update(definition)
  return instance
}

function createCard(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('zw-card') as CardElement
  const instance = createBase(definition, parentId, 'card', element, element)
  instance.update = next => {
    instance.definition = next
  }
  return instance
}

function createButton(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('zw-button') as ButtonElement
  const instance = createBase(definition, parentId, 'button', element, element)
  const press = (): void => {
    if (instance.disposed) return
    const result = runtime.dispatchAction(instance.id)
    if (!result.ok) runtime.report(result.error)
  }
  element.addEventListener('press', press)
  instance.stops.push(() => {
    element.removeEventListener('press', press)
  })
  instance.interactive = true
  instance.update = next => {
    instance.definition = next
    const variant = next.raw.variant
    ;(element as ButtonElement & { variant?: string }).variant =
      variant === 'primary'
        ? 'primary'
        : variant === 'borderless'
          ? 'ghost'
          : 'default'
  }
  instance.update(definition)
  return instance
}

function createTextField(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('div')
  element.setAttribute('data-slot', 'text-field')
  const label = runtime.document.createElement('label')
  label.setAttribute('data-zw-genui', 'field-label')
  label.style.display = 'grid'
  label.style.gap = '4px'
  const input = runtime.document.createElement('zw-input') as InputElement
  input.id = `zw-genui-field-${(fieldId += 1)}`
  label.htmlFor = input.id
  label.append(input)
  element.append(label)

  const instance = createBase(definition, parentId, 'text-field', element, null)
  let bindingGeneration = 0

  const bind = (next: NormalizedComponent): void => {
    let composing = false
    const bindGeneration = ++bindingGeneration
    const valuePointer = bindingPointer(next.raw.value)
    const labelPointer = bindingPointer(next.raw.label)
    const literalLabel =
      typeof next.raw.label === 'string' ? next.raw.label : ''

    const accept = (value: string): void => {
      if (input.value !== value) input.value = value
    }

    const write = (value: string): void => {
      if (!valuePointer) {
        accept(value)
        return
      }
      const result = runtime.writePath(valuePointer, value)
      if (!result.ok) runtime.report(result.error)
    }

    const paintLabel = (value: JsonValue | undefined): void => {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        reportOnce(
          runtime,
          instance,
          'GENUI_LABEL_TYPE',
          'TextField.label 解析后必须是字符串',
          labelPointer,
        )
        return
      }
      const resolved = labelPointer ? textOf(value) : literalLabel
      const labelText = resolved.length > 0 ? resolved : '输入'
      const text = label.firstChild
      if (text && text.nodeType === 3) {
        ;(text as Text).data = labelText
      } else {
        label.insertBefore(runtime.document.createTextNode(labelText), input)
      }
      input.ariaLabel = labelText
    }

    const paintValue = (value: JsonValue | undefined): void => {
      if (composing) return
      if (value === undefined || value === null) {
        accept('')
        return
      }
      if (typeof value !== 'string') {
        reportOnce(
          runtime,
          instance,
          'GENUI_INPUT_TYPE',
          'TextField.value 解析后必须是字符串',
          valuePointer,
        )
        return
      }
      accept(value)
    }

    const onValueChange = (event: Event): void => {
      if (instance.disposed) return
      const detail = (event as CustomEvent<InputValueChange>).detail
      if (!detail || typeof detail.value !== 'string') return
      accept(detail.value)
      const nativeEvent = detail.nativeEvent as InputEvent | undefined
      if (nativeEvent && nativeEvent.isComposing) composing = true
      if (!composing) write(detail.value)
    }

    const start = (): void => {
      composing = true
    }
    const end = (): void => {
      if (!composing) return
      composing = false
      const native = input.querySelector('input')
      const value = native ? native.value : input.value || ''
      accept(value)
      write(value)
    }

    input.addEventListener('value-change', onValueChange)
    instance.stops.push(() => {
      input.removeEventListener('value-change', onValueChange)
    })
    instance.stops.push(watchBinding(runtime, next.raw.label, paintLabel))
    instance.stops.push(watchBinding(runtime, next.raw.value, paintValue))

    if (valuePointer && runtime.paths.read(valuePointer) === undefined) {
      accept('')
    }

    const ready = (
      input as InputElement & {
        componentOnReady?: () => Promise<unknown>
      }
    ).componentOnReady
    if (typeof ready === 'function') {
      ready.call(input).then(
        () => {
          if (instance.disposed || bindingGeneration !== bindGeneration) return
          const native = input.querySelector('input')
          if (!native) return
          native.addEventListener('compositionstart', start)
          native.addEventListener('compositionend', end)
          instance.stops.push(() => {
            native.removeEventListener('compositionstart', start)
            native.removeEventListener('compositionend', end)
          })
        },
        () => {
          if (instance.disposed || bindingGeneration !== bindGeneration) return
          reportOnce(
            runtime,
            instance,
            'GENUI_INPUT_READY',
            'TextField 控件未完成初始化',
          )
        },
      )
    }
  }

  bind(definition)
  ;(input as InputElement & { placeholder?: string }).placeholder =
    typeof definition.raw.placeholder === 'string'
      ? definition.raw.placeholder
      : undefined
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (
      previous &&
      previous.raw.label === next.raw.label &&
      previous.raw.value === next.raw.value &&
      previous.raw.placeholder === next.raw.placeholder
    ) {
      return
    }
    for (const stop of instance.stops.splice(0)) stop()
    ;(input as InputElement & { placeholder?: string }).placeholder =
      typeof next.raw.placeholder === 'string'
        ? next.raw.placeholder
        : undefined
    bind(next)
  }
  return instance
}

function metricText(value: JsonValue | undefined): {
  text: string
  missing: boolean
} {
  if (value === null || value === undefined) {
    return { text: 'N/A', missing: true }
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { text: 'N/A', missing: true }
  }
  return { text: String(value), missing: false }
}

function createMetric(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('div')
  element.setAttribute('data-zw-genui', 'metric')
  element.style.display = 'flex'
  element.style.alignItems = 'baseline'
  element.style.gap = '6px'
  const label = runtime.document.createElement('span')
  label.setAttribute('data-zw-genui', 'metric-label')
  const output = runtime.document.createElement('strong')
  output.setAttribute('data-zw-genui', 'metric-value')
  output.style.fontSize = '1.5rem'
  const unit = runtime.document.createElement('span')
  unit.setAttribute('data-zw-genui', 'metric-unit')
  const unitSeparator = runtime.document.createTextNode('')
  element.append(label, output, unitSeparator, unit)

  const instance = createBase(definition, parentId, 'metric', element, null)

  const bind = (next: NormalizedComponent): void => {
    let missing = true
    let unitText = ''
    const paintUnit = (): void => {
      unit.textContent = missing ? '' : unitText
      // `%` sits against the number; every other unit is separated by a space.
      unitSeparator.data =
        missing || unitText === '' || unitText === '%' ? '' : ' '
    }
    const paint = (value: JsonValue | undefined): void => {
      const formatted = metricText(value)
      missing = formatted.missing
      output.textContent = formatted.text
      element.setAttribute('data-missing', formatted.missing ? '' : 'false')
      paintUnit()
    }

    instance.stops.push(
      watchBinding(runtime, next.raw.label, value => {
        if (
          value !== undefined &&
          value !== null &&
          typeof value !== 'string'
        ) {
          reportOnce(
            runtime,
            instance,
            'GENUI_METRIC_LABEL',
            'Metric.label 解析后必须是字符串',
          )
          return
        }
        label.textContent =
          typeof next.raw.label === 'string' ? next.raw.label : textOf(value)
      }),
    )
    instance.stops.push(
      watchBinding(runtime, next.raw.unit, value => {
        if (
          value !== undefined &&
          value !== null &&
          typeof value !== 'string'
        ) {
          reportOnce(
            runtime,
            instance,
            'GENUI_METRIC_UNIT',
            'Metric.unit 解析后必须是字符串',
          )
          return
        }
        unitText = value ?? ''
        paintUnit()
      }),
    )
    instance.stops.push(
      watchBinding(runtime, next.raw.value, value => {
        if (
          value !== null &&
          value !== undefined &&
          (typeof value !== 'number' || !Number.isFinite(value))
        ) {
          reportOnce(
            runtime,
            instance,
            'GENUI_METRIC_VALUE',
            'Metric.value 解析后必须是有限数字或 null',
            bindingPointer(next.raw.value),
          )
        }
        paint(value)
      }),
    )
  }

  bind(definition)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (
      previous &&
      previous.raw.label === next.raw.label &&
      previous.raw.value === next.raw.value &&
      previous.raw.unit === next.raw.unit
    ) {
      return
    }
    for (const stop of instance.stops.splice(0)) stop()
    bind(next)
  }
  return instance
}

function createChoicePicker(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const document = runtime.document
  const element = document.createElement('div')
  element.setAttribute('data-zw-genui', 'choice-picker')
  element.style.display = 'grid'
  element.style.gap = '4px'
  const label = document.createElement('span')
  label.setAttribute('data-zw-genui', 'field-label')
  const select = document.createElement('zw-select') as SelectElement
  select.setAttribute('data-zw-genui', 'select')
  element.append(label, select)
  const instance = createBase(
    definition,
    parentId,
    'choice-picker',
    element,
    null,
  )

  const bind = (next: NormalizedComponent): void => {
    const options = Array.isArray(next.raw.options) ? next.raw.options : []
    const signature = options
      .map(option => {
        if (!isRecord(option)) return ''
        return JSON.stringify([option.label, option.value])
      })
      .join('\u0000')
    if (select.getAttribute('data-options') !== signature) {
      select.setAttribute('data-options', signature)
      select.replaceChildren()
      for (const option of options) {
        if (!isRecord(option) || typeof option.value !== 'string') continue
        const node = document.createElement('option')
        node.value = option.value
        node.textContent = labelOf(
          runtime,
          option.label as JsonValue,
          option.value,
        )
        select.append(node)
      }
    }
    const labelPointer = bindingPointer(next.raw.label)
    const paintLabel = (value: JsonValue | undefined): void => {
      label.textContent =
        labelPointer && typeof value === 'string'
          ? value
          : labelPointer
            ? '选择项目'
            : textOf(next.raw.label) || '选择项目'
      select.ariaLabel = label.textContent
      select.setAttribute('aria-label', label.textContent)
    }
    instance.stops.push(watchBinding(runtime, next.raw.label, paintLabel))

    const valuePointer = bindingPointer(next.raw.value)
    instance.stops.push(
      watchBinding(runtime, next.raw.value, value => {
        if (value === undefined || value === null) {
          if (select.value !== '') select.value = ''
          return
        }
        if (!Array.isArray(value) || value.length > 1) {
          reportOnce(
            runtime,
            instance,
            'GENUI_SELECTION',
            'ChoicePicker.value 必须是 0 或 1 个字符串的数组',
            valuePointer,
          )
          return
        }
        const first = value[0]
        if (first !== undefined && typeof first !== 'string') {
          reportOnce(
            runtime,
            instance,
            'GENUI_SELECTION',
            'ChoicePicker.value 元素必须是字符串',
            valuePointer,
          )
          return
        }
        const nextValue = typeof first === 'string' ? first : ''
        if (select.value !== nextValue) select.value = nextValue
      }),
    )

    if (!valuePointer) return
    const onValueChange = (event: Event): void => {
      const detail = (event as CustomEvent<SelectValueChange>).detail
      const value = typeof detail?.value === 'string' ? detail.value : ''
      const result = runtime.writePath(valuePointer, value ? [value] : [])
      if (!result.ok) runtime.report(result.error)
    }
    select.addEventListener('value-change', onValueChange)
    instance.stops.push(() => {
      select.removeEventListener('value-change', onValueChange)
    })
  }

  bind(definition)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (
      previous &&
      previous.raw.options === next.raw.options &&
      previous.raw.label === next.raw.label &&
      previous.raw.value === next.raw.value
    ) {
      return
    }
    for (const stop of instance.stops.splice(0)) stop()
    bind(next)
  }
  return instance
}

function createTable(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const document = runtime.document
  const element = document.createElement('div')
  element.setAttribute('data-zw-genui', 'table')
  const grid = document.createElement('zw-data-grid') as DataGridElement
  grid.virtual = false
  grid.style.display = 'block'
  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.setAttribute('data-zw-genui', 'table-status')
  element.append(grid, status)
  const instance = createBase(definition, parentId, 'table', element, null)

  const bind = (next: NormalizedComponent): void => {
    const columns = normalizeColumns(next.raw.columns)
    if (!columns.ok) {
      reportOnce(runtime, instance, columns.code, columns.message)
      status.textContent = columns.message
      return
    }
    grid.columns = columns.value
    const rowsPointer = bindingPointer(next.raw.rows)
    if (!rowsPointer) return
    instance.stops.push(
      runtime.paths.watch(rowsPointer, value => {
        const rows = normalizeRows(value, columns.value)
        if (!rows.ok) {
          reportOnce(runtime, instance, rows.code, rows.message, rowsPointer)
          status.textContent = rows.message
          return
        }
        status.textContent = rows.value.length === 0 ? '暂无数据' : ''
        grid.rows = rows.value
      }),
    )
  }

  bind(definition)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (
      previous &&
      previous.raw.columns === next.raw.columns &&
      previous.raw.rows === next.raw.rows
    ) {
      return
    }
    for (const stop of instance.stops.splice(0)) stop()
    bind(next)
  }
  return instance
}

function normalizeColumns(value: JsonValue | undefined):
  | { ok: true; value: DataGridColumn[] }
  | {
      ok: false
      code: string
      message: string
    } {
  if (!Array.isArray(value)) {
    return { ok: false, code: 'GENUI_TABLE_COLUMNS', message: 'columns 无效' }
  }
  if (value.length > GENUI_LIMITS.maxTableColumns) {
    return {
      ok: false,
      code: 'GENUI_TABLE_COLUMN_LIMIT',
      message: `columns 超过上限 ${GENUI_LIMITS.maxTableColumns}`,
    }
  }
  const result: DataGridColumn[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const column = value[index]
    if (
      !isRecord(column) ||
      typeof column.field !== 'string' ||
      typeof column.header !== 'string'
    ) {
      return {
        ok: false,
        code: 'GENUI_TABLE_COLUMN',
        message: `columns/${index} 缺少 field/header`,
      }
    }
    if (seen.has(column.field)) {
      return {
        ok: false,
        code: 'GENUI_TABLE_COLUMN',
        message: `columns/${index}/field 重复`,
      }
    }
    seen.add(column.field)
    result.push({
      id: column.field,
      field: column.field,
      header: column.header,
    })
  }
  return { ok: true, value: result }
}

function normalizeRows(
  value: JsonValue | undefined,
  columns: readonly DataGridColumn[],
):
  | { ok: true; value: Record<string, unknown>[] }
  | {
      ok: false
      code: string
      message: string
    } {
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value)) {
    return { ok: false, code: 'GENUI_TABLE_ROWS', message: 'rows 必须是数组' }
  }
  if (value.length > GENUI_LIMITS.maxTableRows) {
    return {
      ok: false,
      code: 'GENUI_TABLE_ROW_LIMIT',
      message: `rows 超过上限 ${GENUI_LIMITS.maxTableRows}`,
    }
  }
  const seen = new Set<string>()
  const result: Record<string, unknown>[] = []
  for (let index = 0; index < value.length; index += 1) {
    const row = value[index]
    if (!isRecord(row)) {
      return {
        ok: false,
        code: 'GENUI_TABLE_ROW',
        message: `rows/${index} 必须是对象`,
      }
    }
    const id = row.id
    if (
      (typeof id !== 'string' && typeof id !== 'number') ||
      String(id).length === 0
    ) {
      return {
        ok: false,
        code: 'GENUI_TABLE_ROW_KEY',
        message: `rows/${index} 缺少有效 id`,
      }
    }
    if (seen.has(String(id))) {
      return {
        ok: false,
        code: 'GENUI_TABLE_ROW_KEY',
        message: `rows/${index} 行键重复`,
      }
    }
    seen.add(String(id))
    const display: Record<string, unknown> = { id: String(id) }
    for (const column of columns) {
      const cell = row[column.field as string]
      display[column.field as string] = cell ?? '—'
    }
    result.push(display)
  }
  return { ok: true, value: result }
}

function createMarkdown(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('div')
  const instance = createBase(definition, parentId, 'markdown', element, null)
  const bind = (next: NormalizedComponent): void => {
    instance.stops.push(
      watchBinding(runtime, next.raw.text, value => {
        if (value !== undefined && typeof value !== 'string') {
          reportOnce(
            runtime,
            instance,
            'GENUI_MARKDOWN',
            'Markdown.text 解析后必须是字符串',
            bindingPointer(next.raw.text),
          )
          return
        }
        try {
          paintMarkdown(element, typeof value === 'string' ? value : '')
        } catch (error) {
          reportOnce(
            runtime,
            instance,
            'GENUI_MARKDOWN',
            error instanceof Error ? error.message : String(error),
          )
        }
      }),
    )
  }
  bind(definition)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (previous && previous.raw.text === next.raw.text) return
    for (const stop of instance.stops.splice(0)) stop()
    bind(next)
  }
  return instance
}

function createLineChart(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('figure')
  const instance = createBase(definition, parentId, 'line-chart', element, null)
  mountLineChart(runtime, definition.raw, instance)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (
      previous &&
      previous.raw.label === next.raw.label &&
      previous.raw.points === next.raw.points
    ) {
      return
    }
    for (const stop of instance.stops.splice(0)) stop()
    element.replaceChildren()
    mountLineChart(runtime, next.raw, instance)
  }
  return instance
}

function createLogViewer(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  const element = runtime.document.createElement('div')
  const instance = createBase(definition, parentId, 'log-viewer', element, null)
  mountLogViewer(runtime, definition.raw, instance)
  instance.update = next => {
    const previous = instance.definition
    instance.definition = next
    if (previous && previous.raw.entries === next.raw.entries) return
    for (const stop of instance.stops.splice(0)) stop()
    element.replaceChildren()
    mountLogViewer(runtime, next.raw, instance)
  }
  return instance
}

export function compatibleInstance(
  instance: ComponentInstance,
  definition: NormalizedComponent,
): boolean {
  if (instance.disposed || instance.definition === null) return false
  if (instance.kind === 'missing') return false
  if (instance.kind === 'fault') {
    return (
      instance.parentId !== null &&
      definition.component !== 'Unknown' &&
      instance.element.getAttribute('role') === 'alert'
    )
  }
  return (
    instance.definition.component === definition.component &&
    instance.definition.catalogId === definition.catalogId &&
    instance.definition.unknown === definition.unknown
  )
}

export function createInstance(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
): ComponentInstance {
  if (definition.unknown) {
    const instance = createPlaceholder(
      runtime,
      definition.id,
      parentId,
      'fault',
      `未知组件：${definition.component}`,
    )
    runtime.report({
      code: 'GENUI_UNKNOWN_COMPONENT',
      message: '当前目录没有该组件的受信工厂，已显示只读占位',
      surfaceId: runtime.id,
      componentId: definition.id,
      source: 'render',
    })
    return instance
  }
  if (definition.catalogId === BASIC_CATALOG_ID) {
    if (definition.component === 'Text') {
      return createText(runtime, definition, parentId)
    }
    if (definition.component === 'Row') {
      return createLayout(runtime, definition, parentId, 'row')
    }
    if (definition.component === 'Column') {
      return createLayout(runtime, definition, parentId, 'column')
    }
    if (definition.component === 'Card') {
      return createCard(runtime, definition, parentId)
    }
    if (definition.component === 'Button') {
      return createButton(runtime, definition, parentId)
    }
    if (definition.component === 'TextField') {
      return createTextField(runtime, definition, parentId)
    }
    if (definition.component === 'ChoicePicker') {
      return createChoicePicker(runtime, definition, parentId)
    }
  }
  if (definition.catalogId === ZEUS_CATALOG_ID) {
    if (definition.component === 'Metric') {
      return createMetric(runtime, definition, parentId)
    }
    if (definition.component === 'Table') {
      return createTable(runtime, definition, parentId)
    }
    if (definition.component === 'Markdown') {
      return createMarkdown(runtime, definition, parentId)
    }
    if (definition.component === 'LineChart') {
      return createLineChart(runtime, definition, parentId)
    }
    if (definition.component === 'LogViewer') {
      return createLogViewer(runtime, definition, parentId)
    }
  }
  const instance = createPlaceholder(
    runtime,
    definition.id,
    parentId,
    'fault',
    `组件尚未支持：${definition.component}`,
  )
  runtime.report({
    code: 'GENUI_UNSUPPORTED_COMPONENT',
    message: '组件名已登记但没有可用的首版工厂',
    surfaceId: runtime.id,
    componentId: definition.id,
    source: 'render',
  })
  return instance
}

export function createMissingInstance(
  runtime: SurfaceRuntime,
  id: string,
  parentId: string | null,
): ComponentInstance {
  return createPlaceholder(runtime, id, parentId, 'missing', '')
}

export function createFaultInstance(
  runtime: SurfaceRuntime,
  definition: NormalizedComponent,
  parentId: string | null,
  error: unknown,
): ComponentInstance {
  const instance = createPlaceholder(
    runtime,
    definition.id,
    parentId,
    'fault',
    '组件加载失败',
  )
  runtime.report({
    code: 'GENUI_FACTORY_FAILED',
    message: error instanceof Error ? error.message : String(error),
    surfaceId: runtime.id,
    componentId: definition.id,
    source: 'render',
  })
  return instance
}

export function updateInstance(
  instance: ComponentInstance,
  definition: NormalizedComponent,
): void {
  if (instance.disposed) return
  instance.update(definition)
}

export function disposeInstance(instance: ComponentInstance): void {
  if (instance.disposed) return
  instance.disposed = true
  for (const child of instance.children.values()) disposeInstance(child)
  instance.children.clear()
  const errors: unknown[] = []
  for (const stop of instance.stops.splice(0)) {
    try {
      stop()
    } catch (error) {
      errors.push(error)
    }
  }
  if (instance.element.parentNode) {
    instance.element.parentNode.removeChild(instance.element)
  }
  if (errors.length > 0) throw errors[0]
}
