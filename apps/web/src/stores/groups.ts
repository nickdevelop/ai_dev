// Pinia store for Team Groups and Group Tasks.
import { defineStore } from 'pinia'
import { describeApiError, UnauthorizedError } from '../api/client'
import {
  listGroups,
  getGroup,
  createGroup,
  updateGroup,
  deleteGroup,
  setGroupMembers,
  listGroupRunMessages,
  postGroupRunMessage,
  cancelGroupRun,
  createCollabSession,
  getCollabSessionContext,
  type Group,
  type GroupDetail,
  type GroupTask,
  type CreateGroupPayload,
  type UpdateGroupPayload,
  type CreateCollabSessionPayload,
  type CollabSessionResponse,
  type CollabSessionContext,
} from '../api/groups'
import type { FlowMessage, FlowRun } from '../api/tasks'
import { unifiedEventBus } from '../shared/events/UnifiedEventBusClient'
import { useSessionsStore } from './sessions'

export const useGroupsStore = defineStore('groups', {
  state: () => ({
    groups: [] as Group[],
    activeGroupId: null as number | null,
    activeGroupDetail: null as GroupDetail | null,
    activeTask: null as GroupTask | null,
    activeTaskRuns: [] as FlowRun[],
    activeRun: null as FlowRun | null,
    flowMessages: [] as FlowMessage[],
    loading: false,
    error: '',
    taskError: '',
    unsubEvents: null as (() => void) | null,
  }),

  getters: {
    groupById: (state) => (id: number): Group | undefined =>
      state.groups.find((g) => g.id === id),
  },

  actions: {
    async loadGroups() {
      this.loading = true
      try {
        this.groups = await listGroups()
        this.error = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.error = describeApiError(error)
      } finally {
        this.loading = false
      }
    },

    async loadGroup(id: number) {
      this.loading = true
      try {
        const detail = await getGroup(id)
        this.activeGroupId = id
        this.activeGroupDetail = detail

        const idx = this.groups.findIndex((g) => g.id === id)
        if (idx !== -1) {
          this.groups[idx] = detail
        } else {
          this.groups.unshift(detail)
        }
        this.error = ''
        return detail
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.error = describeApiError(error)
        throw error
      } finally {
        this.loading = false
      }
    },

    async createGroup(payload: CreateGroupPayload) {
      this.loading = true
      try {
        const created = await createGroup(payload)
        this.groups.unshift(created)
        this.activeGroupId = created.id
        this.activeGroupDetail = created
        this.error = ''
        return created
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        this.error = describeApiError(error)
        throw error
      } finally {
        this.loading = false
      }
    },

    async updateGroup(id: number, payload: UpdateGroupPayload) {
      this.loading = true
      try {
        const updated = await updateGroup(id, payload)
        const idx = this.groups.findIndex((g) => g.id === id)
        if (idx !== -1) {
          this.groups[idx] = { ...this.groups[idx], ...updated }
        }
        if (this.activeGroupDetail && this.activeGroupDetail.id === id) {
          this.activeGroupDetail = { ...this.activeGroupDetail, ...updated }
        }
        this.error = ''
        return updated
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        this.error = describeApiError(error)
        throw error
      } finally {
        this.loading = false
      }
    },

    async deleteGroup(id: number) {
      this.loading = true
      try {
        await deleteGroup(id)
        this.groups = this.groups.filter((g) => g.id !== id)
        if (this.activeGroupId === id) {
          this.activeGroupId = null
          this.activeGroupDetail = null
        }
        this.error = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        this.error = describeApiError(error)
        throw error
      } finally {
        this.loading = false
      }
    },

    async updateMembers(groupId: number, roleIds: number[]) {
      try {
        const members = await setGroupMembers(groupId, roleIds)
        if (this.activeGroupDetail && this.activeGroupDetail.id === groupId) {
          this.activeGroupDetail.members = members
          this.activeGroupDetail.memberCount = members.length
        }
        const idx = this.groups.findIndex((g) => g.id === groupId)
        if (idx !== -1) {
          this.groups[idx].memberCount = members.length
        }
        return members
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        this.error = describeApiError(error)
        throw error
      }
    },

    async loadRunMessages(runId: number) {
      try {
        const msgs = await listGroupRunMessages(runId)
        this.flowMessages = msgs
        return msgs
      } catch (error) {
        if (error instanceof UnauthorizedError) return []
        console.error('Failed to load group run messages', error)
        return []
      }
    },

    resetFlowState() {
      if (this.unsubEvents) {
        this.unsubEvents()
        this.unsubEvents = null
      }
      this.flowMessages = []
      this.activeTask = null
      this.activeRun = null
    },

    async sendUserMessage(runId: number, content: string) {
      try {
        const msg = await postGroupRunMessage(runId, content)
        const idx = this.flowMessages.findIndex((m) => Number(m.id) === Number(msg.id))
        if (idx !== -1) {
          this.flowMessages[idx] = msg
        } else {
          this.flowMessages.push(msg)
        }
        return msg
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        throw error
      }
    },

    async cancelRun(runId: number) {
      try {
        await cancelGroupRun(runId)
        if (this.activeRun && this.activeRun.id === runId) {
          this.activeRun.status = 'cancelled'
        }
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error
        throw error
      }
    },

    subscribeRunEvents(runId: number) {
      if (this.unsubEvents) {
        this.unsubEvents()
        this.unsubEvents = null
      }

      const runIdStr = String(runId)
      const handleFlowEvent = (envelope: any) => {
        if (envelope.channel !== 'tasks' || envelope.targetId !== runIdStr) return

        const type = envelope.eventType
        const payload = envelope.payload as any

        if (type === 'message' && payload) {
          const msg = payload as FlowMessage
          const existingIdx = this.flowMessages.findIndex((m) => Number(m.id) === Number(msg.id))
          if (existingIdx !== -1) {
            this.flowMessages[existingIdx] = msg
          } else {
            this.flowMessages.push(msg)
          }
        } else if (type === 'chunk' && payload) {
          const { messageId, chunk, text, reasoning, senderName, senderType } = payload
          const appendText = chunk || text || ''
          const msg = this.flowMessages.find((m) => m.id === messageId)
          if (msg) {
            if (appendText) msg.content = (msg.content || '') + appendText
            if (reasoning) msg.reasoning = (msg.reasoning || '') + reasoning
            msg.status = 'streaming'
          } else {
            this.flowMessages.push({
              id: messageId,
              runId,
              senderType: senderType || 'orchestrator',
              senderName: senderName || '调度大脑',
              content: appendText,
              reasoning: reasoning || '',
              status: 'streaming',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            })
          }
        } else if (type === 'status' && payload) {
          const { status, currentStep, error } = payload
          if (this.activeRun && this.activeRun.id === runId) {
            this.activeRun.status = status
            if (currentStep !== undefined) this.activeRun.currentStep = currentStep
            if (error) this.activeRun.error = error
          }
          const taskRun = this.activeTaskRuns.find((r) => r.id === runId)
          if (taskRun) {
            taskRun.status = status
            if (currentStep !== undefined) taskRun.currentStep = currentStep
            if (error) taskRun.error = error
          }
        }
      }

      void unifiedEventBus.subscribe('flow_runs', runIdStr, handleFlowEvent)
      const cleanupReconnect = unifiedEventBus.onReconnect(() => {
        if (this.activeRun && this.activeRun.id === runId) {
          void this.loadRunMessages(runId)
        }
      })

      this.unsubEvents = () => {
        void unifiedEventBus.unsubscribe('flow_runs', runIdStr, handleFlowEvent)
        cleanupReconnect()
      }
    },

    async createCollabSession(
      groupId: number,
      payload: CreateCollabSessionPayload,
    ): Promise<CollabSessionResponse> {
      const res = await createCollabSession(groupId, payload)
      if (res && res.session) {
        const sessionsStore = useSessionsStore()
        sessionsStore.sessions = [res.session, ...sessionsStore.sessions.filter((s) => s.id !== res.session.id)]
        const projectSessions = sessionsStore.sessionsByProject[payload.projectId] || []
        sessionsStore.sessionsByProject[payload.projectId] = [
          res.session,
          ...projectSessions.filter((s) => s.id !== res.session.id),
        ]
      }
      this.activeGroupId = groupId
      if (res && res.task) {
        this.activeTask = res.task
      }
      if (res && res.run) {
        this.activeTaskRuns = [res.run]
        this.activeRun = res.run
      }
      return res
    },

    async loadCollabSessionContext(sessionId: string): Promise<CollabSessionContext> {
      const res = await getCollabSessionContext(sessionId)
      this.activeGroupId = res.group.id
      this.activeGroupDetail = res.group
      this.activeTask = res.task
      this.activeTaskRuns = res.runs
      this.activeRun = res.activeRun || res.runs[0] || null
      return res
    },
  },
})
