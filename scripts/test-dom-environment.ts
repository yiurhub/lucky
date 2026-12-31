/** DOM globals jsdom does not model; guarded so node-environment suites are untouched. */
import { afterAll, beforeEach } from 'vitest'
import { setLocale } from '@lucky/client-runtime/i18n.js'

// UI copy assertions target the Chinese dictionaries regardless of the
// machine's OS language.
setLocale('zh')

interface SizeTarget {
  offsetWidth: number
  offsetHeight: number
}

type ResizeCallback = (entries: unknown[], observer: TestResizeObserver) => void

class TestResizeObserver {
  private readonly targets = new Set<object>()

  constructor(private readonly callback: ResizeCallback) {}

  observe(target: object): void {
    if (this.targets.has(target)) return
    this.targets.add(target)
    const dom = globalThis as unknown as {
      HTMLElement?: new () => SizeTarget
      DOMRectReadOnly?: new (x: number, y: number, width: number, height: number) => unknown
    }
    const measured = dom.HTMLElement !== undefined && target instanceof dom.HTMLElement ? target : null
    const width = measured?.offsetWidth ?? 0
    const height = measured?.offsetHeight ?? 0
    const size = [{ inlineSize: width, blockSize: height }]
    const contentRect = dom.DOMRectReadOnly !== undefined
      ? new dom.DOMRectReadOnly(0, 0, width, height)
      : { x: 0, y: 0, width, height }
    this.callback([{
      target, contentRect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size,
    }], this)
  }

  unobserve(target: object): void { this.targets.delete(target) }

  disconnect(): void { this.targets.clear() }
}

const original = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
let installed = false

interface DomGlobals {
  document?: unknown
  window?: { matchMedia?: unknown }
  Element?: { prototype: Record<string, unknown> }
  MouseEvent?: new (type: string, init?: Record<string, unknown>) => object
  PointerEvent?: unknown
  ResizeObserver?: unknown
}

function domGlobals(): DomGlobals {
  return globalThis as unknown as DomGlobals
}

beforeEach(() => {
  const dom = domGlobals()
  if (dom.document === undefined) return
  if (dom.ResizeObserver === undefined) {
    // Establish the per-environment default, so vi.unstubAllGlobals restores it.
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true, writable: true, value: TestResizeObserver,
    })
    installed = true
  }
  const win = dom.window
  if (win !== undefined && typeof win.matchMedia !== 'function') {
    Object.defineProperty(win, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
  const ElementCtor = dom.Element
  if (ElementCtor !== undefined && typeof ElementCtor.prototype.scrollIntoView !== 'function') {
    ElementCtor.prototype.scrollIntoView = () => {}
  }
  const MouseEventCtor = dom.MouseEvent
  if (dom.PointerEvent === undefined && MouseEventCtor !== undefined) {
    class TestPointerEvent extends MouseEventCtor {
      readonly pointerId: number
      readonly pointerType: string

      constructor(type: string, init: Record<string, unknown> = {}) {
        super(type, init)
        this.pointerId = typeof init.pointerId === 'number' ? init.pointerId : 1
        this.pointerType = typeof init.pointerType === 'string' ? init.pointerType : 'mouse'
      }
    }
    Object.defineProperty(globalThis, 'PointerEvent', {
      configurable: true, writable: true, value: TestPointerEvent,
    })
  }
})

afterAll(() => {
  if (!installed) return
  if (original === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
  else Object.defineProperty(globalThis, 'ResizeObserver', original)
})
