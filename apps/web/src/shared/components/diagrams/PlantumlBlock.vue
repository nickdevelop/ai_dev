<script setup lang="ts">
// One PlantUML diagram inside an agent reply. The block is shaped like the
// Thinking and tool blocks next to it: a title row that says what is in here,
// and the drawing underneath. The drawing is the default — a diagram is the
// reason the agent drew it — and the source is one click away for the person
// who wants to copy or correct it.
//
// Two rules the rest of the file serves: a reply that is still arriving holds a
// half-written fence, and asking the engine for that every few tokens is both
// pointless (it errors on the missing @enduml) and noisy, so drawing waits for
// `ready`. And the toggle belongs to this block alone — a message with three
// diagrams toggles them one at a time.
//
// The head row is a switch, not a disclosure: it never folds the block away, it
// exchanges the drawing for the source it came from, so it says so in words
// (查看源码 / 返回预览) and carries no fold marker.
//
// A reply that finished without closing the fence (stopped, truncated, or the
// model simply forgot) is a third case: there is nothing to draw, but the text
// is final and someone needs to read it, so the source is shown as they would
// have seen it today.
import { computed, ref, watch } from 'vue'
import { renderDiagram } from '../../../plantuml/renderer'
import PlantumlViewer from '../PlantumlViewer.vue'
import { isDarkTheme } from '../../../theme/presets'
import { useSettingsStore } from '../../../stores/settings'

const props = defineProps<{ source: string; ready: boolean; finished: boolean }>()

const settings = useSettingsStore()
const dark = computed(() => isDarkTheme(settings.appearance.theme))

const mode = ref<'preview' | 'source'>('preview')
const state = ref<'waiting' | 'rendering' | 'ready' | 'failed' | 'incomplete'>('waiting')
const svg = ref('')
const reason = ref('')

// Which (source, palette) pair is currently on screen, so a re-render does not
// redraw the diagram that is already there.
let drawn = ''
let request = 0
// Once someone opens the source of a drawing themselves, a redraw for a new
// palette must not shove them back to the picture.
const openedSource = ref(false)

const headLabel = computed(() => {
  if (state.value === 'waiting') return '等待完成…'
  if (state.value === 'rendering') return '正在生成图…'
  if (state.value === 'incomplete') return '图没画完'
  if (state.value === 'failed') return ''
  return mode.value === 'preview' ? '查看源码' : '返回预览'
})

const note = computed(() => {
  if (state.value === 'waiting') return '图还没写完,等这条回复结束再画。'
  if (state.value === 'rendering') return '正在生成图…'
  return '图没画完(回复在围栏结束前停止了),以下是源码。'
})

async function draw(): Promise<void> {
  const token = ++request
  if (!props.ready) {
    // Settled with an unclosed fence: the drawing can never arrive, so show what
    // is there instead of an empty promise forever.
    state.value = props.finished ? 'incomplete' : 'waiting'
    return
  }

  const plantumlMode = computed(() => settings.appearance.plantumlMode ?? 'local')
  const plantumlServerUrl = computed(() => settings.appearance.plantumlServerUrl ?? '')
  const key = `${dark.value ? 'd' : 'l'}\u0000${plantumlMode.value}\u0000${plantumlServerUrl.value}\u0000${props.source}`
  if (drawn === key && state.value === 'ready') return

  state.value = 'rendering'
  const result = await renderDiagram({
    source: props.source,
    dark: dark.value,
    mode: plantumlMode.value,
    serverUrl: plantumlServerUrl.value,
  })
  if (token !== request) return // a newer reply or palette change superseded this one

  if (result.ok) {
    svg.value = result.svg
    drawn = key
    reason.value = ''
    state.value = 'ready'
    if (!openedSource.value) mode.value = 'preview'
  } else {
    reason.value = result.reason
    state.value = 'failed'
    mode.value = 'source'
  }
}

function toggle(): void {
  // Only a drawing has two faces: a waiting, failed or unfinished block shows
  // the one thing it has.
  if (state.value !== 'ready') return
  openedSource.value = mode.value === 'preview'
  mode.value = mode.value === 'preview' ? 'source' : 'preview'
}

// --- Enlarged viewer: a large diagram is shrunk to the message width, so the
// head row offers a popup that shows the same SVG zoomable. The popup is the
// shared PlantumlViewer; this block only decides when it is open.
const viewerOpen = ref(false)
const canExpand = computed(() => state.value === 'ready' && svg.value !== '')

