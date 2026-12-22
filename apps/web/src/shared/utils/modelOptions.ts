// 模型选择下拉（SearchableSelect）的同一份选项目录：主标题是模型名（无名退回模型
// id），次级说明是归属（服务名 / 提供方），两行都参与输入即过滤与命中高亮。
//
// 为什么收成一处：组织中心五个模型下拉（助手默认运行大模型 / 员工运行模型 / 团队调度
// 大脑模型 / 渠道模型覆盖 / 渠道抽屉的跟随模型）此前各写一遍 `services × models` 的
// 展开，标题拼法还不一致——有的把服务名拼进主标题、有的把模型 id 拼进主标题、有的
// 干脆没有第二行。文案与筛选条件在这里定一次，五处只会一致。
//
// 这里只是纯函数（不碰 store），调用方自己 `computed(() => …(modelsStore.services))`。
import type { ModelDto, ServiceDto } from '../../api/models'
import type { SelectOption } from '../composables/useSearchableOptions'

/** 参与 LLM 模型下拉的模型：可用、类型为 llm 且支持文本（`usable` 已含「所属服务已启用」，
 *  见 internal/app/modelconfig/service.go 的 `Usable: service.Enabled && model.Enabled`）。 */
export function isUsableTextModel(model: ModelDto): boolean {
  return model.usable && (model.modelType ?? 'llm') === 'llm' && model.supportsText
}

/** 参与 Embedding 模型下拉的模型：可用且类型为 embedding。 */
export function isUsableEmbeddingModel(model: ModelDto): boolean {
  return model.usable && model.modelType === 'embedding'
}

/**
 * 一条模型在下拉里的两行文案。
 *
 * @param value 这一项的取值（各页存的字段不同：模型记录主键 `id` 或模型 id 字符串）
 * @param model 模型本体（取 `name` / `modelId`）
 * @param owner 次级说明：来自服务配置传服务名，来自引擎目录传 provider
 */
export function modelSelectOption<V>(
  value: V,
  model: Pick<ModelDto, 'name' | 'modelId'>,
  owner: string,
): SelectOption<V> {
  return { value, label: model.name || model.modelId, sublabel: owner }
}

/** 展开服务目录成模型选项，取值由 `pickValue` 决定（主键或模型 id 字符串）。 */
export function modelSelectOptions<V>(
  services: ServiceDto[] | undefined | null,
  pickValue: (model: ModelDto, service: ServiceDto) => V,
  predicate: (model: ModelDto) => boolean = isUsableTextModel,
): SelectOption<V>[] {
  const options: SelectOption<V>[] = []
  for (const service of services ?? []) {
    for (const model of service.models ?? []) {
      if (!predicate(model)) continue
      options.push(modelSelectOption(pickValue(model, service), model, service.name))
    }
  }
  return options
}

/** 按模型记录主键（`ModelDto.id`）取值——`assistant.defaultModelId` / `channel.modelId`。 */
export function modelOptionsById(
  services: ServiceDto[] | undefined | null,
): SelectOption<number>[] {
  return modelSelectOptions(services, (model) => model.id)
}

/** 按模型 id 字符串取值——`employee.model` / `team.orchestratorModel`。 */
export function modelOptionsByModelId(
  services: ServiceDto[] | undefined | null,
): SelectOption<string>[] {
  return modelSelectOptions(services, (model) => model.modelId)
}

/** Embedding 模型按记录主键（`ModelDto.id`）取值——供后续记忆与知识库绑定。 */
export function embeddingModelOptionsById(
  services: ServiceDto[] | undefined | null,
): SelectOption<number>[] {
  return modelSelectOptions(services, (model) => model.id, isUsableEmbeddingModel)
}

/** Embedding 模型按模型 id 字符串取值。 */
export function embeddingModelOptionsByModelId(
  services: ServiceDto[] | undefined | null,
): SelectOption<string>[] {
  return modelSelectOptions(services, (model) => model.modelId, isUsableEmbeddingModel)
}
