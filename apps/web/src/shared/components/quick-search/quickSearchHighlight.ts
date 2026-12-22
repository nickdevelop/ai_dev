// Query highlighting for the quick search results. escapeHtml/highlightMatch
// 是平台共享实现（shared/textHighlight.ts），这里只 re-export 并补上文件搜索
// 专用的摘要裁剪；高亮类名沿用默认的 `.qs-hit`（结果卡在自己的 scoped 样式里
// 用 `:deep(.qs-hit)` 上色）。

export { escapeHtml, highlightMatch } from '../../textHighlight'

// clipAroundQuery 以命中位置为中心截取一段摘要：命中点前后各保留 radius 个
// 字符，两端被裁时补省略号；无查询或未命中时从头截取，避免长行撞爆结果行。
export function clipAroundQuery(content: string, query: string, radius = 40): string {
  const text = content.trim()
  const span = Math.max(1, radius) * 2
  const q = query.trim().toLowerCase()
  const idx = q ? text.toLowerCase().indexOf(q) : -1
  if (idx < 0) {
    return text.length <= span ? text : `${text.slice(0, span)}…`
  }
  const start = Math.max(0, idx - radius)
  const end = Math.min(text.length, idx + q.length + radius)
  let out = text.slice(start, end)
  if (start > 0) out = `…${out}`
  if (end < text.length) out = `${out}…`
  return out
}
