export type JsonPrimitive = boolean | number | string | null

export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>

export interface JsonObject {
  readonly [key: string]: JsonValue
}

export type SurfaceId = string

export interface Diagnostic {
  code: string
  message: string
  surfaceId?: string
  componentId?: string
  path?: string
  source?: 'action' | 'data' | 'protocol' | 'render'
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: Diagnostic }

export interface CreateSurfacePayload {
  surfaceId: SurfaceId
  catalogId: string
  components?: readonly unknown[]
  dataModel?: JsonObject
}

export interface AgentActionEnvelope {
  version: '1.0'
  action: {
    name: string
    surfaceId: SurfaceId
    sourceComponentId: string
    timestamp: string
    context: JsonObject
  }
}

export interface GenUiController {
  createSurface: (payload: CreateSurfacePayload) => Result<SurfaceId>
  mount: (
    surfaceId: SurfaceId,
    container: Element | DocumentFragment,
  ) => Result<() => void>
  applyMessage: (input: unknown) => Result<void>
  updateData: (
    surfaceId: SurfaceId,
    path: string | undefined,
    value: JsonValue,
  ) => Result<void>
  dispatchAction: (
    surfaceId: SurfaceId,
    componentId: string,
  ) => Result<AgentActionEnvelope>
  dispose: () => void
}

export interface GenUiControllerOptions {
  onAction?: (action: AgentActionEnvelope) => void
  onDiagnostic?: (diagnostic: Diagnostic) => void
}

export interface GenUiSurfaceBinding {
  controller: GenUiController
  surfaceId: SurfaceId
}

export interface GenUiSurfaceElement extends HTMLElement {
  binding?: GenUiSurfaceBinding | null
}
