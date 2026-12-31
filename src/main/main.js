import { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } from 'electron'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'

const root = app.getAppPath()
const APP = path.join(root, 'src/app')
const mods = path.join(root, 'node_modules')
const VENDOR = {
  mupdf: path.join(mods, 'mupdf/dist'),
  tesseract: path.join(mods, 'tesseract.js/dist'),
  'tesseract-core': path.join(mods, 'tesseract.js-core'),
  lang: path.join(mods, '@tesseract.js-data/eng/4.0.0_best_int')
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const isMac = process.platform === 'darwin'
const DOWNLOADS = 'https://github.com/bijan86/local-pdf-editor/releases/latest'
const PDF = [{ name: 'PDF', extensions: ['pdf'] }]

let win
let pendingPath = null
let dirty = false
let ready = false
const writable = new Set() // The page may only overwrite files the user opened or chose.

// Electron's own services (such as spellcheck downloads) bypass the request filter below,
// so also make every host name and proxy unreachable for the whole process.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.commandLine.appendSwitch('proxy-server', 'http://127.0.0.1:9')
app.commandLine.appendSwitch('disable-component-update')

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

async function serve (request) {
  const parts = decodeURIComponent(new URL(request.url).pathname).split('/').filter(Boolean)
  const vendor = parts[0] === 'vendor' ? VENDOR[parts[1]] : null
  const base = vendor ?? APP
  const file = path.join(base, ...(vendor ? parts.slice(2) : parts))
  if (!file.startsWith(base + path.sep)) return new Response(null, { status: 403 })
  try {
    return new Response(await readFile(file), { headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' } })
  } catch { return new Response(null, { status: 404 }) }
}

const pdfArg = argv => argv.slice(1).find(a => /\.pdf$/i.test(a)) ?? null
const load = async p => ({ path: p, name: path.basename(p), bytes: new Uint8Array(await readFile(p)) })

async function openPath (p) {
  if (!ready) { pendingPath = p; return }
  try {
    const file = await load(p)
    writable.add(p)
    win.webContents.send('open-file', file)
  } catch (e) { dialog.showErrorBox('Could not open the file', e.message) }
}

// Write beside the target and swap, so a crash mid-save cannot destroy the original.
async function safeWrite (target, bytes) {
  const tmp = `${target}.${process.pid}.tmp`
  try { await writeFile(tmp, bytes); await rename(tmp, target) } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}

const handlers = {
  async pick (kind) {
    const many = kind === 'insert'
    const filters = kind === 'open' ? PDF
      : kind === 'image' ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }]
        : [{ name: 'PDFs and images', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }]
    const r = await dialog.showOpenDialog(win, { properties: many ? ['openFile', 'multiSelections'] : ['openFile'], filters })
    if (r.canceled) return []
    if (kind === 'open') r.filePaths.forEach(p => writable.add(p))
    return Promise.all(r.filePaths.map(load))
  },
  async dropped (p) {
    if (!/\.pdf$/i.test(p)) throw new Error('Drop a PDF file here.')
    writable.add(p)
    return load(p)
  },
  async save (p, bytes) {
    if (!writable.has(p)) throw new Error('Choose where to save this file first.')
    await safeWrite(p, bytes)
  },
  async saveAs (name, bytes) {
    const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: PDF })
    if (r.canceled) return null
    await safeWrite(r.filePath, bytes)
    writable.add(r.filePath)
    return { path: r.filePath, name: path.basename(r.filePath) }
  },
  async saveMany (files) {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder', buttonLabel: 'Save here', properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled) return null
    for (const f of files) {
      const { name, ext } = path.parse(path.basename(f.name))
      for (let n = 0; ; n++) { // Never overwrite something already in the folder.
        try { await writeFile(path.join(r.filePaths[0], name + (n ? ` (${n})` : '') + ext), f.bytes, { flag: 'wx' }); break } catch (e) { if (e.code !== 'EEXIST') throw e }
      }
    }
    return files.length
  },
  state (s) {
    dirty = !!s.dirty
    win.setTitle((s.name ? `${dirty ? '• ' : ''}${s.name} – ` : '') + 'Local PDF Editor')
    if (isMac) win.setDocumentEdited(dirty)
  },
  ready () {
    ready = true
    const p = pendingPath ?? pdfArg(process.argv.slice(app.isPackaged ? 0 : 1))
    pendingPath = null
    if (p) openPath(path.resolve(p))
  },
  close () { dirty = false; win.close() }
}
for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (_e, ...args) => fn(...args))

