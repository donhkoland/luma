import { contextBridge, ipcRenderer } from 'electron';
import { API_METHODS, EVENT_NAMES } from '../shared/types.ts';
const api: Record<string, unknown> = Object.fromEntries([...API_METHODS, 'pickDest'].map((m) => [m, (...a: unknown[]) => ipcRenderer.invoke(`api:${m}`, ...a)]));
contextBridge.exposeInMainWorld('lumaNative', { api, on: (name: string, f: (v: unknown) => void) => { if ((EVENT_NAMES as readonly string[]).includes(name)) ipcRenderer.on(name, (_e, v) => f(v)); } });
