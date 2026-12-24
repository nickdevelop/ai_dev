import { defineStore } from 'pinia'
import {
  createKnowledgeBase,
  createKnowledgeDir,
  deleteKnowledgeBase,
  deleteKnowledgeNode,
  deleteKnowledgeSuggestion,
  getKnowledgeTree,
  getKnowledgeWorkspace,
  listKnowledgeBases,
  listKnowledgeSuggestions,
  moveKnowledgeNode,
  readKnowledgeDoc,
  renameKnowledgeNode,
  saveKnowledgeDoc,
  updateKnowledgeBase,
  type CreateKnowledgeBaseBody,
  type KnowledgeBase,
  type KnowledgeDocDetail,
  type KnowledgeDocSuggestion,
  type KnowledgeTreeNode,
  type KnowledgeWorkspaceInfo,
  type MoveKnowledgeNodeBody,
  type RenameKnowledgeNodeBody,
  type UpdateKnowledgeBaseBody,
} from '../api/knowledge'

export type DocViewMode = 'preview' | 'source'

function findFirstFile(nodes: KnowledgeTreeNode[]): string | null {
  for (const node of nodes) {
    if (node.type === 'file') return node.path
    if (node.children?.length) {
      const nested = findFirstFile(node.children)
      if (nested) return nested
    }
  }
  return null
}

function collectFolderPaths(nodes: KnowledgeTreeNode[]): string[] {
  const paths: string[] = []
  for (const node of nodes) {
    if (node.type === 'folder') {
      paths.push(node.path)
      if (node.children?.length) {
        paths.push(...collectFolderPaths(node.children))
      }
    }
  }
  return paths
}

function treeContainsFile(nodes: KnowledgeTreeNode[], targetPath: string): boolean {
  for (const node of nodes) {
    if (node.type === 'file' && node.path === targetPath) return true
    if (node.type === 'folder' && node.children?.length && treeContainsFile(node.children, targetPath)) {
      return true
    }
  }
  return false
}