// Only hands a fixed address to the web browser. The app itself never goes online, so it cannot check for updates.
async function latestVersion () {
  const options = {
    type: 'info', buttons: ['Open Download Page', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `You have version ${app.getVersion()}`,
    detail: 'The download page shows the newest version. It opens in your web browser, because this app never goes online.'
  }
  const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  if (response !== 0) return
  try { await shell.openExternal(DOWNLOADS) } catch { dialog.showErrorBox('Could not open your web browser', `Go to ${DOWNLOADS}`) }
}

function buildMenu () {
  const cmd = (label, id, accelerator) => ({ label, accelerator, click: () => win?.webContents.send('command', id) })
  const sep = { type: 'separator' }
  const latest = { id: 'latest', label: 'Get the Latest Version…', click: latestVersion }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac
      ? [{
          label: app.name,
          submenu: [{ role: 'about' }, latest, sep, { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }]
        }]
      : []),
    {
      label: 'File',
      submenu: [cmd('Open…', 'open', 'CmdOrCtrl+O'), sep, cmd('Save', 'save', 'CmdOrCtrl+S'), cmd('Save As…', 'saveAs', 'CmdOrCtrl+Shift+S'), sep,
        cmd('Insert Pages From File…', 'insert'), cmd('Extract Selected Pages…', 'extract'), cmd('Split Into Files…', 'split'), sep,
        { role: isMac ? 'close' : 'quit' }]
    },
    {
      label: 'Edit',
      submenu: [cmd('Undo', 'undo', 'CmdOrCtrl+Z'), cmd('Redo', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'), sep,
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, sep, cmd('Find…', 'find', 'CmdOrCtrl+F')]
    },
    {
      label: 'View',
      submenu: [cmd('Zoom In', 'zoomIn', 'CmdOrCtrl+='), cmd('Zoom Out', 'zoomOut', 'CmdOrCtrl+-'), cmd('Fit Width', 'fit', 'CmdOrCtrl+0'), sep, { role: 'togglefullscreen' }]
    },
    { label: 'Tools', submenu: [cmd('Recognize Text (OCR)…', 'ocr'), cmd('Apply Redactions…', 'apply')] },
    ...(isMac ? [] : [{ label: 'Help', submenu: [latest] }])
  ]))
}

function createWindow () {
  ready = false
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 560, title: 'Local PDF Editor',
    // Spellcheck is off because Chromium would download dictionaries for it.
    webPreferences: { preload: path.join(root, 'src/main/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  })
  win.on('page-title-updated', e => e.preventDefault())
  win.on('close', e => { if (dirty) { e.preventDefault(); win.webContents.send('command', 'close') } })
  win.on('closed', () => { win = null })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.loadURL('app://local/index.html')
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv) => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
    const p = pdfArg(argv)
    if (p) openPath(path.resolve(p))
  })
  app.on('open-file', (e, p) => { e.preventDefault(); if (app.isReady() && !win) createWindow(); openPath(p) })
  app.whenReady().then(() => {
    protocol.handle('app', serve)
    // Nothing in this app may use the network. Block it rather than just not doing it.
    session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(app|blob|data|devtools):/.test(d.url) }))
    session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false))
    session.defaultSession.setSpellCheckerEnabled(false)
    buildMenu()
    createWindow()
    app.on('activate', () => { if (!win) createWindow() })
  })
  app.on('window-all-closed', () => { if (!isMac) app.quit() })
}
