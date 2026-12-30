import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  createSkill as apiCreateSkill,
  createSkillDir as apiCreateSkillDir,
  deleteSkill as apiDeleteSkill,
  deleteSkillNode as apiDeleteSkillNode,
  getSkillsWorkspace,
  getSkillTree,
  listSkills,
  readSkillFile,
  renameSkillNode as apiRenameSkillNode,
  saveSkillFile as apiSaveSkillFile,
  toggleSkill as apiToggleSkill,
  type CreateSkillBody,
  type SkillFileDetail,
  type SkillSummary,
  type SkillsWorkspaceInfo,
  type SkillTreeNode,
} from '../api/skills'

export const useSkillsStore = defineStore('skills', () => {
  const skills = ref<SkillSummary[]>([])
  const enabledDir = ref('~/.agents/skills')
  const disabledDir = ref('~/.agents/skills-disabled')
  const loading = ref(false)
  const workspace = ref<SkillsWorkspaceInfo | null>(null)
  const aiDrawerOpen = ref(false)
  const pendingAssistantDraft = ref<string | null>(null)

  const activeSkill = ref<SkillSummary | null>(null)
  const treeNodes = ref<SkillTreeNode[]>([])
  const treeLoading = ref(false)

  const activeFile = ref<SkillFileDetail | null>(null)
  const fileLoading = ref(false)
  const fileSaving = ref(false)
  const editorContent = ref('')

  const isDirty = computed(() => {
    if (!activeFile.value || !activeFile.value.isText) return false
    return editorContent.value !== activeFile.value.content
  })

  async function loadWorkspace(): Promise<SkillsWorkspaceInfo> {
    const info = await getSkillsWorkspace()
    workspace.value = info
    return info
  }

  function setAiDrawerOpen(open: boolean): void {
    aiDrawerOpen.value = open
  }

  function openAssistantWithDraft(draft?: string): void {
    if (draft !== undefined) {
      pendingAssistantDraft.value = draft
    }
    aiDrawerOpen.value = true
  }

  function consumePendingAssistantDraft(): string | null {
    const value = pendingAssistantDraft.value
    pendingAssistantDraft.value = null
    return value
  }

  async function refreshSilent(): Promise<void> {
    try {
      const res = await listSkills()
      skills.value = res.skills
      enabledDir.value = res.enabledDir
      disabledDir.value = res.disabledDir
      if (activeSkill.value) {
        const refreshed = res.skills.find((s) => s.id === activeSkill.value?.id)
        if (refreshed) activeSkill.value = refreshed
        const treeRes = await getSkillTree(activeSkill.value.id)
        activeSkill.value = treeRes.skill
        treeNodes.value = treeRes.nodes
        if (activeFile.value && !isDirty.value) {
          const fileRes = await readSkillFile(activeSkill.value.id, activeFile.value.path)
          activeFile.value = fileRes
          editorContent.value = fileRes.content
        }
      }
    } catch {
      // ignore background refresh failures
    }
  }

  async function loadSkills(): Promise<void> {
    loading.value = true
    try {
      const res = await listSkills()
      skills.value = res.skills
      enabledDir.value = res.enabledDir
      disabledDir.value = res.disabledDir
      if (activeSkill.value) {
        const refreshed = res.skills.find((s) => s.id === activeSkill.value?.id)
        if (refreshed) activeSkill.value = refreshed
      }
    } finally {
      loading.value = false
    }
  }

  async function createSkill(body: CreateSkillBody): Promise<SkillSummary> {
    const created = await apiCreateSkill(body)
    await loadSkills()
    return created
  }

  async function toggleSkill(id: string, enabled: boolean): Promise<SkillSummary> {
    const updated = await apiToggleSkill(id, enabled)
    const idx = skills.value.findIndex((s) => s.id === id)
    if (idx !== -1) skills.value[idx] = updated
    if (activeSkill.value?.id === id) activeSkill.value = updated
    return updated
  }

  async function deleteSkill(id: string): Promise<{ deleted: boolean; wasSymlink: boolean }> {
    const res = await apiDeleteSkill(id)
    skills.value = skills.value.filter((s) => s.id !== id)
    if (activeSkill.value?.id === id) {
      activeSkill.value = null
      treeNodes.value = []
      activeFile.value = null
      editorContent.value = ''
    }
    return res
  }

  async function openSkill(id: string): Promise<void> {
    treeLoading.value = true
    try {
      const res = await getSkillTree(id)
      activeSkill.value = res.skill
      treeNodes.value = res.nodes
      const entry = findInitialFile(res.nodes, res.skill.entryFile)
      if (entry) {
        await openFile(id, entry)
      } else {
        activeFile.value = null
        editorContent.value = ''
      }
    } finally {
      treeLoading.value = false
    }
  }

  async function refreshTree(id: string): Promise<void> {
    treeLoading.value = true
    try {
      const res = await getSkillTree(id)
      activeSkill.value = res.skill
      treeNodes.value = res.nodes
    } finally {
      treeLoading.value = false
    }
  }

  async function openFile(id: string, path: string): Promise<void> {
    fileLoading.value = true
    try {
      const detail = await readSkillFile(id, path)
      activeFile.value = detail
      editorContent.value = detail.content
    } finally {
      fileLoading.value = false
    }
  }

  async function saveCurrentFile(contentOverride?: string): Promise<SkillFileDetail | null> {
    if (!activeSkill.value || !activeFile.value || !activeFile.value.isText) return null
    const nextContent = contentOverride !== undefined ? contentOverride : editorContent.value
    fileSaving.value = true
    try {
      const saved = await apiSaveSkillFile(activeSkill.value.id, {
        path: activeFile.value.path,
        content: nextContent,
      })
      activeFile.value = saved
      editorContent.value = saved.content
      // Refresh skill metadata in case SKILL.md frontmatter changed
      if (saved.path === activeSkill.value.entryFile) {
        await refreshTree(activeSkill.value.id)
      }
      return saved
    } finally {
      fileSaving.value = false
    }
  }

  async function createFile(id: string, path: string, content = ''): Promise<SkillFileDetail> {
    const saved = await apiSaveSkillFile(id, { path, content, createOnly: true })
    await refreshTree(id)
    activeFile.value = saved
    editorContent.value = saved.content
    return saved
  }

  async function createDir(id: string, path: string): Promise<SkillTreeNode> {
    const node = await apiCreateSkillDir(id, path)
    await refreshTree(id)
    return node
  }

  async function renameNode(id: string, oldPath: string, newName: string) {
    const res = await apiRenameSkillNode(id, { oldPath, newName })
    await refreshTree(id)
    if (activeFile.value) {
      if (activeFile.value.path === res.oldPath) {
        await openFile(id, res.newPath)
      } else if (res.type === 'folder' && activeFile.value.path.startsWith(`${res.oldPath}/`)) {
        const nextPath = `${res.newPath}${activeFile.value.path.slice(res.oldPath.length)}`
        await openFile(id, nextPath)
      }
    }
    return res
  }

  async function deleteNode(id: string, path: string): Promise<void> {
    await apiDeleteSkillNode(id, path)
    await refreshTree(id)
    if (
      activeFile.value &&
      (activeFile.value.path === path || activeFile.value.path.startsWith(`${path}/`))
    ) {
      activeFile.value = null
      editorContent.value = ''
    }
  }

  function clearActive(): void {
    activeSkill.value = null
    treeNodes.value = []
    activeFile.value = null
    editorContent.value = ''
  }

  return {
    skills,
    enabledDir,
    disabledDir,
    loading,
    workspace,
    aiDrawerOpen,
    pendingAssistantDraft,
    activeSkill,
    treeNodes,
    treeLoading,
    activeFile,
    fileLoading,
    fileSaving,
    editorContent,
    isDirty,
    loadWorkspace,
    setAiDrawerOpen,
    openAssistantWithDraft,
    consumePendingAssistantDraft,
    refreshSilent,
    loadSkills,
    createSkill,
    toggleSkill,
    deleteSkill,
    openSkill,
    refreshTree,
    openFile,
    saveCurrentFile,
    createFile,
    createDir,
    renameNode,
    deleteNode,
    clearActive,
  }
})

function findInitialFile(nodes: SkillTreeNode[], preferred: string): string | null {
  const flat: SkillTreeNode[] = []
  const visit = (list: SkillTreeNode[]) => {
    for (const n of list) {
      if (n.type === 'file') flat.push(n)
      if (n.children) visit(n.children)
    }
  }
  visit(nodes)
  const exact = flat.find((f) => f.path === preferred || f.name === preferred)
  if (exact) return exact.path
  const firstText = flat.find((f) => f.isText !== false)
  return firstText?.path ?? flat[0]?.path ?? null
}
