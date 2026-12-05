import type {
  GenUiController,
  GenUiSurfaceBinding,
  GenUiSurfaceElement,
  Result,
  SurfaceId,
} from './types'

export function defineGenUiElements(
  registry: CustomElementRegistry | undefined = (
    globalThis as { customElements?: CustomElementRegistry }
  ).customElements,
): void {
  if (!registry || registry.get('zw-genui-surface')) return

  class GenUiSurface extends HTMLElement implements GenUiSurfaceElement {
    static get observedAttributes(): readonly string[] {
      return []
    }

    declare binding?: GenUiSurfaceBinding | null

    private mounted: (() => void) | undefined
    private mountedBinding: GenUiSurfaceBinding | undefined
    private connectOrder = 0

    constructor() {
      super()
      // eslint-disable-next-line e18e/prefer-object-has-own
      if (Object.prototype.hasOwnProperty.call(this, 'binding')) {
        this.binding = (
          this as unknown as { binding?: GenUiSurfaceBinding }
        ).binding
        delete (this as unknown as { binding?: unknown }).binding
      }
      Object.defineProperty(this, 'binding', {
        configurable: true,
        enumerable: true,
        get: () => this.mountedBinding,
        set: (value: GenUiSurfaceBinding | null | undefined) => {
          if (Object.is(this.mountedBinding, value)) return
          this.mountedBinding = value || undefined
          if (this.isConnected) this.remount()
        },
      })
    }

    connectedCallback(): void {
      this.remount()
    }

    disconnectedCallback(): void {
      this.release()
    }

    private remount(): void {
      this.release()
      const binding = this.mountedBinding
      if (!binding) return
      const order = ++this.connectOrder
      const result = binding.controller.mount(binding.surfaceId, this)
      if (!result.ok) {
        this.dispatchEvent(
          new CustomEvent('genui-diagnostic', {
            bubbles: true,
            composed: true,
            detail: result.error,
          }),
        )
        return
      }
      const stop = result.value
      this.mounted =
        order === this.connectOrder
          ? stop
          : () => {
              stop()
            }
    }

    private release(): void {
      ++this.connectOrder
      const mounted = this.mounted
      this.mounted = undefined
      mounted?.()
    }
  }

  registry.define('zw-genui-surface', GenUiSurface)
}

export function mountSurface(
  element: GenUiSurfaceElement,
  controller: GenUiController,
  surfaceId: SurfaceId,
): Result<() => void> {
  element.binding = { controller, surfaceId }
  return {
    ok: true,
    value: () => {
      if (element.binding && element.binding.surfaceId === surfaceId) {
        element.binding = null
      }
    },
  }
}
