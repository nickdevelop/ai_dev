// 查询命中高亮（平台级共享）：任何「输入关键词 → 列表回显命中片段」的界面都用这里，
// 不再各自实现一份正则转义。
//
// 顺序是安全边界：先对整段文本做 HTML 转义，再往转义后的文本里插高亮 span，
// 因此 v-html 的输出永远不可能携带来自工作区文件名、项目路径或提示词描述的
// 标记（见 quick-search 的同名单测）。

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]!))
}

// highlightMatch 把每一次大小写不敏感的命中包进一个 `<span class="<cls>">`。
// 查询串先做正则转义，所以 `(`、`.` 这类字符按字面量匹配，不会炸成非法正则。
//
// cls 由调用方给：搜索结果面板用 `.qs-hit`（组件内 scoped 样式），
// 下拉浮层用 `.entity-option-hit`（popper 被 Teleport 到 body，scoped 样式够不着，
// 见 shared/styles/entity-editor.css）。
export function highlightMatch(text: string, query: string, cls = 'qs-hit'): string {
  const safe = escapeHtml(text)
  const q = query.trim()
  if (!q) return safe
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return safe.replace(
    new RegExp(`(${escaped})`, 'gi'),
    `<span class="${cls}">$1</span>`,
  )
}
