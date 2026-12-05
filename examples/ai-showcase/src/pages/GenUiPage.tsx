import type { JsonObject } from '@zeus-web/genui'
import { defineCustomElements as defineButtonElements } from '@zeus-web/button/wc'
import { defineCustomElements as defineCardElements } from '@zeus-web/card/wc'
import { defineCustomElements as defineDataGridElements } from '@zeus-web/data-grid/wc'
import {
  BASIC_CATALOG_ID,
  createGenUiController,
  ZEUS_CATALOG_ID,
} from '@zeus-web/genui'
import { defineGenUiElements } from '@zeus-web/genui/wc'
import { defineCustomElements as defineInputElements } from '@zeus-web/input/wc'
import { defineCustomElements as defineSelectElements } from '@zeus-web/select/wc'
import { useEffect, useRef, useState } from 'react'
import {
  CATALOG_CREATE,
  CATALOG_MESSAGES,
  FORWARD_REFERENCE,
  GENUI_CATALOG_SURFACE,
  INVALID_CYCLE,
  nextCatalogDataMessage,
  UNKNOWN_COMPONENT,
} from '../genui-demo'

const SURFACE_ID = 'resource-example'

interface ResourceMessage {
  version: '1.0'
  createSurface: {
    surfaceId: string
    catalogId: string
    components: unknown[]
    dataModel: JsonObject
  }
}

const CREATE_SURFACE: ResourceMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: SURFACE_ID,
    catalogId: BASIC_CATALOG_ID,
    components: [
      {
        id: 'root',
        component: 'Column',
        children: ['heading', 'readings', 'note', 'mirror', 'refresh'],
      },
      {
        id: 'heading',
        component: 'Text',
        variant: 'caption',
        text: '示例数据 · 服务器资源',
      },
      {
        id: 'readings',
        component: 'Row',
        children: ['memory', 'disk'],
      },
      {
        id: 'memory',
        component: 'Metric',
        '@catalogId': ZEUS_CATALOG_ID,
        label: '内存占用',
        unit: '%',
        value: { '@path': '/display/memory' },
      },
      {
        id: 'disk',
        component: 'Metric',
        '@catalogId': ZEUS_CATALOG_ID,
        label: '磁盘占用',
        unit: '%',
        value: { '@path': '/display/disk' },
      },
      {
        id: 'note',
        component: 'TextField',
        label: '本地备注',
        value: { '@path': '/form/note' },
      },
      {
        id: 'mirror',
        component: 'Text',
        text: { '@path': '/form/note' },
      },
      {
        id: 'refresh',
        component: 'Button',
        variant: 'primary',
        child: 'refresh-label',
        action: {
          event: { name: 'refresh_inspector', context: {} },
        },
      },
      {
        id: 'refresh-label',
        component: 'Text',
        text: '刷新',
      },
    ],
    dataModel: {
      display: { memory: 50, disk: 75 },
      form: { note: '' },
    },
  },
}

const NEXT_METRIC = {
  version: '1.0',
  updateDataModel: {
    surfaceId: SURFACE_ID,
    path: '/display/memory',
    value: 63,
  },
}

interface GenUiDemoWindow {
  __genuiDemo?: {
    resourceNext: () => void
    catalogNext: () => void
    apply: (message: unknown) => { ok: boolean; message?: string }
    actionCount: () => number
    catalogNode: (id: string) => Element | null
    snapshot: () => Record<string, unknown>
  }
}

function createSurfaceHost(
  host: HTMLDivElement,
  controller: ReturnType<typeof createGenUiController>,
  surfaceId: string,
): HTMLElement {
  const element = document.createElement('zw-genui-surface')
  element.style.display = 'block'
  element.style.background = '#fff'
  element.style.border = '1px solid #d0d7de'
  element.style.borderRadius = '10px'
  element.style.padding = '16px'
  host.replaceChildren(element)
  ;(element as HTMLElement & { binding?: unknown }).binding = {
    controller,
    surfaceId,
  }
  return element
}

