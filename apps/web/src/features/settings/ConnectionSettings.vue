<script setup lang="ts">
// Connection settings: manage the local built-in backend and remote server
// connections for concurrent multi-connection desktop sessions.
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { ArrowDown, Connection, Link, Monitor, Plus } from '@element-plus/icons-vue'
import {
  useDesktopConnection,
  type ServerConnection,
  type TestConnectionResult,
} from '../../shared/desktop'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'

const props = withDefaults(
  defineProps<{
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
  },
)

const {
  isDesktop,
  status,
  connections,
  openConnectionIds,
  shortcutConnectionId,
  runtimes,
  openTarget,
  closeTarget,
  setShortcutTarget,
  save,
  remove,
  test,
} = useDesktopConnection()

const isOperating = ref(false)

// ---------------------------------------------------------------- roster ----
const localAddress = computed(() =>
  status.value?.localService.running && status.value.localService.port
    ? `本地内置单机服务 (127.0.0.1:${status.value.localService.port})`
    : '本地内置单机服务 (按需启动 / 动态端口)',
)

function isOpened(id: string): boolean {
  return openConnectionIds.value.includes(id)
}

function canClose(id: string): boolean {
  if (!isOpened(id)) return false
  return !(openConnectionIds.value.length <= 1 && id === 'local')
}

function stateTag(conn: ServerConnection): { type: 'primary' | 'success' | 'info'; text: string } | null {
  if (conn.id === status.value?.activeConnectionId) {
    return { type: 'primary', text: '当前聚焦' }
  }
  if (isOpened(conn.id)) {
    const rt = runtimes.value[conn.id]
    if (rt?.loaded) {
      const running = rt.runningSessions || 0
      return {
        type: 'success',
        text: running > 0 ? `后台运行中 (${running})` : '后台运行中',
      }
    }
    return { type: 'info', text: '已打开（待加载）' }
  }
  return null
}

// ------------------------------------------------------------------ form ----
const formVisible = ref(false)
const formRef = ref<FormInstance>()
const saving = ref(false)
const isTesting = ref(false)
const testResult = ref<TestConnectionResult | null>(null)
const form = reactive({
  id: '' as string | undefined,
  name: '',
  url: '',
  token: '',
  allowInsecureTls: false,
})

const isEditing = computed(() => !!form.id)

const rules: FormRules = {
  name: [{ required: true, message: '请输入服务器名称', trigger: 'blur' }],
  url: [
    { required: true, message: '请输入服务地址', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (!value || /^https?:\/\//.test(value.trim())) callback()
        else callback(new Error('请以 http:// 或 https:// 开头'))
      },
      trigger: 'blur',
    },
  ],
}

function openCreateForm() {
  form.id = undefined
  form.name = ''
  form.url = 'http://'
  form.token = ''
  form.allowInsecureTls = false
  testResult.value = null
  formVisible.value = true
}

function openEditForm(conn: ServerConnection) {
  form.id = conn.id
  form.name = conn.name
  form.url = conn.url || ''
  form.token = ''
  form.allowInsecureTls = Boolean(conn.allowInsecureTls)
  testResult.value = null
  formVisible.value = true
}

async function runTestConnection() {
  if (!/^https?:\/\//.test(form.url.trim())) {
    ElMessage.warning('请输入合法的 HTTP/HTTPS 服务器地址')
    return
  }
  isTesting.value = true
  testResult.value = null
  try {
    testResult.value = await test(form.url.trim(), form.token.trim() || undefined, form.allowInsecureTls)
  } catch (err: any) {
    testResult.value = { ok: false, message: err?.message || '连接失败' }
  } finally {
    isTesting.value = false
  }
}

async function submit() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  try {
    await save({
      id: form.id,
      name: form.name.trim(),
      type: 'remote',
      url: form.url.trim(),
      token: form.token.trim() || undefined,
      allowInsecureTls: form.url.trim().startsWith('https://') ? form.allowInsecureTls : false,
    })
    ElMessage.success(isEditing.value ? '已更新远程服务连接' : '已添加远程服务连接')
    formVisible.value = false
  } catch (err: any) {
    ElMessage.error(err?.message || '保存失败')
  } finally {
    saving.value = false
  }
}

