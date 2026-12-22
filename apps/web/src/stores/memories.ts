import { defineStore } from 'pinia'
import { describeApiError, UnauthorizedError } from '../api/client'
import {
  listMemories,
  createMemory,
  updateMemory,
  deleteMemory,
  reindexMemories,
  fetchMemoryPolicy,
  updateMemoryPolicy,
  type MemoryItem,
  type MemoryListQuery,
  type CreateMemoryInput,
  type UpdateMemoryInput,
  type MemoryPolicyConfig,
  type MemoryReindexResult,
} from '../api/memories'

export const useMemoriesStore = defineStore('memories', {
  state: () => ({
    memories: [] as MemoryItem[],
    total: 0,
    policy: null as MemoryPolicyConfig | null,
    loading: false,
    saving: false,
    reindexing: false,
    error: '',
    lastQuery: {} as MemoryListQuery,
  }),

  actions: {
    async loadMemories(query?: MemoryListQuery) {
      const effectiveQuery = query ?? this.lastQuery
      this.loading = true
      this.lastQuery = { ...effectiveQuery }
      try {
        const res = await listMemories(effectiveQuery)
        this.memories = res.memories ?? []
        this.total = res.total ?? this.memories.length
        this.error = ''
      } catch (err) {
        if (err instanceof UnauthorizedError) return
        this.error = describeApiError(err)
      } finally {
        this.loading = false
      }
    },

    async loadPolicy() {
      try {
        this.policy = await fetchMemoryPolicy()
        this.error = ''
        return this.policy
      } catch (err) {
        if (err instanceof UnauthorizedError) return null
        this.error = describeApiError(err)
        throw err
      }
    },

    async savePolicy(config: MemoryPolicyConfig) {
      this.saving = true
      try {
        this.policy = await updateMemoryPolicy(config)
        this.error = ''
        return this.policy
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.saving = false
      }
    },

    async createEntry(input: CreateMemoryInput): Promise<MemoryItem> {
      this.saving = true
      try {
        const created = await createMemory(input)
        await this.loadMemories(this.lastQuery)
        this.error = ''
        return created
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.saving = false
      }
    },

    async updateEntry(id: number, input: UpdateMemoryInput): Promise<MemoryItem> {
      this.saving = true
      try {
        const updated = await updateMemory(id, input)
        await this.loadMemories(this.lastQuery)
        this.error = ''
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.saving = false
      }
    },

    async removeEntry(id: number): Promise<void> {
      try {
        await deleteMemory(id)
        await this.loadMemories(this.lastQuery)
        this.error = ''
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      }
    },

    async reindexAll(): Promise<MemoryReindexResult> {
      this.reindexing = true
      try {
        const res = await reindexMemories()
        await this.loadMemories(this.lastQuery)
        this.error = ''
        return res
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.reindexing = false
      }
    },
  },
})