export function GenUiPage() {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const catalogHostRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<ReturnType<typeof createGenUiController> | null>(
    null,
  )
  const actionCountRef = useRef(0)
  const [actions, setActions] = useState(0)
  const [diagnostics, setDiagnostics] = useState<string[]>([])
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    defineGenUiElements()
    defineButtonElements()
    defineCardElements()
    defineDataGridElements()
    defineInputElements()
    defineSelectElements()
  }, [])

  useEffect(() => {
    const controller = createGenUiController({
      onAction: () => {
        actionCountRef.current += 1
        setActions(value => value + 1)
      },
      onDiagnostic: diagnostic =>
        setDiagnostics(list => [
          ...list,
          `${diagnostic.code}: ${diagnostic.message}`,
        ]),
    })
    controllerRef.current = controller
    const resource = controller.createSurface(CREATE_SURFACE.createSurface)
    const catalog = controller.createSurface(CATALOG_CREATE.createSurface)
    if (!resource.ok || !catalog.ok) {
      setDiagnostics(list => [
        ...list,
        resource.ok ? '目录 Surface 创建失败' : resource.error.message,
        catalog.ok ? '' : catalog.error.message,
      ])
      controller.dispose()
      controllerRef.current = null
      return
    }
    const host = hostRef.current
    const catalogHost = catalogHostRef.current
    if (!host || !catalogHost) {
      controller.dispose()
      controllerRef.current = null
      return
    }
    const resourceElement = createSurfaceHost(host, controller, SURFACE_ID)
    const catalogElement = createSurfaceHost(
      catalogHost,
      controller,
      GENUI_CATALOG_SURFACE,
    )
    ;(window as unknown as GenUiDemoWindow).__genuiDemo = {
      resourceNext: () => {
        const result = controller.applyMessage(NEXT_METRIC)
        if (!result.ok) {
          setDiagnostics(list => [...list, result.error.message])
        }
      },
      catalogNext: () => {
        const result = controller.applyMessage(nextCatalogDataMessage())
        if (!result.ok) {
          setDiagnostics(list => [...list, result.error.message])
        }
      },
      apply: message => {
        const result = controller.applyMessage(message)
        return result.ok
          ? { ok: true }
          : { ok: false, message: result.error.message }
      },
      actionCount: () => actionCountRef.current,
      catalogNode: id =>
        catalogHost.querySelector(`[data-zw-genui-id="${id}"]`),
      snapshot: () => ({
        resourceText: host.textContent,
        catalogText: catalogHost.textContent,
        mountedSurfaces: document.querySelectorAll('[data-zw-genui-surface]')
          .length,
      }),
    }
    ;(
      window as unknown as { __genuiDemoCatalog?: unknown }
    ).__genuiDemoCatalog = (window as unknown as GenUiDemoWindow).__genuiDemo
    setMounted(true)
    return () => {
      ;(resourceElement as HTMLElement & { binding?: unknown }).binding = null
      ;(catalogElement as HTMLElement & { binding?: unknown }).binding = null
      controller.dispose()
      controllerRef.current = null
      actionCountRef.current = 0
      delete (window as unknown as GenUiDemoWindow).__genuiDemo
      delete (window as unknown as { __genuiDemoCatalog?: unknown })
        .__genuiDemoCatalog
      resourceElement.remove()
      catalogElement.remove()
    }
  }, [])

  function replayCatalog(): void {
    const controller = controllerRef.current
    if (!controller) return
    for (const message of CATALOG_MESSAGES) {
      const result = controller.applyMessage(message)
      if (!result.ok) {
        setDiagnostics(list => [...list, result.error.message])
        break
      }
    }
  }

  return (
    <section className="genui-story">
      <div className="story-header">
        <h1>服务器资源</h1>
        <span className="badge">示例数据</span>
        <span className="badge">A2UI 1.0 子集</span>
      </div>
      <p className="genui-intro">
        这张卡由 <code>@zeus-web/genui</code> 渲染。备注框是本地编辑状态；
        下一指标只更新数据路径，不重建备注节点。
      </p>
      <div ref={hostRef} data-testid="genui-host" />
      <div className="genui-demo-actions">
        <button
          type="button"
          data-testid="genui-next-message"
          onClick={() => {
            const controller = controllerRef.current
            if (!controller) return
            const result = controller.applyMessage(NEXT_METRIC)
            if (!result.ok) {
              setDiagnostics(list => [...list, result.error.message])
            }
          }}
        >
          发送下一条样例消息
        </button>
        <span data-testid="genui-action-count">
          动作回调：<strong>{actions}</strong> 次
        </span>
        <span data-testid="genui-mounted">{mounted ? '已挂载' : '未挂载'}</span>
      </div>
      <h2>十二种组件与故障恢复</h2>
      <p className="genui-intro">
        同一 controller 的第二个 Surface。目录覆盖 Basic 七项与 Zeus 扩展五项；
        重排、前向引用和非法图都走普通 A2UI 消息。
      </p>
      <div ref={catalogHostRef} data-testid="genui-catalog-host" />
      <div className="genui-demo-actions">
        <button
          type="button"
          data-testid="genui-catalog-message"
          onClick={replayCatalog}
        >
          重放目录消息
        </button>
        <button
          type="button"
          data-testid="genui-forward-reference"
          onClick={() => {
            const result =
              controllerRef.current?.applyMessage(FORWARD_REFERENCE)
            if (result && !result.ok) {
              setDiagnostics(list => [...list, result.error.message])
            }
          }}
        >
          校验前向引用
        </button>
        <button
          type="button"
          data-testid="genui-invalid-cycle"
          onClick={() => {
            const result = controllerRef.current?.applyMessage(INVALID_CYCLE)
            setDiagnostics(list => [
              ...list,
              result?.ok === true
                ? '非法环意外通过'
                : result?.error.message || '非法环已拒绝',
            ])
          }}
        >
          注入非法环
        </button>
        <button
          type="button"
          data-testid="genui-unknown-component"
          onClick={() => {
            const result =
              controllerRef.current?.applyMessage(UNKNOWN_COMPONENT)
            if (result && !result.ok) {
              setDiagnostics(list => [...list, result.error.message])
            }
          }}
        >
          未知组件降级
        </button>
        <button
          type="button"
          data-testid="genui-catalog-next"
          onClick={() => {
            const result = controllerRef.current?.applyMessage(
              nextCatalogDataMessage(),
            )
            if (result && !result.ok) {
              setDiagnostics(list => [...list, result.error.message])
            }
          }}
        >
          下一条目录消息
        </button>
      </div>
      {diagnostics.length > 0 ? (
        <pre data-testid="genui-diagnostics">{diagnostics.join('\n')}</pre>
      ) : null}
    </section>
  )
}
