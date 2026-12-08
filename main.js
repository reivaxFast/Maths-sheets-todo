const { app, BrowserWindow, Menu, Notification, ipcMain, screen, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');
const { pathToFileURL } = require('url');

// Hide the File / Edit / View / Window menu bar
Menu.setApplicationMenu(null);

function regQuery(key, value) {
    return new Promise(resolve => {
        const args = value ? ['query', key, '/v', value] : ['query', key, '/ve'];
        execFile('reg', args, { windowsHide: true }, (err, stdout) => {
            const match = !err && stdout.match(/REG_(?:EXPAND_)?SZ\s+(.*)/);
            resolve(match ? match[1].trim() : null);
        });
    });
}

// Splits a command line like `"C:\x\msedge.exe" --single-argument %1` into parts
function splitCommand(command) {
    return (command.match(/"[^"]*"|\S+/g) || []).map(part => part.replace(/^"|"$/g, ''));
}

// Opens a URL in the user's default web browser, read from Windows' http handler
// `fragment`, e.g. #page=5, is only added for a browser: Windows can't open a file link with one
async function openInBrowser(url, fragment = '') {
    if (process.platform === 'win32') {
        // Newer Windows 11 keeps the current choice under UserChoiceLatest\ProgId and can leave
        // an out-of-date one (often Edge) in UserChoice, so the newer key is checked first
        const http = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http';
        const progId = await regQuery(`${http}\\UserChoiceLatest\\ProgId`, 'ProgId')
            || await regQuery(`${http}\\UserChoice`, 'ProgId');
        const command = progId && await regQuery(`HKCR\\${progId}\\shell\\open\\command`);
        if (command) {
            const [exe, ...args] = splitCommand(command);
            const withUrl = args.some(a => a.includes('%1'))
                ? args.map(a => a.replace('%1', url + fragment))
                : [...args, url + fragment];
            const ok = await new Promise(resolve => {
                const child = spawn(exe, withUrl, { detached: true, stdio: 'ignore' });
                child.on('error', () => resolve(false));
                child.on('spawn', () => resolve(true));
            });
            if (ok) return;
        }
    }
    // Fallback: let the system decide (usually the default PDF viewer)
    await shell.openExternal(url);
}

// The browser can't read the app's own storage, so the PDF is written to a temp file first
ipcMain.handle('open-pdf', async (event, name, data, page) => {
    try {
        const safeName = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file.pdf';
        // A fresh folder each time so two PDFs with the same name don't overwrite each other
        const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'todo-pdf-'));
        const file = path.join(dir, safeName);
        await fs.promises.writeFile(file, Buffer.from(data));
        // The browser's PDF viewer opens at the page given at the end of the link
        await openInBrowser(pathToFileURL(file).href, Number.isInteger(page) && page > 1 ? `#page=${page}` : '');
        return { ok: true };
    } catch {
        return { ok: false };
    }
});

// True if .eml files are set to open in Outlook (classic, or the new Outlook app), which open
// a draft with an X-Unsent header as a new message. With no app chosen yet, Windows would ask
// which app to use, so that counts as no.
async function emlOpensInOutlook() {
    if (process.platform !== 'win32') return false;
    const eml = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.eml';
    const progId = await regQuery(`${eml}\\UserChoiceLatest\\ProgId`, 'ProgId')
        || await regQuery(`${eml}\\UserChoice`, 'ProgId');
    if (!progId) return false;
    if (/^Outlook\./i.test(progId)) return true; // Classic Outlook
    // Store apps have generated ids; the new Outlook names itself in its Application key
    const appName = await regQuery(`HKCR\\${progId}\\Application`, 'ApplicationName');
    const appId = await regQuery(`HKCR\\${progId}\\Application`, 'AppUserModelID');
    return /outlook/i.test(`${appName} ${appId}`);
}

// Opens an email draft in the default email app.
// - Outlook (new or classic) set to open .eml files: the draft is saved as an .eml file whose
//   X-Unsent header makes Outlook open it as a new message, with the PDFs already attached.
// - Otherwise: a mailto: link fills in the recipient, subject and message, and a folder
//   holding the PDFs is opened so they can be dragged into the email.
ipcMain.handle('open-email-draft', async (event, { to, subject, body, attachments, eml }) => {
    try {
        const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'worksheets-email-'));

        if (await emlOpensInOutlook()) {
            const file = path.join(dir, 'Draft.eml');
            await fs.promises.writeFile(file, String(eml));
            if (!await shell.openPath(file)) return { ok: true, mode: 'eml' };
        }

        for (const a of attachments) {
            const name = path.basename(String(a.name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file.pdf';
            await fs.promises.writeFile(path.join(dir, name), Buffer.from(a.data));
        }
        // Folder first, so the new email ends up in front of it
        if (attachments.length) await shell.openPath(dir);
        const query = `subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\r?\n/g, '\r\n'))}`;
        await shell.openExternal(`mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?${query}`);
        return { ok: true, mode: 'mailto' };
    } catch {
        return { ok: false };
    }
});

// Ask Claude (claude.js): uploads a PDF to the Anthropic Files API. Anthropic's /v1/files
// doesn't accept requests from web pages, so the window hands the upload to this process.
const ANTHROPIC_FILES = 'https://api.anthropic.com/v1/files';
const anthropicHeaders = apiKey => ({ 'x-api-key': String(apiKey), 'anthropic-version': '2023-06-01' });

