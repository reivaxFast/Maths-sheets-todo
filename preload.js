const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('files', {
    openPdf: (name, data, page) => ipcRenderer.invoke('open-pdf', name, data, page),
    onImportFile: callback => ipcRenderer.on('import-file', (event, file) => callback(file)),
    openEmailDraft: eml => ipcRenderer.invoke('open-email-draft', eml),
    claudeUpload: upload => ipcRenderer.invoke('claude-upload', upload),
    claudeDelete: file => ipcRenderer.invoke('claude-delete', file),
});

// Deadline reminders (script.js), shown by main.js
contextBridge.exposeInMainWorld('reminders', {
    note: 'On this computer they show while Worksheets is open. Any missed while it was closed show when you next open it, if the deadline is still ahead.',
    permission: () => ipcRenderer.invoke('reminder-permission'),
    request: () => ipcRenderer.invoke('reminder-permission'),
    show: reminder => ipcRenderer.invoke('show-reminder', reminder),
});

// Minimise, maximise and close, drawn by the page (the window has no title bar)
contextBridge.exposeInMainWorld('windowControls', {
    minimize: () => ipcRenderer.send('window-minimize'),
    maximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close'),
    isMaximized: () => ipcRenderer.invoke('window-is-maximized'),
    onMaximized: callback => ipcRenderer.on('window-maximized', (event, maximized) => callback(maximized)),
});

contextBridge.exposeInMainWorld('updates', {
    check: () => ipcRenderer.invoke('check-update'),
    install: () => ipcRenderer.invoke('install-update'),
    onProgress: callback => ipcRenderer.on('update-progress', (event, percent) => callback(percent)),
});
