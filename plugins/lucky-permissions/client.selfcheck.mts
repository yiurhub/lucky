// Self-check for the dsh-web-client half that appends 「允许始终」 to dsh's
// approval card. Run from apps/server: pnpm selfcheck
//
// dsh 0.3 renders the approval actions inside a wrapper div, so the allow
// button is no longer the action row's direct last child. This exercises the
// real client.js against that DOM shape: the button must copy dsh's own button
// classes and wire its click to the actual allow button.
import { test } from 'node:test'
import assert from 'node:assert/strict'

interface FakeNode {
  tagName: string
  className: string
  textContent: string
  type: string
  disabled: boolean
  parentElement: FakeNode | null
  children: FakeNode[]
  clicks: number
  appendChild(child: FakeNode): FakeNode
  after(node: FakeNode): void
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  addEventListener(event: string, listener: () => void): void
  click(): void
  querySelectorAll(selector: string): FakeNode[]
}

class FakeElement implements FakeNode {
  tagName: string
  className = ''
  textContent = ''
  type = ''
  disabled = false
  parentElement: FakeNode | null = null
  children: FakeNode[] = []
  clicks = 0
  private readonly attrs = new Map<string, string>()
  private readonly clickListeners: Array<() => void> = []

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  appendChild(child: FakeNode): FakeNode {
    child.parentElement = this
    this.children.push(child)
    return child
  }

  after(node: FakeNode): void {
    const parent = this.parentElement
    if (parent === null) return
    const index = (parent as FakeElement).children.indexOf(this)
    node.parentElement = parent
    ;(parent as FakeElement).children.splice(index + 1, 0, node)
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  addEventListener(event: string, listener: () => void): void {
    if (event === 'click') this.clickListeners.push(listener)
  }

  click(): void {
    this.clicks += 1
    if (this.disabled) return
    for (const listener of this.clickListeners) listener()
  }

  querySelectorAll(selector: string): FakeNode[] {
    const out: FakeNode[] = []
    const matches = (node: FakeNode): boolean => selector === 'button'
      ? node.tagName === 'BUTTON'
      : node.hasAttribute(selector.slice(1, -1))
    const visit = (node: FakeNode): void => {
      for (const child of node.children) {
        if (matches(child)) out.push(child)
        visit(child)
      }
    }
    visit(this)
    return out
  }
}

void test('the 允许始终 button borrows dsh button styling and clicks dsh allow', async () => {
  const body = new FakeElement('body')
  const card = body.appendChild(new FakeElement('div'))
  card.setAttribute('data-approval-key', 'approval:1')
  const inner = card.appendChild(new FakeElement('div'))
  inner.appendChild(new FakeElement('div'))
  inner.appendChild(new FakeElement('div'))
  const actionRow = inner.appendChild(new FakeElement('div'))
  const actions = actionRow.appendChild(new FakeElement('div'))
  const reject = actions.appendChild(new FakeElement('button'))
  reject.className = 'Button_button Button_outline Button_md'
  const allow = actions.appendChild(new FakeElement('button'))
  allow.className = 'Button_button Button_primary Button_md'

  const posted: Array<{ url: string; body: unknown }> = []
  let bundle: { id: string; factory: (req: unknown) => { apply(ctx: unknown): void } } | undefined

  Object.defineProperty(globalThis, 'window', {
    value: { __ModuleLoader__: { load(value: typeof bundle) { bundle = value } } },
    configurable: true,
  })
  Object.defineProperty(globalThis, 'document', {
    value: {
      body,
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      createElement: (tag: string) => new FakeElement(tag),
    },
    configurable: true,
  })
  Object.defineProperty(globalThis, 'MutationObserver', {
    value: class {
      observe(): void {}
      disconnect(): void {}
    },
    configurable: true,
  })
  Object.defineProperty(globalThis, 'fetch', {
    value: async (url: string, init: { body?: string }) => {
      posted.push({ url, body: JSON.parse(init.body ?? '{}') as unknown })
      return new Response('{"ok":true}')
    },
    configurable: true,
  })

  await import(new URL('./client.js', import.meta.url).href)
  assert.ok(bundle)
  assert.equal(bundle.id, '@lucky/dsh-permissions')

  const snapshot = new Map([['s1', {
    kind: 'approval',
    key: 'approval:1',
    sessionId: 's1',
    toolName: 'bash',
    callId: 'call-1',
  }]])
  const ctx = {
    uiSession: { pendingInteractions: { getSnapshot: () => snapshot } },
    effect: () => {},
    logger: { warn: () => {} },
  }
  bundle.factory(() => {}).apply(ctx)

  const added = actions.children[actions.children.length - 1]
  assert.notEqual(added, allow)
  assert.equal(added.textContent, '允许始终')
  assert.equal(added.className, allow.className)
  assert.equal(added.tagName, 'BUTTON')

  added.click()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(posted, [{
    url: '/lucky/approval-remember',
    body: { sessionId: 's1', toolName: 'bash', callId: 'call-1' },
  }])
  assert.equal(allow.clicks, 1)
})