ipcMain.handle('claude-upload', async (event, { apiKey, name, data }) => {
    try {
        const form = new FormData();
        form.append('file', new Blob([Buffer.from(data)], { type: 'application/pdf' }), path.basename(String(name)));
        const res = await fetch(ANTHROPIC_FILES, { method: 'POST', headers: anthropicHeaders(apiKey), body: form });
        const body = await res.json().catch(() => ({}));
        return res.ok
            ? { ok: true, id: body.id }
            : { ok: false, status: res.status, message: body.error?.message };
    } catch {
        return { ok: false }; // No connection
    }
});

ipcMain.handle('claude-delete', async (event, { apiKey, id }) => {
    try {
        await fetch(`${ANTHROPIC_FILES}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: anthropicHeaders(apiKey) });
    } catch {}
});

// Deadline reminders (script.js decides when). Windows shows them under the app's name by its id,
// which must match build.appId in package.json; run from source there's no such app installed,
// and Electron's own id is used.
if (app.isPackaged) app.setAppUserModelId('com.xavierhoward.todo');
const shownReminders = new Set(); // Kept, or clicking one could do nothing once it's been cleaned up
ipcMain.handle('reminder-permission', () => (Notification.isSupported() ? 'granted' : 'unsupported'));
ipcMain.handle('show-reminder', (event, { title, body }) => {
    const reminder = new Notification({
        title: String(title),
        body: String(body),
        icon: path.join(__dirname, 'icon.png'),
    });
    shownReminders.add(reminder);
    reminder.on('click', () => {
        if (!win || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.focus();
    });
    reminder.show();
});

// Updates come from the GitHub releases named in package.json's build.publish.
// Nothing downloads until the Update button is clicked.
autoUpdater.autoDownload = false;
autoUpdater.on('download-progress', p => win?.webContents.send('update-progress', Math.round(p.percent)));

// Returns the newer version's number, or null. Only the installed app updates: `npm start` runs from source.
ipcMain.handle('check-update', async () => {
  if (!app.isPackaged) return null;
  try {
    const result = await autoUpdater.checkForUpdates();
    return result?.isUpdateAvailable ? result.updateInfo.version : null;
  } catch {
    return null; // Offline, or no release to compare with
  }
});

// Downloads the new installer, then closes the app, installs it quietly and reopens
ipcMain.handle('install-update', async () => {
  try {
    await autoUpdater.downloadUpdate();
    autoUpdater.quitAndInstall(true, true);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

// Opening a .todo file (e.g. double-clicking it) passes its path on the command line
function todoFileFrom(argv) {
    return argv.slice(1).find(arg => arg.toLowerCase().endsWith('.todo') && fs.existsSync(arg));
}

async function sendImportFile(file) {
    try {
        const text = await fs.promises.readFile(file, 'utf8');
        win.webContents.send('import-file', { name: path.basename(file), text });
    } catch {
        // Unreadable file: ignore, the app still opens normally
    }
}

let win = null;
let pendingFile = todoFileFrom(process.argv);

// Only one copy of the app runs; opening another .todo file hands it to the open window
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', (event, argv) => {
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.focus();
        const file = todoFileFrom(argv);
        if (file) sendImportFile(file);
    });
    app.whenReady().then(createWindow);
}

// Everything is sized relative to the screen, so it looks the same whatever the resolution or
// Windows scaling: 1 on a screen 900 (scaled) pixels along its shorter side, and in proportion
// on others. The website does the same in web.js.
function screenZoom(display) {
    const shorter = Math.min(display.size.width, display.size.height);
    return Math.min(3, Math.max(0.75, shorter / 900));
}

function fitToScreen() {
    if (!win || win.isDestroyed()) return;
    const zoom = screenZoom(screen.getDisplayMatching(win.getBounds()));
    if (Math.abs(win.webContents.getZoomFactor() - zoom) > 0.001) {
        win.webContents.setZoomFactor(zoom);
        setTitleBar();
    }
}

// The window buttons: as tall as the page's header, in the theme's colours (set by the page)
const titleBar = { color: '#1e1e2e', symbolColor: '#eeeeee', height: 48 };
let headerHeight = 0; // In the page's pixels, before the zoom
function setTitleBar(changes = {}) {
    Object.assign(titleBar, changes);
    if (!win || win.isDestroyed()) return;
    if (headerHeight) titleBar.height = Math.round(headerHeight * win.webContents.getZoomFactor());
    win.setTitleBarOverlay(titleBar);
}
ipcMain.on('title-bar', (event, { height, color, symbolColor }) => {
    if (height) headerHeight = height;
    setTitleBar({ ...(color && { color }), ...(symbolColor && { symbolColor }) });
});

function createWindow() {
    const display = screen.getPrimaryDisplay();
    const zoom = screenZoom(display);
    win = new BrowserWindow({
        width: Math.round(Math.min(1000 * zoom, display.workAreaSize.width)),
        height: Math.round(Math.min(700 * zoom, display.workAreaSize.height)),
        icon: path.join(__dirname, 'icon.png'),
        backgroundColor: '#1e1e2e',
        // No title bar, as in the Claude app: the page's header (Worksheets | Calendar) is the top
        // of the window, with Windows' own minimise, maximise and close over its right end
        titleBarStyle: 'hidden',
        titleBarOverlay: titleBar,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            zoomFactor: zoom,
        },
    });
    // Also when the window moves to another screen, or the screen's resolution changes
    win.webContents.on('dom-ready', fitToScreen);
    win.on('moved', fitToScreen);
    win.on('maximize', fitToScreen);
    screen.on('display-metrics-changed', fitToScreen);
    win.webContents.on('did-finish-load', () => {
        if (pendingFile) sendImportFile(pendingFile);
        pendingFile = null;
    });
    win.loadFile('index.html');
}

app.on('window-all-closed', () => app.quit());
