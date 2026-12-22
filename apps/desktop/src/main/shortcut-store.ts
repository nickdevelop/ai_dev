import * as fs from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import type { ShortcutConfig } from '../shared/types'

export const DEFAULT_SHORTCUTS: ShortcutConfig = {
  quickAssistant: 'Alt+E',
  terminal: '',
}

export class ShortcutStore {
  private filePath: string
  private data: ShortcutConfig

  constructor(customUserDataPath?: string) {
    const userData =
      customUserDataPath ||
      (app?.getPath ? app.getPath('userData') : path.join(process.cwd(), '.desktop-data'))
    this.filePath = path.join(userData, 'shortcuts.json')
    this.data = this.load()
  }

  private load(): ShortcutConfig {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8')
        const parsed = JSON.parse(raw) as Partial<ShortcutConfig>
        return {
          quickAssistant:
            typeof parsed.quickAssistant === 'string'
              ? parsed.quickAssistant
              : DEFAULT_SHORTCUTS.quickAssistant,
          terminal: typeof parsed.terminal === 'string' ? parsed.terminal : '',
        }
      }
    } catch (e) {
      console.error('[ShortcutStore] Failed to load shortcuts, using defaults:', e)
    }
    return { ...DEFAULT_SHORTCUTS }
  }

  private saveToDisk(): void {
    try {
      const dir = path.dirname(this.filePath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8')
    } catch (e) {
      console.error('[ShortcutStore] Failed to save shortcuts:', e)
    }
  }

  public getShortcuts(): ShortcutConfig {
    return { ...this.data }
  }

  public saveShortcuts(config: ShortcutConfig): ShortcutConfig {
    this.data = {
      quickAssistant: (config.quickAssistant || '').trim(),
      terminal: (config.terminal || '').trim(),
    }
    this.saveToDisk()
    return this.getShortcuts()
  }

  public resetShortcuts(): ShortcutConfig {
    this.data = { ...DEFAULT_SHORTCUTS }
    this.saveToDisk()
    return this.getShortcuts()
  }
}
