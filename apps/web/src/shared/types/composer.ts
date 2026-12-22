export interface AttachedPromptTag {
  id: number
  name: string
  type: 'role' | 'flow'
  content: string
}

export interface AttachedSessionTag {
  id: string
  title: string
}

export interface AttachedKnowledgeDocTag {
  kbSlug: string
  kbName: string
  path: string
  name: string
}