// ---------------------------------------------------------------- actions ---
async function removeConnection(conn: ServerConnection) {
  try {
    await ElMessageBox.confirm(conn.url || '', `确定要删除连接「${conn.name}」吗？`, {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonType: 'danger',
    })
  } catch {
    return
  }
  try {
    const ok = await remove(conn.id)
    if (ok === false) {
      ElMessage.error('删除远程连接失败')
      return
    }
    ElMessage.success(`已删除连接「${conn.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '删除远程连接失败')
  }
}

async function handleOpen(conn: ServerConnection) {
  if (conn.id === status.value?.activeConnectionId || isOperating.value) return
  isOperating.value = true
  try {
    await openTarget(conn.id)
  } catch (err: any) {
    ElMessage.error(err?.message || '打开后端连接失败')
  } finally {
    isOperating.value = false
  }
}

async function handleClose(conn: ServerConnection) {
  if (!canClose(conn.id) || isOperating.value) return
  isOperating.value = true
  try {
    await closeTarget(conn.id)
    ElMessage.success(`已断开连接「${conn.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '断开后端连接失败')
  } finally {
    isOperating.value = false
  }
}

async function handleSetShortcut(conn: ServerConnection) {
  if (conn.id === shortcutConnectionId.value || isOperating.value) return
  isOperating.value = true
  try {
    await setShortcutTarget(conn.id)
    ElMessage.success(`已将「${conn.name}」设为快捷默认连接`)
  } catch (err: any) {
    ElMessage.error(err?.message || '设置快捷默认连接失败')
  } finally {
    isOperating.value = false
  }
}
async function handleConnectionMoreCommand(cmd: string, conn: ServerConnection) {
  if (cmd === 'disconnect') {
    await handleClose(conn)
  } else if (cmd === 'shortcut') {
    await handleSetShortcut(conn)
  } else if (cmd === 'edit') {
    openEditForm(conn)
  } else if (cmd === 'delete') {
    await removeConnection(conn)
  }
}
</script>

<template>
  <section class="connection-settings" aria-label="服务连接设置">
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">服务连接</h1>
        </div>
        <p class="page-subtitle">
          管理桌面端并行的本地内置引擎与远程团队服务器连接，支持多服务同时运行与快捷默认绑定
        </p>
      </div>
    </header>
    <div class="page-scroll-body">

      <!-- Web browser environment callout: an explanation, not a failure, so it
           stays inline rather than becoming a toast. -->
      <el-alert
        v-if="!isDesktop"
        type="info"
        :closable="false"
        show-icon
        title="当前处于 Web 浏览器直连模式"
        description="您当前正直接访问宿主 Web 服务。如需同时连接本地内置单机引擎与多台远程团队服务器，请使用桌面客户端运行本平台。"
        data-test="web-mode-notice"
      />

      <section
        v-else
        v-loading="isOperating"
        class="surface-card"
        :element-loading-text="'正在操作目标后端，请稍候…'"
        aria-labelledby="connection-list-title"
      >
        <header class="surface-card-head">
          <div>
            <h2 id="connection-list-title" class="surface-card-title">可用后端连接</h2>
            <p class="surface-card-desc">
              桌面端支持管理本地与多个远程服务，仅展示当前激活连接内容（无顶部标签栏）；切换到其他连接时本地服务保持后台运行，仅手动点击「断开」才会关闭。
            </p>
          </div>
          <el-button
            type="primary"
            :icon="Plus"
            class="shrink-0"
            data-test="btn-create-connection"
            @click="openCreateForm"
          >
            添加远程服务
          </el-button>
        </header>

        <el-table :data="connections" row-key="id" data-test="connection-table">
          <el-table-column label="服务与地址" min-width="260" show-overflow-tooltip>
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-2 min-w-0">
                  <el-icon class="conn-glyph" :size="14">
                    <component :is="row.type === 'local' ? Monitor : Link" />
                  </el-icon>
                  <span class="font-medium truncate">{{ row.name }}</span>
                  <el-tag
                    v-if="row.id === shortcutConnectionId"
                    type="warning"
                    disable-transitions
                    :data-test="`tag-shortcut-${row.id}`"
                  >
                    快捷默认
                  </el-tag>
                </div>
                <span v-if="row.type === 'local'" class="cell-sub">{{ localAddress }}</span>
                <code v-else class="cell-sub font-mono">{{ row.url }}</code>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="形态" width="72">
            <template #default="{ row }">
              <el-tag class="entity-chip" :class="`entity-chip--${row.type}`" disable-transitions>
                {{ row.type === 'local' ? '本地' : '远程' }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="128">
            <template #default="{ row }">
              <el-tag
                v-if="stateTag(row as ServerConnection)"
                :type="stateTag(row as ServerConnection)!.type"
                disable-transitions
              >
                {{ stateTag(row as ServerConnection)!.text }}
              </el-tag>
              <span v-else class="text-platform-text-muted">未打开</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="160" align="right" fixed="right">
            <template #default="{ row }">
              <div class="inline-flex items-center">
                <el-button
                  v-if="!isOpened(row.id)"
                  link
                  type="primary"
                  size="small"
                  :disabled="isOperating"
                  :data-test="`btn-open-${row.id}`"
                  @click="handleOpen(row as ServerConnection)"
                >
                  打开
                </el-button>
                <el-button
                  v-else-if="row.id !== status?.activeConnectionId"
                  link
                  type="primary"
                  size="small"
                  :disabled="isOperating"
                  :data-test="`btn-connect-${row.id}`"
                  @click="handleOpen(row as ServerConnection)"
                >
                  切换
                </el-button>
                <el-button
                  v-if="row.type === 'remote'"
                  link
                  type="primary"
                  size="small"
                  :disabled="isOperating"
                  :data-test="`btn-edit-connection-${row.id}`"
                  @click="openEditForm(row as ServerConnection)"
                >
                  编辑
                </el-button>
                <el-button
                  v-else-if="canClose(row.id)"
                  link
                  type="warning"
                  size="small"
                  :disabled="isOperating"
                  :data-test="`btn-close-${row.id}`"
                  @click="handleClose(row as ServerConnection)"
                >
                  断开
                </el-button>
                <el-dropdown
                  v-if="row.id !== shortcutConnectionId || row.type === 'remote' || (row.type === 'remote' && canClose(row.id))"
                  trigger="click"
                  @command="(cmd: string) => handleConnectionMoreCommand(cmd, row as ServerConnection)"
                >
                  <el-button link size="small" :disabled="isOperating" aria-label="更多操作">
                    更多<el-icon><ArrowDown /></el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item
                        v-if="row.type === 'remote' && canClose(row.id)"
                        command="disconnect"
                        :data-test="`btn-close-${row.id}`"
                      >
                        断开
                      </el-dropdown-item>
                      <el-dropdown-item
                        v-if="row.id !== shortcutConnectionId"
                        command="shortcut"
                        :data-test="`btn-shortcut-${row.id}`"
                      >
                        设为快捷默认
                      </el-dropdown-item>
                      <el-dropdown-item
                        v-if="row.type === 'remote'"
                        command="delete"
                        divided
                        :data-test="`btn-delete-connection-${row.id}`"
                      >
                        删除
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>

          <template #empty>
            <ListEmptyState
              state="empty"
              :icon="Connection"
              title="尚未登记任何后端连接"
              hint="桌面端默认包含本地内置单机服务；添加远程团队服务器后即可并行连接多个服务环境。"
            >
              <el-button type="primary" :icon="Plus" @click="openCreateForm">添加远程服务</el-button>
            </ListEmptyState>
          </template>
        </el-table>
      </section>

      <EntityFormDialog
        v-if="formVisible"
        :title="isEditing ? '编辑远程服务器' : '添加远程服务器'"
        subtitle="配置远程 dev_platform 服务端点地址与安全访问凭据"
        :saving="saving"
        :width="640"
        save-test="btn-save-connection"
        data-test="connection-edit-dialog"
        @save="submit"
        @cancel="formVisible = false"
      >
        <template #head-extra>
          <el-button
            :loading="isTesting"
            :icon="Connection"
            data-test="btn-test-connection"
            @click="runTestConnection"
          >
            测试连通性
          </el-button>
        </template>

        <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent="submit">
          <section class="entity-form-section">
            <el-form-item label="服务器名称" prop="name">
              <el-input
                v-model="form.name"
                maxlength="40"
                placeholder="例如：开发测试服 / 团队工作站"
                data-test="input-connection-name"
              />
            </el-form-item>

            <el-form-item label="服务地址（URL）" prop="url">
              <el-input
                v-model="form.url"
                placeholder="http://192.168.1.100:8080"
                data-test="input-connection-url"
                @change="testResult = null"
              />
            </el-form-item>

            <el-form-item label="访问密码 / 凭据">
              <div class="w-full space-y-1">
                <el-input
                  v-model="form.token"
                  type="password"
                  show-password
                  placeholder="留空则保持原凭据或免密"
                  data-test="input-connection-token"
                />
                <p class="entity-field-hint">可选。保存后由系统加密存储，不会明文回显。</p>
              </div>
            </el-form-item>

            <el-form-item v-if="form.url.trim().startsWith('https://')" label="TLS 证书校验">
              <div class="w-full space-y-1">
                <div class="inset-switch-row">
                  <span>允许自签名 HTTPS 证书</span>
                  <el-switch
                    v-model="form.allowInsecureTls"
                    data-test="switch-allow-insecure-tls"
                  />
                </div>
                <p class="entity-field-hint">默认严格校验远程 HTTPS 证书；仅内网自签环境需显式开启。</p>
              </div>
            </el-form-item>

            <!-- The result of 测试连通性 is a verdict about the address, so it
                 reads as an inline alert rather than a toast that fades away. -->
            <el-alert
              v-if="testResult"
              :type="testResult.ok ? 'success' : 'error'"
              :closable="false"
              show-icon
              :title="testResult.ok
                ? `连接成功${testResult.latencyMs !== undefined ? `（${testResult.latencyMs}ms）` : ''}`
                : '连接失败'"
              :description="testResult.message || ''"
              data-test="connection-test-result"
            />
          </section>
        </el-form>
      </EntityFormDialog>
    </div>
  </section>
</template>

<style scoped>
/* The shell hands this slot over; the page owns the full-bleed header and the
   L0 canvas underneath it. */
.connection-settings {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

/* 部署形态的图标只说「本地还是远程」，不带状态色——状态由「状态」列负责。 */
.conn-glyph {
  flex: none;
  color: var(--color-text-muted);
}

.cell-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cell-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.path-code {
  padding: 1px 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
  color: var(--color-text);
}
</style>
