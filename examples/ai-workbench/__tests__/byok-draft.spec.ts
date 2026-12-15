/* eslint-disable no-restricted-globals */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountByokChat } from '../src/byok/chat-view'
import { conversationStore } from '../src/byok/conversations'
import { providerStore } from '../src/byok/profiles'

describe('the BYOK composer while local conversations load', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps a draft entered before the initial empty load and clears it for an explicit new chat', async () => {
    let finish!: () => void
    const loaded = new Promise<void>(resolve => {
      finish = resolve
    })
    vi.spyOn(conversationStore, 'load').mockReturnValue(loaded)
    vi.spyOn(conversationStore, 'save').mockResolvedValue(undefined)
    vi.spyOn(providerStore, 'load').mockResolvedValue(undefined)
    const view = mountByokChat({
      host: document.createElement('div'),
      composerHost: document.createElement('div'),
    })
    try {
      const input = view.composer.querySelector('textarea')!
      input.value = 'byok draft'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      finish()
      await loaded
      const id = view.actions.activeConversationId()
      expect(id).toBeTruthy()
      expect(input.value).toBe('byok draft')
      view.actions.newConversation()
      expect(view.actions.activeConversationId()).not.toBe(id)
      expect(input.value).toBe('')
    } finally {
      view.dispose()
    }
  })
})
