// Pinia store for model services and their models. Mutations reload the list so
// the UI always reflects effective usability (service and model enablement).
import { defineStore } from 'pinia'
import {
  addModel,
  createService,
  deleteModel,
  deleteService,
  fetchModels,
  getModelDefaults,
  listServices,
  testModel,
  updateModel,
  updateModelDefaults,
  updateService,
  type ModelDefaultsDto,
  type ModelInput,
  type ModelTestResult,
  type ModelThinkingLevel,
  type ProbeInput,
  type RemoteModel,
  type ServiceDto,
  type ServiceInput,
  type TestInput,
} from '../api/models'
import { describeApiError, UnauthorizedError } from '../api/client'

export const useModelsStore = defineStore('models', {
  state: () => ({
    services: [] as ServiceDto[],
    defaultThinkingLevel: 'medium' as ModelThinkingLevel,
    loading: false,
    error: '',
  }),

  getters: {
    serviceById: (state) => (id: number) => state.services.find((s) => s.id === id) ?? null,
  },

  actions: {
    async load() {
      this.loading = true
      try {
        const [{ services }, defaults] = await Promise.all([
          listServices(),
          getModelDefaults().catch(() => null),
        ])
        this.services = services ?? []
        if (defaults?.defaultThinkingLevel) {
          this.defaultThinkingLevel = defaults.defaultThinkingLevel
        }
        this.error = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.error = describeApiError(error)
      } finally {
        this.loading = false
      }
    },

    async loadDefaults() {
      try {
        const defaults = await getModelDefaults()
        if (defaults?.defaultThinkingLevel) {
          this.defaultThinkingLevel = defaults.defaultThinkingLevel
        }
      } catch {
        // Keep current fallback if endpoint is unavailable during boot
      }
    },

    async saveDefaults(input: ModelDefaultsDto): Promise<boolean> {
      try {
        const saved = await updateModelDefaults(input)
        this.defaultThinkingLevel = saved.defaultThinkingLevel
        this.error = ''
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    // saveService creates a service when id is omitted, otherwise updates it.
    async saveService(input: ServiceInput, id?: number): Promise<boolean> {
      try {
        if (id === undefined) await createService(input)
        else await updateService(id, input)
        await this.load()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    async removeService(id: number): Promise<boolean> {
      try {
        await deleteService(id)
        await this.load()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    async addModelTo(serviceId: number, input: ModelInput): Promise<boolean> {
      try {
        await addModel(serviceId, input)
        await this.load()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    async saveModel(id: number, input: ModelInput): Promise<boolean> {
      try {
        await updateModel(id, input)
        await this.load()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    async removeModel(id: number): Promise<boolean> {
      try {
        await deleteModel(id)
        await this.load()
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        return false
      }
    },

    // fetchRemote lists a service's models using the current (possibly
    // unsaved) form config. Returns null and sets error on failure.
    async fetchRemote(input: ProbeInput): Promise<RemoteModel[]> {
      try {
        const { models } = await fetchModels(input)
        this.error = ''
        return models
      } catch (error) {
        if (error instanceof UnauthorizedError) return []
        this.error = describeApiError(error)
        return []
      }
    },

    async test(input: TestInput): Promise<ModelTestResult | null> {
      try {
        const result = await testModel(input)
        this.error = ''
        return result
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        return null
      }
    },
  },
})
