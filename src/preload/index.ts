import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, COLLAB_STATE_EVENT } from '@shared/api'

const api: Record<string, Record<string, unknown>> = {}
for (const [group, methods] of Object.entries(CHANNELS)) {
  api[group] = {}
  for (const m of methods) {
    api[group][m] = (...args: unknown[]) => ipcRenderer.invoke(`${group}:${m}`, ...args)
  }
}
api.collab.onState = (cb: (s: unknown) => void) => {
  const h = (_e: unknown, s: unknown): void => cb(s)
  ipcRenderer.on(COLLAB_STATE_EVENT, h)
  return () => ipcRenderer.removeListener(COLLAB_STATE_EVENT, h)
}
contextBridge.exposeInMainWorld('radar', api)
