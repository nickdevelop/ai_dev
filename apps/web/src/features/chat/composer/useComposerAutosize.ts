import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

// Elastic height for the composer textarea.
//
// Two states, one invariant:
//   auto   — the box tracks its content between `minLines` and `maxLines`; past
//            the ceiling the textarea scrolls on its own.
//   manual — the user dragged the handle, so the box keeps exactly that height
//            and may exceed the ceiling. A double-click on the handle returns
//            to auto.
//
// The line floor and ceiling live in CSS (see `sizeStyle`): JS only ever writes
// `height`, so a drag can lift `max-height` without fighting the stylesheet and
// the "N lines" promise follows the textarea's own computed line-height instead
// of a hard-coded pixel table.

/** 手动拖拽的绝对边界（与历史行为一致）。 */
const MIN_DRAG_HEIGHT = 36
const MAX_DRAG_HEIGHT = 600
/** 取不到计算样式时的行高兜底（14px × 1.5，即 `--text-size-14` 那一档）。 */
const FALLBACK_LINE_HEIGHT = 21

export interface ComposerAutosizeOptions {
  minLines: () => number
  maxLines: () => number
}

export function useComposerAutosize(
  element: Ref<HTMLElement | null>,
  options: ComposerAutosizeOptions,
) {
  const manualHeight = ref<number | null>(null)
  const isManual = computed(() => manualHeight.value !== null)

  // 行高必须由元素就绪后实测并留在响应式里：外观层会缩放根字号，写死或只在首次
  // 求值时读一次，都会让「N 行」随主题与缩放漂移。
  const lineHeightPx = ref(0)

  function syncLineHeight() {
    const el = element.value
    if (!el) return
    const style = window.getComputedStyle(el)
    const explicit = Number.parseFloat(style.lineHeight)
    const font = Number.parseFloat(style.fontSize)
    const next =
      Number.isFinite(explicit) && explicit > 0
        ? explicit
        : Number.isFinite(font) && font > 0
          ? font * 1.5
          : FALLBACK_LINE_HEIGHT
    if (next !== lineHeightPx.value) lineHeightPx.value = next
  }

  function lineHeight(): number {
    return lineHeightPx.value > 0 ? lineHeightPx.value : FALLBACK_LINE_HEIGHT
  }

  function lineBox(lines: number): number {
    return Math.round(lineHeight() * lines)
  }

  // min/max 由 CSS 夹住，手动态解除上限（否则拖不过天花板）并放宽下限。
  const sizeStyle = computed<Record<string, string>>((
  ): Record<string, string> => {
    const manual = manualHeight.value
    if (manual !== null) {
      return { height: `${manual}px`, minHeight: `${MIN_DRAG_HEIGHT}px`, maxHeight: 'none' }
    }
    return {
      minHeight: `${lineBox(options.minLines())}px`,
      maxHeight: `${lineBox(options.maxLines())}px`,
    }
  })

  let measuredWidth = 0

  // KeepAlive detaches an inactive tab, where `scrollHeight` reads 0: writing
  // that back would collapse the composer to a hairline and leave it blank on
  // return (the same detach trap the chat viewport scroll memory documents).
  function measure() {
    const el = element.value
    if (!el || isManual.value) return
    if (el.clientHeight === 0) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    measuredWidth = Math.round(el.getBoundingClientRect().width)
  }

  function beginResize(event: MouseEvent) {
    const el = element.value
    if (!el) return
    event.preventDefault()
    const startY = event.clientY
    const startHeight = el.getBoundingClientRect().height
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'

    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = startY - moveEvent.clientY
      manualHeight.value = Math.min(
        MAX_DRAG_HEIGHT,
        Math.max(MIN_DRAG_HEIGHT, startHeight + delta),
      )
    }
    const onMouseUp = () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  // 双击手柄：放弃手动高度，把控制权交还自适应。
  function resetHeight() {
    manualHeight.value = null
    void nextTick(measure)
  }

  let observer: ResizeObserver | null = null

  onMounted(() => {
    void nextTick(() => {
      syncLineHeight()
      measure()
      const el = element.value
      if (!el || typeof ResizeObserver === 'undefined') return
      measuredWidth = Math.round(el.getBoundingClientRect().width)
      // 侧边栏可拖宽：容器变窄会让换行数变多，却不触发任何输入事件，必须盯宽度。
      observer = new ResizeObserver(() => {
        const width = Math.round(el.getBoundingClientRect().width)
        if (width === measuredWidth) return
        measuredWidth = width
        // 缩放与字体档位变更也会在这一路显现，顺带重新实测行高。
        syncLineHeight()
        measure()
      })
      observer.observe(el)
    })
  })

  // 回到前台（KeepAlive 复活）时可能从未测过高度，或在隐藏期间被改过宽度。
  onActivated(() => {
    void nextTick(() => {
      syncLineHeight()
      measure()
    })
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
  })

  return { sizeStyle, isManual, beginResize, resetHeight, measure }
}
