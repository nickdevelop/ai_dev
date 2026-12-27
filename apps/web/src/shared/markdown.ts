// Markdown rendering for agent messages. Agent output is untrusted text: it is
// parsed as GitHub-flavored markdown and then sanitized with DOMPurify, so
// common formatting renders while any live markup or event handler the backend
// sends is stripped before it reaches v-html. Code blocks are wrapped with an
// icon-only copy button floating in the top-right corner, and styled with syntax highlighting.
import DOMPurify from 'dompurify'
import { marked, Renderer } from 'marked'
import { highlightCode } from './highlight'

const defaultRenderer = new Renderer()

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    code(token) {
      const codeText = token.text
      const rawLang = (token.lang || '').trim()
      // Extract first word from info string (e.g. "typescript" from "typescript {1-3}")
      const lang = rawLang.split(/\s+/)[0] || ''
      const highlighted = highlightCode(codeText, lang)
      const safeLangClass = lang.replace(/[^a-zA-Z0-9_+-]/g, '')
      const langClass = safeLangClass ? `language-${safeLangClass} hljs` : 'hljs'
      const displayLang = lang ? escapeHtmlAttr(lang) : 'text'
      const codeHtml = `<pre><code class="${langClass}">${highlighted}</code></pre>`

      return (
        '<div class="code-block-wrapper">' +
        '<div class="code-block-header">' +
        `<span class="code-block-lang">${displayLang}</span>` +
        '<button type="button" class="code-copy-btn" title="复制代码" aria-label="复制代码">' +
        '<svg class="code-copy-icon code-copy-icon-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>' +
        '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>' +
        '</svg>' +
        '<svg class="code-copy-icon code-copy-icon-copied" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="20 6 9 17 4 12"></polyline>' +
        '</svg>' +
        '</button>' +
        '</div>' +
        codeHtml +
        '</div>'
      )
    },
    table(token) {
      const tableHtml = defaultRenderer.table.call(this, token)
      return `<div class="table-wrapper">${tableHtml}</div>`
    },
  },
})

// Safe URI schemes: includes file:// for local workspace paths produced by agents like agy.
const SAFE_URI_REGEXP = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|cid|xmpp|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

// The one sanitising policy every Markdown surface shares. Without it DOMPurify drops
// `file:` hrefs altogether, so an agent's file anchors would reach the DOM already
// stripped and could no longer be intercepted into the file panel.
export const MARKDOWN_SANITIZE_CONFIG = {
  ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
}

const DOMPURIFY_CONFIG = MARKDOWN_SANITIZE_CONFIG

// autoCloseCodeBlocks inspects trailing markdown fences and appends a matching closing
// fence if the text ends within an unterminated code block, preventing layout shift
// and broken formatting during live agent streaming.
export function autoCloseCodeBlocks(text: string): string {
  if (!text) return ''
  const lines = text.split('\n')
  let openFence: { char: string; len: number } | null = null

  for (const line of lines) {
    const trimmed = line.trimStart()
    const match = trimmed.match(/^(`{3,}|~{3,})(.*)$/)
    if (match) {
      const fenceChar = match[1][0]
      const fenceLen = match[1].length
      if (!openFence) {
        if (!(fenceChar === '`' && match[2].includes('`'))) {
          openFence = { char: fenceChar, len: fenceLen }
        }
      } else if (openFence.char === fenceChar && fenceLen >= openFence.len && match[2].trim() === '') {
        openFence = null
      }
    }
  }

  if (openFence) {
    return text + '\n' + openFence.char.repeat(openFence.len)
  }
  return text
}

const MAX_CACHE_SIZE = 1000
const markdownCache = new Map<string, string>()

export function clearMarkdownCache(): void {
  markdownCache.clear()
}

export function renderMarkdown(source: string): string {
  if (!source) return ''
  const cached = markdownCache.get(source)
  if (cached !== undefined) {
    // Refresh LRU access order
    markdownCache.delete(source)
    markdownCache.set(source, cached)
    return cached
  }

  const normalized = autoCloseCodeBlocks(source)
  const html = marked.parse(normalized, { async: false }) as string
  const sanitized = DOMPurify.sanitize(html, DOMPURIFY_CONFIG) as string

  if (markdownCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = markdownCache.keys().next().value
    if (oldestKey !== undefined) {
      markdownCache.delete(oldestKey)
    }
  }
  markdownCache.set(source, sanitized)
  return sanitized
}