function openViewer(): void {
  if (canExpand.value) viewerOpen.value = true
}

watch(
  () => [
    props.ready,
    props.source,
    dark.value,
    props.finished,
    settings.appearance.plantumlMode,
    settings.appearance.plantumlServerUrl,
  ],
  draw,
  { immediate: true },
)
</script>

<template>
  <div class="plantuml-block" data-test="plantuml-block">
    <div class="plantuml-head-row">
      <button type="button" class="plantuml-head" :disabled="state !== 'ready'" @click="toggle">
        <span class="plantuml-title">图表 · plantuml</span>
        <span v-if="headLabel" class="plantuml-mode">{{ headLabel }}</span>
      </button>
      <button
        v-if="canExpand"
        type="button"
        class="plantuml-expand"
        data-test="plantuml-expand"
        title="放大查看"
        aria-label="放大查看图表"
        @click="openViewer"
      >
        ⤢
      </button>
    </div>

    <div
      v-if="state === 'waiting' || state === 'rendering' || state === 'incomplete'"
      class="plantuml-note"
      role="status"
      data-test="plantuml-waiting"
    >
      {{ note }}
    </div>

    <p v-if="state === 'failed'" class="plantuml-error" role="alert" data-test="plantuml-error">
      无法渲染:{{ reason }}
    </p>

    <div
      v-if="state === 'ready' && mode === 'preview'"
      class="plantuml-canvas"
      :class="{ 'is-dark': dark }"
      data-test="plantuml-canvas"
      v-html="svg"
    ></div>

    <pre
      v-if="state === 'failed' || state === 'incomplete' || mode === 'source'"
      class="plantuml-src"
      data-test="plantuml-source"
    >{{ source }}</pre>

    <PlantumlViewer
      :svg="svg"
      :dark="dark"
      :open="viewerOpen"
      @close="viewerOpen = false"
    />
  </div>
</template>

<style scoped>
.plantuml-block {
  display: block;
  clear: both;
  margin: calc(var(--space-unit) * 2) 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.plantuml-head-row {
  display: flex;
  align-items: stretch;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.plantuml-head {
  display: flex;
  align-items: center;
  gap: var(--space-unit);
  flex: 1;
  min-width: 0;
  padding: var(--space-unit) calc(var(--space-unit) * 1.5);
  border: 0;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: calc(var(--font-size-base) - 1px);
  text-align: left;
  cursor: pointer;
}

.plantuml-head:disabled {
  cursor: default;
}

.plantuml-expand {
  flex-shrink: 0;
  padding: 0 calc(var(--space-unit) * 1.5);
  border: 0;
  border-left: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-primary);
  font: inherit;
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}

.plantuml-expand:hover {
  background: var(--color-border);
}

.plantuml-title {
  color: var(--color-text);
}

.plantuml-mode {
  margin-left: auto;
  color: var(--color-primary);
}

.plantuml-note {
  padding: calc(var(--space-unit) * 2);
  color: var(--color-text-muted);
}

.plantuml-error {
  margin: 0;
  padding: var(--space-unit) calc(var(--space-unit) * 1.5);
  border-bottom: 1px solid var(--color-danger-border);
  color: var(--color-danger);
  background: var(--color-surface-muted);
}

/* The drawing is shown whole. A diagram you have to scroll inside to read is
   not a diagram, and the message log is already the scroller here, so this
   canvas grows the message instead of clipping. A picture wider than the pane
   is scaled down as a picture (the engine's viewBox carries the ratio), never
   cropped. The canvas background follows the flag the drawing was made with: a
   dark drawing carries light ink, and neither should sit on the opposite
   background. */
.plantuml-canvas {
  padding: calc(var(--space-unit) * 2);
  background: #ffffff;
}

.plantuml-canvas.is-dark {
  background: #1e1e2e;
}

.plantuml-canvas :deep(svg) {
  display: block;
  max-width: 100%;
  height: auto;
}

.plantuml-src {
  margin: 0;
  padding: calc(var(--space-unit) * 2);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-family: var(--font-mono, monospace);
  font-size: calc(var(--font-size-base) - 1px);
  line-height: 1.55;
  overflow: auto;
  white-space: pre;
  border-top: 1px solid var(--color-border);
}
</style>
