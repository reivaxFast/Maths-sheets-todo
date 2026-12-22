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
            const data = match && match[1].trim();
            resolve(data && data !== '(value not set)' ? data : null);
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

// Other apps can't read the app's own storage, so they're given a temp file
async function tempFile(name, data) {
    const safeName = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file.pdf';
    // A fresh folder each time so two PDFs with the same name don't overwrite each other
    const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'todo-pdf-'));
    const file = path.join(dir, safeName);
    await fs.promises.writeFile(file, Buffer.from(data));
    return file;
}

// Opens a PDF in another app.
// `appId` picks what opens it (Settings, or Open with in a file's menu):
// - 'browser' (or none): the default web browser, whose PDF viewer opens at `page`
// - 'system': whichever app Windows opens PDFs with
// - 'ask': Windows' own "How do you want to open this file?" list
// - one of the ids from pdf-apps below
ipcMain.handle('open-pdf', async (event, name, data, page, appId) => {
    try {
        const file = await tempFile(name, data);
        const atPage = Number.isInteger(page) && page > 1 ? page : 0;
        const isPdf = /\.pdf$/i.test(file);
        if (isPdf && process.platform === 'win32' && appId && appId !== 'browser') {
            if (appId === 'system') return { ok: !(await shell.openPath(file)) };
            if (appId === 'ask') return { ok: await launch('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', file]) };
            const chosen = (await pdfApps()).find(a => a.id === appId);
            if (chosen) return { ok: await openWith(chosen, file, atPage) };
            // Uninstalled since it was picked: the browser, as before there was a choice
        }
        // The browser's PDF viewer opens at the page given at the end of the link
        await openInBrowser(pathToFileURL(file).href, atPage ? `#page=${atPage}` : '');
        return { ok: true };
    } catch {
        return { ok: false };
    }
});

// Puts a file on the clipboard, as copying it in File Explorer does, to paste into an email, a chat
// or a folder. Electron's own clipboard can't hold files, so PowerShell does it.
ipcMain.handle('copy-file', async (event, name, data) => {
    try {
        // In base64, as PowerShell counts curly quotes in a file name as quotes too
        const file = Buffer.from(await tempFile(name, data)).toString('base64');
        const out = await powershell(`$ErrorActionPreference = 'Stop'; Set-Clipboard -LiteralPath ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${file}'))); 'copied'`);
        return { ok: out.trim() === 'copied' };
    } catch {
        return { ok: false };
    }
});

function launch(exe, args) {
    return new Promise(resolve => {
        const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
        child.on('error', () => resolve(false));
        child.on('spawn', () => {
            child.unref();
            resolve(true);
        });
    });
}

// The values in a registry key: [{ name, data }]
function regValues(key) {
    return new Promise(resolve => {
        execFile('reg', ['query', key], { windowsHide: true }, (err, stdout) => {
            if (err) return resolve([]);
            resolve([...stdout.matchAll(/^ {4}(.+?) {4}REG_\w+(?: {4}(.*))?$/gm)]
                .map(m => ({ name: m[1].trim(), data: (m[2] || '').trim() })));
        });
    });
}

// Runs a PowerShell script, giving its output (or '' if it failed)
function powershell(script) {
    return new Promise(resolve => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { windowsHide: true, timeout: 20000 }, (err, stdout) => resolve(err ? '' : stdout));
    });
}

