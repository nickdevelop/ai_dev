// Pinia store for the platform's shared appearance settings. Loading applies
// the server config to the document and caches it for the next first paint;
// saving applies the stored result and leaves the previous value untouched when
// the server rejects the change.
import { defineStore } from 'pinia'
import {
  defaultAppearance,
  detectAgent,
  getAppearance,
  getQuickAssistantSettings,
  getPromptPolishSettings,
  getSessionTitleSettings,
  getAgentGeneralSettings,
  listAgents,
  putAppearance,
  putQuickAssistantSettings,
  putPromptPolishSettings,
  putSessionTitleSettings,
  putAgentGeneralSettings,
  setAgentEnabled,
  setAgentIdleTimeout,
  setAgentMode,
  setAgentPath,
  setAgentPermissionMode,
  setAgentHistoryMode,
  setAgentSubagentModels,
  type AgentDetection,
  type AgentDto,
  type AgentGeneralSettings,
  type Appearance,
  type QuickAssistantSettings,
  type PromptPolishSettings,
  type SessionTitleSettings,
} from '../api/settings'
import { describeApiError, UnauthorizedError } from '../api/client'
import { applyAppearance, CACHE_KEY } from '../theme/apply'

function cacheAppearance(appearance: Appearance): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(appearance))
  } catch {
    // A full or unavailable localStorage is not fatal; the server remains the
    // source of truth.
  }
}