export const useKnowledgeStore = defineStore('knowledge', {
  state: () => ({
    workspace: null as KnowledgeWorkspaceInfo | null,
    bases: [] as KnowledgeBase[],
    basesLoaded: false,
    basesLoading: false,
    activeKbSlug: 'inbox',
    trees: {} as Record<string, KnowledgeTreeNode[]>,
    treeLoading: false,
    activeDocPath: null as string | null,
    activeDoc: null as KnowledgeDocDetail | null,
    docLoading: false,
    savingDoc: false,
    saveError: '',
    draftContent: '',
    viewMode: 'preview' as DocViewMode,
    aiDrawerOpen: false,
    pendingOrganizerDraft: null as string | null,
    activeSuggestions: [] as KnowledgeDocSuggestion[],
    suggestionsLoading: false,
    expandedFolders: {} as Record<string, boolean>,
    kbSearch: '',
    treeFilter: '',
  }),

  getters: {
    activeBase(state): KnowledgeBase | null {
      return state.bases.find((b) => b.slug === state.activeKbSlug) ?? state.bases[0] ?? null
    },
    activeTree(state): KnowledgeTreeNode[] {
      return state.trees[state.activeKbSlug] ?? []
    },
    isDirty(state): boolean {
      if (!state.activeDoc) return false
      return state.draftContent !== state.activeDoc.content
    },
    currentContent(state): string {
      if (!state.activeDoc) return ''
      return state.draftContent
    },
  },

  actions: {
    async loadWorkspace(): Promise<KnowledgeWorkspaceInfo> {
      const info = await getKnowledgeWorkspace()
      this.workspace = info
      return info
    },

    async loadBases(): Promise<KnowledgeBase[]> {
      this.basesLoading = true
      try {
        const res = await listKnowledgeBases()
        this.bases = res.bases ?? []
        this.basesLoaded = true
        if (this.bases.length > 0 && !this.bases.some((b) => b.slug === this.activeKbSlug)) {
          this.activeKbSlug = this.bases[0].slug
        }
        return this.bases
      } finally {
        this.basesLoading = false
      }
    },

    async initialize(): Promise<void> {
      await Promise.all([
        this.workspace ? Promise.resolve(this.workspace) : this.loadWorkspace(),
        this.loadBases(),
      ])
    },

    async loadTree(slug: string, options?: { selectFirstIfEmpty?: boolean }): Promise<KnowledgeTreeNode[]> {
      this.treeLoading = true
      try {
        const res = await getKnowledgeTree(slug)
        const nodes = res.nodes ?? []
        this.trees = { ...this.trees, [slug]: nodes }
        // Update live doc count on matching base
        this.bases = this.bases.map((b) => (b.slug === slug ? { ...b, docCount: res.docCount } : b))
        // Default expand top-level folders on first load
        const hasExpanded = Object.keys(this.expandedFolders).some((k) => k.startsWith(`${slug}:`))
        if (!hasExpanded) {
          const next = { ...this.expandedFolders }
          for (const node of nodes) {
            if (node.type === 'folder') {
              next[`${slug}:${node.path}`] = true
            }
          }
          this.expandedFolders = next
        }
        if (slug === this.activeKbSlug) {
          if (this.activeDocPath && !treeContainsFile(nodes, this.activeDocPath)) {
            this.activeDocPath = null
            this.activeDoc = null
            this.draftContent = ''
          }
          if (!this.activeDocPath && options?.selectFirstIfEmpty) {
            const first = findFirstFile(nodes)
            if (first) {
              await this.openDoc(slug, first)
            }
          }
        }
        return nodes
      } finally {
        this.treeLoading = false
      }
    },

    async selectBase(slug: string): Promise<void> {
      this.activeKbSlug = slug
      this.activeDocPath = null
      this.activeDoc = null
      this.draftContent = ''
      this.saveError = ''
      this.treeFilter = ''
      this.activeSuggestions = []
      await this.loadTree(slug, { selectFirstIfEmpty: true })
    },

    async loadSuggestions(slug: string, path: string): Promise<KnowledgeDocSuggestion[]> {
      this.suggestionsLoading = true
      try {
        const res = await listKnowledgeSuggestions(slug, path)
        const list = res.suggestions ?? []
        if (slug === this.activeKbSlug && path === this.activeDocPath) {
          this.activeSuggestions = list
        }
        return list
      } catch {
        if (slug === this.activeKbSlug && path === this.activeDocPath) {
          this.activeSuggestions = []
        }
        return []
      } finally {
        this.suggestionsLoading = false
      }
    },

    async rejectSuggestion(inboxPath: string): Promise<void> {
      await deleteKnowledgeSuggestion(inboxPath)
      this.activeSuggestions = this.activeSuggestions.filter((s) => s.inboxPath !== inboxPath)
      await this.loadBases()
      if (this.trees['inbox']) {
        await this.loadTree('inbox')
      }
    },

    async openDoc(slug: string, path: string): Promise<KnowledgeDocDetail> {
      this.docLoading = true
      this.saveError = ''
      try {
        const doc = await readKnowledgeDoc(slug, path)
        if (slug === this.activeKbSlug) {
          this.activeDocPath = doc.path
          this.activeDoc = doc
          this.draftContent = doc.content
          void this.loadSuggestions(slug, doc.path)
        }
        return doc
      } finally {
        this.docLoading = false
      }
    },

    setDraftContent(content: string) {
      this.draftContent = content
      this.saveError = ''
    },

    async saveCurrentDoc(contentOverride?: string): Promise<KnowledgeDocDetail | null> {
      if (!this.activeDoc) return null
      const slug = this.activeDoc.kbSlug
      const path = this.activeDoc.path
      const content = contentOverride !== undefined ? contentOverride : this.draftContent
      this.savingDoc = true
      this.saveError = ''
      try {
        const saved = await saveKnowledgeDoc(slug, { path, content })
        if (this.activeKbSlug === slug && this.activeDocPath === path) {
          this.activeDoc = saved
          if (this.draftContent === content) {
            this.draftContent = saved.content
          }
        }
        await this.loadTree(slug)
        return saved
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : '保存失败'
        throw err
      } finally {
        this.savingDoc = false
      }
    },

    async createDoc(slug: string, path: string, initialContent?: string): Promise<KnowledgeDocDetail> {
      const baseName = path.split('/').pop()?.replace(/\.md$/i, '') || '新文档'
      const body = initialContent ?? `# ${baseName}\n\n`
      const saved = await saveKnowledgeDoc(slug, { path, content: body, createOnly: true })
      await this.loadBases()
      await this.loadTree(slug)
      this.activeKbSlug = slug
      this.activeDocPath = saved.path
      this.activeDoc = saved
      this.draftContent = saved.content
      this.viewMode = 'source'
      return saved
    },

    async createDir(slug: string, path: string): Promise<void> {
      await createKnowledgeDir(slug, path)
      this.expandedFolders = { ...this.expandedFolders, [`${slug}:${path}`]: true }
      await this.loadTree(slug)
    },

    async createBase(body: CreateKnowledgeBaseBody): Promise<KnowledgeBase> {
      const created = await createKnowledgeBase(body)
      await this.loadBases()
      return created
    },

    async updateBase(slug: string, body: UpdateKnowledgeBaseBody): Promise<KnowledgeBase> {
      const updated = await updateKnowledgeBase(slug, body)
      await this.loadBases()
      return updated
    },

    async deleteBase(slug: string): Promise<void> {
      await deleteKnowledgeBase(slug)
      const nextTrees = { ...this.trees }
      delete nextTrees[slug]
      this.trees = nextTrees
      await this.loadBases()
      if (this.activeKbSlug === slug) {
        await this.selectBase('inbox')
      }
    },

    async renameNode(body: RenameKnowledgeNodeBody): Promise<void> {
      const res = await renameKnowledgeNode(body)
      await this.loadTree(body.kbSlug)
      if (body.kbSlug === this.activeKbSlug && this.activeDocPath === res.oldPath) {
        await this.openDoc(body.kbSlug, res.newPath)
      } else if (
        body.kbSlug === this.activeKbSlug &&
        res.type === 'folder' &&
        this.activeDocPath?.startsWith(`${res.oldPath}/`)
      ) {
        const nextDocPath = `${res.newPath}${this.activeDocPath.slice(res.oldPath.length)}`
        await this.openDoc(body.kbSlug, nextDocPath)
      }
    },

    async moveNode(body: MoveKnowledgeNodeBody): Promise<void> {
      const res = await moveKnowledgeNode(body)
      await this.loadBases()
      await this.loadTree(body.sourceKbSlug)
      if (body.targetKbSlug !== body.sourceKbSlug) {
        await this.loadTree(body.targetKbSlug)
      }
      if (body.sourceKbSlug === this.activeKbSlug && this.activeDocPath === res.sourcePath) {
        this.activeDocPath = null
        this.activeDoc = null
        this.draftContent = ''
        const first = findFirstFile(this.trees[this.activeKbSlug] ?? [])
        if (first) {
          await this.openDoc(this.activeKbSlug, first)
        }
      }
    },

    async deleteNode(slug: string, path: string): Promise<void> {
      await deleteKnowledgeNode(slug, path)
      await this.loadBases()
      await this.loadTree(slug)
      if (
        slug === this.activeKbSlug &&
        (this.activeDocPath === path || this.activeDocPath?.startsWith(`${path}/`))
      ) {
        this.activeDocPath = null
        this.activeDoc = null
        this.draftContent = ''
        const first = findFirstFile(this.trees[slug] ?? [])
        if (first) {
          await this.openDoc(slug, first)
        }
      }
    },

    async refreshSilent(): Promise<void> {
      await this.loadBases()
      const slug = this.activeKbSlug
      if (!slug) return
      await this.loadTree(slug)
      if (this.activeDocPath && !this.isDirty) {
        try {
          await this.openDoc(slug, this.activeDocPath)
        } catch {
          // Document may have been moved/deleted by organizer agent.
          this.activeDocPath = null
          this.activeDoc = null
          this.draftContent = ''
          this.activeSuggestions = []
        }
      } else if (this.activeDocPath) {
        await this.loadSuggestions(slug, this.activeDocPath)
      }
    },

    toggleFolder(slug: string, path: string) {
      const key = `${slug}:${path}`
      this.expandedFolders = {
        ...this.expandedFolders,
        [key]: !this.expandedFolders[key],
      }
    },

    toggleAllFolders(slug: string) {
      const allPaths = collectFolderPaths(this.trees[slug] ?? [])
      const anyClosed = allPaths.some((p) => !this.expandedFolders[`${slug}:${p}`])
      const next = { ...this.expandedFolders }
      for (const p of allPaths) {
        next[`${slug}:${p}`] = anyClosed
      }
      this.expandedFolders = next
    },

    toggleAiDrawer() {
      this.aiDrawerOpen = !this.aiDrawerOpen
    },

    setAiDrawerOpen(open: boolean) {
      this.aiDrawerOpen = open
    },

    openOrganizerWithPrompt(prompt: string) {
      this.pendingOrganizerDraft = prompt
      this.aiDrawerOpen = true
    },

    consumePendingOrganizerDraft(): string | null {
      const text = this.pendingOrganizerDraft
      this.pendingOrganizerDraft = null
      return text
    },
  },
})
