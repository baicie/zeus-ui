import type { PathBindings } from './bindings'
import type { NormalizedComponent } from './catalog'
import type {
  AgentActionEnvelope,
  Diagnostic,
  JsonValue,
  Result,
  SurfaceId,
} from './types'

export interface SurfaceRuntime {
  readonly id: SurfaceId
  readonly catalogId: string
  readonly document: Document
  readonly paths: PathBindings
  getDefinition: (id: string) => NormalizedComponent | undefined
  writePath: (pointer: string, value: JsonValue) => Result<void>
  dispatchAction: (componentId: string) => Result<AgentActionEnvelope>
  report: (diagnostic: Diagnostic) => void
}
