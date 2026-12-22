<script setup lang="ts">
import { computed } from 'vue'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { getDirectory, isExternalUrl, resolveRelativePath } from '../utils/markdownPath'
import { highlightCode } from '../highlight'
import { MARKDOWN_SANITIZE_CONFIG } from '../markdown'
import { handleCodeCopyClick } from '../markdown-code-copy'
import { splitDiagramBlocks } from '../markdown-segments'
import PlantumlBlock from './diagrams/PlantumlBlock.vue'
import MermaidBlock from './diagrams/MermaidBlock.vue'
import '../markdown-code.css'

const props = withDefaults(
  defineProps<{
    content: string
    filePath?: string
    projectId?: number
  }>(),
  {
    filePath: '',
    projectId: undefined,
  },
)

const emit = defineEmits<{
  'open-file': [path: string]
}>()

const segments = computed(() => {
  if (!props.content) return []
  return splitDiagramBlocks(props.content)
})

function renderMarkdownSegment(text: string): string {
  if (!text) return ''
  const baseDir = getDirectory(props.filePath)

  const customMarked = new Marked({
    gfm: true,
    breaks: true,
  })

  customMarked.use({
    renderer: {
      image(token) {
        let src = token.href
        if (!isExternalUrl(src) && props.projectId !== undefined) {
          const resolved = resolveRelativePath(baseDir, src)
          src = `/api/projects/${props.projectId}/files/raw?path=${encodeURIComponent(resolved)}`
        }
        const titleAttr = token.title ? ` title="${token.title}"` : ''
        const altAttr = token.text ? ` alt="${token.text}"` : ''
        return `<img src="${src}"${altAttr}${titleAttr} class="markdown-image" />`
      },
      code(token) {
        const codeText = token.text
        const rawLang = (token.lang || '').trim()
        const lang = rawLang.split(/\s+/)[0] || ''
        const highlighted = highlightCode(codeText, lang)
        const langClass = lang ? `language-${DOMPurify.sanitize(lang)} hljs` : 'hljs'
        const codeHtml = `<pre><code class="${langClass}">${highlighted}</code></pre>`

        return (
          '<div class="code-block-wrapper">' +
          '<button type="button" class="code-copy-btn" title="复制代码" aria-label="复制代码">' +
          '<svg class="code-copy-icon code-copy-icon-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>' +
          '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>' +
          '</svg>' +
          '<svg class="code-copy-icon code-copy-icon-copied" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<polyline points="20 6 9 17 4 12"></polyline>' +
          '</svg>' +
          '</button>' +
          codeHtml +
          '</div>'
        )
      },
    },
  })

  const rawHtml = customMarked.parse(text, { async: false }) as string
  return DOMPurify.sanitize(rawHtml, MARKDOWN_SANITIZE_CONFIG)
}

async function onPreviewClick(event: MouseEvent) {
  if (await handleCodeCopyClick(event)) {
    return
  }

  const target = event.target as HTMLElement | null
  const link = target?.closest('a')
  if (!link) return

  const href = link.getAttribute('href')
  if (!href) return

  if (isExternalUrl(href)) {
    if (href.startsWith('http://') || href.startsWith('https://')) {
      event.preventDefault()
      window.open(href, '_blank', 'noopener,noreferrer')
    }
    return
  }

  if (/^file:\/\//i.test(href)) {
    event.preventDefault()
    const [withoutHash] = href.split('#')
    const raw = withoutHash.replace(/^file:\/\/\/?/i, '/').trim()
    let decoded = raw
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      // Keep the raw path when it is not percent-encoded
    }
    if (decoded) emit('open-file', decoded)
    return
  }

  event.preventDefault()
  if (href.startsWith('/knowledge/')) {
    emit('open-file', href)
    return
  }
  const baseDir = getDirectory(props.filePath)
  const resolved = resolveRelativePath(baseDir, href)
  emit('open-file', resolved)
}
</script>

<template>
  <div
    class="markdown-preview-scroll"
    data-test="markdown-preview"
    @click="onPreviewClick"
  >
    <article class="markdown-body">
      <template v-for="(seg, idx) in segments" :key="idx">
        <div
          v-if="seg.kind === 'markdown'"
          class="markdown-seg"
          v-html="renderMarkdownSegment(seg.text)"
        ></div>
        <PlantumlBlock
          v-else-if="seg.kind === 'plantuml'"
          :source="seg.text"
          :ready="seg.closed"
          :finished="true"
        />
        <MermaidBlock
          v-else-if="seg.kind === 'mermaid'"
          :source="seg.text"
          :ready="seg.closed"
          :finished="true"
        />
      </template>
    </article>
  </div>
</template>

<style scoped>
.markdown-preview-scroll {
  height: 100%;
  overflow-y: auto;
  padding: 12px 16px;
}

.markdown-body {
  width: 100%;
  max-width: none;
  margin: 0;
  font-family: var(--font-family);
  font-size: 0.92rem;
  line-height: 1.68;
  color: var(--color-text);
  word-wrap: break-word;
}

:deep(.markdown-body h1),
:deep(.markdown-body h2),
:deep(.markdown-body h3),
:deep(.markdown-body h4) {
  margin-top: 1.4em;
  margin-bottom: 0.6em;
  font-weight: 600;
  line-height: 1.35;
  color: var(--color-text);
}

:deep(.markdown-body h1) {
  font-size: 1.6rem;
  border-bottom: 1px solid var(--color-border);
  padding-bottom: 0.3em;
}

:deep(.markdown-body h2) {
  font-size: 1.3rem;
  border-bottom: 1px solid var(--color-border);
  padding-bottom: 0.2em;
}

:deep(.markdown-body h3) {
  font-size: 1.1rem;
}

:deep(.markdown-body p) {
  margin-top: 0;
  margin-bottom: 1em;
}

:deep(.markdown-body a) {
  color: var(--color-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

:deep(.markdown-body a:hover) {
  color: var(--color-primary-hover);
}

:deep(.markdown-body code) {
  padding: 0.15em 0.35em;
  font-size: 0.85em;
  background-color: var(--color-surface-muted);
  border-radius: var(--radius);
  font-family: var(--font-mono);
}

:deep(.markdown-body pre) {
  padding: 12px 16px;
  overflow: auto;
  font-size: 0.85em;
  line-height: 1.5;
  background-color: var(--color-surface-muted);
  border-radius: var(--radius);
  border: 1px solid var(--color-border);
  margin-bottom: 1em;
}

:deep(.markdown-body pre code) {
  padding: 0;
  background: transparent;
  border: none;
}

:deep(.markdown-body blockquote) {
  padding: 0 1em;
  color: var(--color-text-muted);
  border-left: 0.25em solid var(--color-border-strong);
  margin: 0 0 1em 0;
}

:deep(.markdown-body ul),
:deep(.markdown-body ol) {
  padding-left: 1.5em;
  margin-bottom: 1em;
}

:deep(.markdown-body li) {
  margin-bottom: 0.3em;
}

:deep(.markdown-body table) {
  border-collapse: collapse;
  width: 100%;
  margin-bottom: 1em;
}

:deep(.markdown-body th),
:deep(.markdown-body td) {
  padding: 6px 12px;
  border: 1px solid var(--color-border);
  font-size: 0.85rem;
}

:deep(.markdown-body th) {
  font-weight: 600;
  background-color: var(--color-surface-muted);
}

:deep(.markdown-image) {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius);
  margin: 8px 0;
}
</style>
