// @vitest-environment jsdom
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { cleanup, render } from '@testing-library/react'
import { Bubble } from '@lucky/chat/bubble.js'

void test('bubble renders markdown through dsh MarkdownText and sweeps the sounding sentence', () => {
  const text = 'First sentence. Second sentence with **bold** and `code`.'
  const { container } = render(
    <Bubble
      msg={{ id: 'a', text, speech: { revealTo: text.length, current: 'Second sentence with **bold** and `code`.' } }}
      indexFromNewest={0}
    />,
  )
  assert.ok(container.querySelector('strong'))
  assert.ok(container.querySelector('code'))
  const spans = [...container.querySelectorAll('span')].filter(span => /ttsLiveText/u.test(span.className))
  assert.ok(spans.length > 0)
  // The sweep wraps only the sounding sentence, split across inline elements.
  assert.equal(spans.map(span => span.textContent).join(''), 'Second sentence with bold and code.')
  cleanup()
})

void test('settled bubble renders the full markdown without a sweep span', () => {
  const { container } = render(<Bubble msg={{ id: 'b', text: '# Title\n\n- **one**\n- two' }} indexFromNewest={0} />)
  assert.equal(container.querySelector('h1')?.textContent, 'Title')
  assert.equal(container.querySelectorAll('li').length, 2)
  assert.ok(container.querySelector('strong'))
  const spans = [...container.querySelectorAll('span')].filter(span => /ttsLiveText/u.test(span.className))
  assert.equal(spans.length, 0)
  cleanup()
})
