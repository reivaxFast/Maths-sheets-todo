const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('files', {
    openPdf: (name, data, page, appId) => ipcRenderer.invoke('open-pdf', name, data, page, appId),
    // Puts the file itself on the clipboard (Windows)
    ...(process.platform === 'win32' && { copyFile: (name, data) => ipcRenderer.invoke('copy-file', name, data) }),
    // The apps Windows offers for PDFs ([{ id, name }]), to pick from in Settings and Open with
    pdfApps: () => ipcRenderer.invoke('pdf-apps'),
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

// The window has no title bar: the page's header is the top of it, and Windows' buttons sit
// over the header's right end, as tall as it and in the theme's colours
contextBridge.exposeInMainWorld('titleBar', {
    set: ({ height, color, symbolColor }) => ipcRenderer.send('title-bar', { height, color, symbolColor }),
});

contextBridge.exposeInMainWorld('updates', {
    check: () => ipcRenderer.invoke('check-update'),
    install: () => ipcRenderer.invoke('install-update'),
    onProgress: callback => ipcRenderer.on('update-progress', (event, percent) => callback(percent)),
});
