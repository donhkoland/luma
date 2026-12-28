import { ipcRenderer } from 'electron';
ipcRenderer.on('port', (e) => window.postMessage('luma:port', '*', e.ports));
