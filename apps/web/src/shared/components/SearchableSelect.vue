<script setup lang="ts" generic="V extends string | number">
// 可搜索下拉：主标题 + 次级说明的两行选项、输入即过滤（次级说明也参与匹配）、
// 命中高亮，收起态的触发器同排显示「名称 + 灰色次级说明」（`labelOnly` 可以只留名称）。
//
// 为什么要收成组件：这套写法在关联项目 / 工作树 / 协同团队 / 提示词四个下拉里
// 逐字重复过，而它的每一条都是契约（见 docs/architecture/frontend-ui-system.md
// §五「两行下拉项」「可搜索下拉」两行），漏一条就变成静默降级——
//  - 库的 `filterable` 只比对 `el-option` 的 label，主副文本型选项必须自己接管
//    过滤与高亮，一条查询串同时喂两边，状态由 shared/composables/useSearchableOptions.ts 管；
//  - `fit-input-width` 让浮层用 `width` 而不是库默认的 `min-width`，面板宽不超过
//    触发器；`popper-class="entity-option-popper"` 是两行密度（放开 34px 单行高度、
//    主色软底、右缘勾选）的认领钩子，那三条覆盖在 theme/element-tokens.css；
//  - 选项内容随浮层 `Teleport` 到 body，scoped 与 `:deep()` 都够不到，所以选项侧
//    只用 shared/styles/entity-editor.css 里的全局类 `.entity-option-main / -title /
//    -sub / -tag`（高亮类 `.entity-option-hit` 同表）；触发器的 `#label` 槽不传送到
//    别处，样式留在本组件的 scoped 块里。
//
// 其余属性一律透传给 el-select（`clearable / allow-create / loading / size /
// data-test…`）：本组件是单根组件，attrs 自动落到 el-select 的根节点，属性写法与
// 直接用 el-select 完全一致。多选（`multiple`）不在射程内——需要时另开组件。
//
// 等宽字按语料分两档给：标识符在主标题上（commit hash / 分支名）开 `monoLabel`，
// 标识符在次级说明上（项目路径 / 工作树路径）开 `monoSub`，两者互不牵连。
import { computed } from 'vue'
import { useSearchableOptions, type SelectOption } from '../composables/useSearchableOptions'

const props = withDefaults(
  defineProps<{
    /** 当前值（单选）。 */
    modelValue: V | null | undefined
    /** 全量选项，过滤由组件负责，调用方不要自己先滤一遍。 */
    options: SelectOption<V>[]
    placeholder?: string
    /** 列表为空或过滤无命中时的文案（选项由组件滤掉，库的 noMatch 分支走不到）。 */
    noDataText?: string
    /** 主标题就是标识符（commit hash / 分支名 / 模型 id）时用等宽字。 */
    monoLabel?: boolean
    /** 标识符挂在次级说明上（项目路径 / 工作树路径）时用等宽字。 */
    monoSub?: boolean
    /**
     * 收起态只回显主标题（浮层里仍是两行）。
     * 适合回显位置比窄、而次级说明在「已选中」这件事上没增量信息的场合（如提交
     * 选择器只留 commit id）；默认 false，与浮层同信息量地回显名称 + 路径 / 描述。
     */
    labelOnly?: boolean
  }>(),
  {
    placeholder: '请选择…',
    noDataText: '没有匹配的选项',
    monoLabel: false,
    monoSub: false,
    labelOnly: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: V]
}>()

const search = useSearchableOptions<V>(
  computed<SelectOption<V>[]>(() => props.options),
)

/* el-select 的触发器只把 label 当字符串渲染，而选项本来就是「名称 + 路径 / 描述」
   两行，收起态也要把次级说明带上，所以按当前值把选中的那一项找回来自己画。 */
const selectedOption = computed(() =>
  props.options.find((opt) => opt.value === props.modelValue),
)

// 库里找不到这一项时（allow-create 现建的自由文本、或旧值指向已删除的记录）退回
// 原值字符串，否则触发器会空成一片——原来的 el-select 至少显示得下这个字符串。
const selectedLabel = computed(() => {
  if (selectedOption.value) return selectedOption.value.label
  return props.modelValue === null || props.modelValue === undefined ? '' : String(props.modelValue)
})
const selectedSublabel = computed(() => selectedOption.value?.sublabel ?? '')
// 收起态要不要把次级说明同排带上（`labelOnly` 只影响触发器，浮层里的两行照旧）。
const triggerSublabel = computed(() => (props.labelOnly ? '' : selectedSublabel.value))

// el-select 的 modelValue 是无类型的（库的契约），这里只负责把它收回 V。
function pick(value: unknown) {
  emit('update:modelValue', value as V)
}
</script>

<template>
  <el-select
    :model-value="modelValue"
    filterable
    default-first-option
    fit-input-width
    popper-class="entity-option-popper"
    :placeholder="placeholder"
    :no-data-text="noDataText"
    :filter-method="search.filterMethod"
    @update:model-value="pick"
  >
    <template #label>
      <span v-if="selectedLabel" class="select-label-main" :class="{ 'font-mono': monoLabel }">{{ selectedLabel }}</span>
      <span v-if="triggerSublabel" class="select-label-sub" :class="{ 'font-mono': monoSub }">{{ triggerSublabel }}</span>
    </template>
    <el-option
      v-for="opt in search.visible"
      :key="String(opt.value)"
      :label="opt.label"
      :value="opt.value"
      :disabled="opt.disabled"
    >
      <span class="entity-option-main">
        <span
          class="entity-option-title"
          :class="{ 'font-mono': monoLabel }"
          v-html="search.hit(opt.label)"
        ></span>
        <span
          v-if="opt.sublabel"
          class="entity-option-sub"
          :class="{ 'font-mono': monoSub }"
          v-html="search.hit(opt.sublabel)"
        ></span>
      </span>
      <el-tag
        v-if="opt.tag"
        class="entity-option-tag"
        :class="opt.kind ? ['entity-chip', `entity-chip--${opt.kind}`] : 'entity-chip'"
        effect="light"
        disable-transitions
      >{{ opt.tag }}</el-tag>
    </el-option>
  </el-select>
</template>

<style scoped>
/* 触发器里的名称 + 次级说明（同排一行，截断交给库的 ellipsis 与 is-transparent）：
   与选项里的两行同一套字号与色阶，只是收起来的时候不上行。 */
.select-label-main {
  font-weight: 500;
}

.select-label-sub {
  margin-left: 0.5rem;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
