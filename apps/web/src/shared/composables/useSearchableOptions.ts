// 可搜索下拉的检索契约（搜索结果面板同款）。
//
// 为什么不用 el-select 的默认过滤：库的 `filterable` 只拿 `el-option` 的 label 做
// 包含匹配，而这里的可检索信息大半在次级说明上（项目路径、工作树路径、团队的中枢
// 模型、提示词描述）；并且库不做命中高亮。所以用 `:filter-method` 把关键词接回来，
// 由这里同时负责「过滤」与「高亮」，两件事共用同一个查询串，不会出现列表已过滤、
// 高亮还按旧词渲染的错位。
//
// 关键词的生命周期交给 el-select：它关闭浮层时清空内部输入，再打开时以空串回调
// `filter-method`（element-plus/es/components/select/src/useSelect.mjs 的
// watch(expanded) → handleQueryChange），因此重开面板天然回到全量。

import { computed, reactive, ref, type Ref } from 'vue'
import { highlightMatch } from '../textHighlight'

/** 一个下拉项：主标题 + 次级说明 + 可选的分类 chip。 */
export interface SelectOption<V = string | number> {
  value: V
  label: string
  /** 主标题右侧的次级说明（路径、描述、模型名）。 */
  sublabel?: string
  /** 分类 chip 的文案；分类色由 kind 决定，见 shared/styles/entity-chip.css。 */
  tag?: string
  /** 分类枚举值（role / flow …），决定 chip 落在哪一档色相。 */
  kind?: string
  disabled?: boolean
}

export interface SearchableOptions<V> {
  /** 喂给 `el-option` 的当前可见列表。 */
  visible: SelectOption<V>[]
  /** 绑到 `el-select` 的 `:filter-method`。 */
  filterMethod: (query: string) => void
  /** 把一段文本渲染成带命中高亮的 HTML（已转义，可直接 v-html）。 */
  hit: (text?: string) => string
}

const HIT_CLASS = 'entity-option-hit'

/**
 * @param source 全量选项（响应式）。返回值是 `reactive` 包装，模板里可以直接
 * `search.visible` / `search.hit(...)`，不必关心内部的 ref 拆包。
 */
export function useSearchableOptions<V = string | number>(
  source: Ref<SelectOption<V>[]> | { value: SelectOption<V>[] },
): SearchableOptions<V> {
  const query = ref('')

  const visible = computed<SelectOption<V>[]>(() => {
    const q = query.value.trim().toLowerCase()
    if (!q) return source.value
    return source.value.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel ?? '').toLowerCase().includes(q) ||
        (opt.tag ?? '').toLowerCase().includes(q),
    )
  })

  // `reactive` 负责拆包：模板里 `search.visible` 直接就是数组，不必再 .value。
  return reactive({
    visible,
    filterMethod: (next: string) => {
      query.value = next
    },
    hit: (text?: string) => highlightMatch(text ?? '', query.value, HIT_CLASS),
  })
}
