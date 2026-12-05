import type { ContentViewOptions, MdBlock } from '@zeus-web/ai-primitives'

import { markdownView, parseMarkdown } from '@zeus-web/ai-primitives'
import { patchChildren } from '@zeus-web/ai-wc'

export function paintMarkdown(root: Element, text: string): void {
  const options: ContentViewOptions = { allowRemoteImages: false }
  const blocks: MdBlock[] = parseMarkdown(text, { maxLength: 200_000 })
  patchChildren(root, markdownView(blocks, options))
}