// The apps Windows offers for PDFs, as [{ id, name, exe?, args?, aumid? }]: desktop apps have a
// command line, Store apps (e.g. Samsung Notes) an app id. Found once per run, as it takes a
// moment. This app itself, which Windows may list after opening PDFs with it, is left out.
let pdfAppsFound = null;
function pdfApps() {
    if (process.platform !== 'win32') return Promise.resolve([]);
    pdfAppsFound ||= findPdfApps().catch(() => []);
    return pdfAppsFound;
}
async function findPdfApps() {
    const exts = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.pdf';
    const progIds = new Set([
        await regQuery(`${exts}\\UserChoiceLatest\\ProgId`, 'ProgId'),
        await regQuery(`${exts}\\UserChoice`, 'ProgId'),
        ...(await regValues('HKCR\\.pdf\\OpenWithProgids')).map(v => v.name),
        ...(await regValues(`${exts}\\OpenWithProgids`)).map(v => v.name),
    ].filter(Boolean));
    const found = [];
    for (const progId of progIds) {
        const command = await regQuery(`HKCR\\${progId}\\shell\\open\\command`);
        const aumid = await regQuery(`HKCR\\${progId}\\Application`, 'AppUserModelID');
        let name = await regQuery(`HKCR\\${progId}\\Application`, 'ApplicationName');
        if (name?.startsWith('@')) name = null; // A resource string: named from the Start menu below
        const [exe, ...args] = command ? splitCommand(command) : [];
        if (exe) found.push({ id: progId, name, exe, args });
        else if (aumid) found.push({ id: progId, name, aumid });
    }
    // Apps PDFs were opened with through "Open with", by their program file
    const recent = (await regValues(`${exts}\\OpenWithList`)).filter(v => /\.exe$/i.test(v.data)).map(v => v.data);
    for (const program of recent) {
        const command = await regQuery(`HKCR\\Applications\\${program}\\shell\\open\\command`);
        const [exe, ...args] = command ? splitCommand(command) : [];
        if (exe) found.push({ id: `app:${program}`, name: null, exe, args });
    }
    // One entry per program, leaving out this app (and its old name)
    const own = new Set([path.basename(process.execPath), 'Worksheets.exe', 'Todo.exe', 'electron.exe'].map(n => n.toLowerCase()));
    const apps = [];
    for (const a of found) {
        if (a.exe && own.has(path.basename(a.exe).toLowerCase())) continue;
        if (apps.some(b => (a.exe && b.exe?.toLowerCase() === a.exe.toLowerCase()) || (a.aumid && b.aumid === a.aumid))) continue;
        apps.push(a);
    }
    // Names: Store apps from the Start menu, desktop apps from their program file's description
    const unnamed = apps.filter(a => !a.name);
    if (unnamed.length) {
        const quote = s => `'${s.replace(/'/g, "''")}'`;
        const out = await powershell([
            '$ErrorActionPreference = "SilentlyContinue"',
            '$start = @{}; Get-StartApps | ForEach-Object { $start[$_.AppID] = $_.Name }',
            ...unnamed.map((a, i) => a.aumid
                ? `"${i}|" + $start[${quote(a.aumid)}]`
                : `"${i}|" + (Get-Item ${quote(a.exe)}).VersionInfo.FileDescription`),
        ].join('; '));
        for (const [, i, name] of out.matchAll(/^(\d+)\|(.*)$/gm)) {
            if (name.trim()) unnamed[i].name = name.trim();
        }
    }
    for (const a of apps) a.name ||= a.exe ? path.basename(a.exe, '.exe') : a.id;
    return apps;
}

const BROWSERS = /^(chrome|msedge|firefox|brave|opera|vivaldi)\.exe$/i;
// Opens a file in a chosen app, at `page` where the app can be told one
async function openWith(chosen, file, page) {
    if (chosen.aumid) return openInStoreApp(chosen.aumid, file);
    const program = path.basename(chosen.exe);
    // Browsers open a file link, which can say the page
    const target = BROWSERS.test(program) ? pathToFileURL(file).href + (page ? `#page=${page}` : '') : file;
    let args = chosen.args.some(a => a.includes('%1'))
        ? chosen.args.map(a => a.replace(/%[1L]/g, target))
        : [...chosen.args, target];
    if (page && /^(Acrobat|AcroRd32)\.exe$/i.test(program)) args = ['/A', `page=${page}`, ...args];
    if (page && /^SumatraPDF/i.test(program)) args = ['-page', String(page), ...args];
    return launch(chosen.exe, args);
}

// Store apps have no program to run: Windows is asked to open the file with the app
function openInStoreApp(aumid, file) {
    const quote = s => `'${s.replace(/'/g, "''")}'`;
    return powershell(`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class StoreApp {
    [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IApplicationActivationManager {
        int ActivateApplication(string appUserModelId, string arguments, int options, out uint processId);
        int ActivateForFile(string appUserModelId, IntPtr itemArray, string verb, out uint processId);
    }
    [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager {}
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bindContext, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr item);
    [DllImport("shell32.dll", PreserveSig = false)]
    static extern void SHCreateShellItemArrayFromShellItem(IntPtr item, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr array);
    public static void Open(string aumid, string file) {
        IntPtr item, array;
        SHCreateItemFromParsingName(file, IntPtr.Zero, new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), out item);
        SHCreateShellItemArrayFromShellItem(item, new Guid("b63ea76d-1f85-456f-a19c-48159efa858b"), out array);
        uint pid;
        int hr = ((IApplicationActivationManager)new ApplicationActivationManager()).ActivateForFile(aumid, array, "open", out pid);
        if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    }
}
'@
[StoreApp]::Open(${quote(aumid)}, ${quote(file)})
'opened'`).then(out => out.includes('opened'));
}

ipcMain.handle('pdf-apps', async () => (await pdfApps()).map(({ id, name }) => ({ id, name })));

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