export const useSettingsStore = defineStore('settings', {
  state: () => ({
    appearance: { ...defaultAppearance } as Appearance,
    loading: false,
    saving: false,
    error: '',
    quickAssistant: { enabled: false } as QuickAssistantSettings,
    quickAssistantLoading: false,
    quickAssistantSaving: false,
    quickAssistantError: '',
    promptPolish: { enabled: false, modelId: 0 } as PromptPolishSettings,
    promptPolishLoaded: false,
    promptPolishLoading: false,
    promptPolishSaving: false,
    promptPolishError: '',
    sessionTitle: { modelId: 0 } as SessionTitleSettings,
    sessionTitleLoaded: false,
    sessionTitleLoading: false,
    sessionTitleSaving: false,
    sessionTitleError: '',
    agents: [] as AgentDto[],
    agentsLoading: false,
    agentsError: '',
    agentGeneral: { systemPrompt: '' } as AgentGeneralSettings,
    agentGeneralLoading: false,
    agentGeneralSaving: false,
    agentGeneralError: '',
  }),

  actions: {
    async loadAppearance() {
      this.loading = true
      try {
        const appearance = await getAppearance()
        this.appearance = appearance
        applyAppearance(appearance)
        cacheAppearance(appearance)
        this.error = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return // global handler went to login
        this.error = describeApiError(error)
      } finally {
        this.loading = false
      }
    },

    // saveAppearance persists the appearance merged with the patch. On failure
    // the previous appearance stays applied and in state.
    async saveAppearance(patch: Partial<Appearance>): Promise<boolean> {
      const next = { ...this.appearance, ...patch }
      this.saving = true
      try {
        const saved = await putAppearance(next)
        this.appearance = saved
        applyAppearance(saved)
        cacheAppearance(saved)
        this.error = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      } finally {
        this.saving = false
      }
    },

    async loadQuickAssistant() {
      this.quickAssistantLoading = true
      try {
        const config = await getQuickAssistantSettings()
        this.quickAssistant = config
        this.quickAssistantError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.quickAssistantError = describeApiError(error)
      } finally {
        this.quickAssistantLoading = false
      }
    },

    // saveQuickAssistantEnabled persists the toggle. On failure the previous
    // value stays in state so the floating button's visibility cannot drift
    // from the server's stored setting.
    async saveQuickAssistantEnabled(enabled: boolean): Promise<boolean> {
      this.quickAssistantSaving = true
      try {
        const saved = await putQuickAssistantSettings({ enabled })
        this.quickAssistant = saved
        this.quickAssistantError = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.quickAssistantError = describeApiError(error)
        return false
      } finally {
        this.quickAssistantSaving = false
      }
    },

    async loadPromptPolish() {
      this.promptPolishLoading = true
      try {
        const config = await getPromptPolishSettings()
        this.promptPolish = config
        this.promptPolishLoaded = true
        this.promptPolishError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.promptPolishError = describeApiError(error)
      } finally {
        this.promptPolishLoading = false
      }
    },

    async savePromptPolish(next: PromptPolishSettings): Promise<boolean> {
      this.promptPolishSaving = true
      try {
        const saved = await putPromptPolishSettings(next)
        this.promptPolish = saved
        this.promptPolishLoaded = true
        this.promptPolishError = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.promptPolishError = describeApiError(error)
        return false
      } finally {
        this.promptPolishSaving = false
      }
    },

    async loadSessionTitle() {
      this.sessionTitleLoading = true
      try {
        const config = await getSessionTitleSettings()
        this.sessionTitle = config
        this.sessionTitleLoaded = true
        this.sessionTitleError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.sessionTitleError = describeApiError(error)
      } finally {
        this.sessionTitleLoading = false
      }
    },

    async saveSessionTitle(next: SessionTitleSettings): Promise<boolean> {
      this.sessionTitleSaving = true
      try {
        const saved = await putSessionTitleSettings(next)
        this.sessionTitle = saved
        this.sessionTitleLoaded = true
        this.sessionTitleError = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.sessionTitleError = describeApiError(error)
        return false
      } finally {
        this.sessionTitleSaving = false
      }
    },

    async loadAgents() {
      this.agentsLoading = true
      try {
        const { agents } = await listAgents()
        this.agents = agents ?? []
        this.agentsError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.agentsError = describeApiError(error)
      } finally {
        this.agentsLoading = false
      }
    },

    async setAgentEnabled(backend: string, enabled: boolean): Promise<void> {
      try {
        await setAgentEnabled(backend, enabled)
        await this.loadAgents()
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.agentsError = describeApiError(error)
      }
    },

    async setAgentPath(backend: string, path: string): Promise<boolean> {
      try {
        await setAgentPath(backend, path)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async setAgentMode(backend: string, mode: string): Promise<boolean> {
      try {
        await setAgentMode(backend, mode)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async setAgentPermissionMode(backend: string, mode: string): Promise<boolean> {
      try {
        await setAgentPermissionMode(backend, mode)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async setAgentHistoryMode(backend: string, mode: string): Promise<boolean> {
      try {
        await setAgentHistoryMode(backend, mode)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async setAgentSubagentModels(
      backend: string,
      subagentModels: Record<string, string>,
    ): Promise<boolean> {
      try {
        await setAgentSubagentModels(backend, subagentModels)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async setAgentIdleTimeout(backend: string, minutes: number): Promise<boolean> {
      try {
        await setAgentIdleTimeout(backend, minutes)
        await this.loadAgents()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentsError = describeApiError(error)
        return false
      }
    },

    async detectAgent(backend: string): Promise<AgentDetection | null> {
      try {
        const detection = await detectAgent(backend)
        await this.loadAgents()
        return detection
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.agentsError = describeApiError(error)
        return null
      }
    },

    async loadAgentGeneral() {
      this.agentGeneralLoading = true
      try {
        const config = await getAgentGeneralSettings()
        this.agentGeneral = {
          systemPrompt: config?.systemPrompt || '',
          path: config?.path || '',
          updatedAt: config?.updatedAt || '',
        }
        this.agentGeneralError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.agentGeneralError = describeApiError(error)
      } finally {
        this.agentGeneralLoading = false
      }
    },

    async saveAgentGeneral(systemPrompt: string): Promise<boolean> {
      this.agentGeneralSaving = true
      try {
        const saved = await putAgentGeneralSettings({ systemPrompt })
        this.agentGeneral = saved
        this.agentGeneralError = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.agentGeneralError = describeApiError(error)
        return false
      } finally {
        this.agentGeneralSaving = false
      }
    },
  },
})
