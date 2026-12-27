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
}

:deep(.markdown-image) {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius);
  margin: 8px 0;
}
</style>
