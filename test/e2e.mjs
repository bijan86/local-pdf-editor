// Drives the real app: node test/e2e.mjs [path to packaged binary]
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import * as mupdf from 'mupdf'
import { Engine } from '../src/app/engine.js'

const require = createRequire(import.meta.url)
let pw; try { pw = require('playwright') } catch { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')) }
const dir = mkdtempSync(path.join(tmpdir(), 'pdfe2e-'))
const shot = async n => win.screenshot({ path: path.join(process.env.SHOTS ?? dir, n + '.png') })

// Page 1 text + form, page 2 rotated, page 3 a scan (image only).
const d = new mupdf.PDFDocument(); const f = d.addSimpleFont(new mupdf.Font('Helvetica'))
const add = (body, rot = 0) => d.insertPage(-1, d.addPage([0, 0, 612, 792], rot, { Font: { F1: f } }, body))
const lines = ['Service Agreement', 'This agreement is between Acme Corp and the client.', 'Account number 123-45-6789 is confidential.', 'Payment is due within thirty days of the invoice date.']
add('BT /F1 14 Tf 72 700 Td 26 TL ' + lines.map(l => `(${l}) Tj T*`).join(' ') + ' (Name:) Tj ET')
add('BT /F1 18 Tf 72 700 Td (Rotated page) Tj ET', 90)
const pix = d.loadPage(0).toPixmap([3, 0, 0, 3, 0, 0], mupdf.ColorSpace.DeviceGray, false)
d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { XObject: { S: d.addImage(new mupdf.Image(pix)) } }, 'q 612 0 0 792 0 0 cm /S Do Q'))
const mk = (o, r) => d.addObject({ Type: d.newName('Annot'), Subtype: d.newName('Widget'), Rect: r, F: 4, DA: d.newString('/Helv 12 Tf 0 g'), ...o })
const fld = mk({ FT: d.newName('Tx'), T: d.newString('name') }, [120, 588, 320, 610])
d.findPage(0).put('Annots', [fld])
d.getTrailer().get('Root').put('AcroForm', d.addObject({ Fields: [fld], DR: { Font: { Helv: f } }, DA: d.newString('/Helv 12 Tf 0 g') }))
const src = path.join(dir, 'agreement.pdf'); writeFileSync(src, d.saveToBuffer('').asUint8Array())

const bin = process.argv[2]
const app = await pw._electron.launch({ executablePath: bin ?? require('electron'), args: ['--no-sandbox', `--user-data-dir=${dir}/profile`, ...(bin ? [] : ['.']), src] })
const win = await app.firstWindow(); win.setDefaultTimeout(6000)
const errors = []; win.on('pageerror', e => errors.push(e.message)); win.on('console', m => m.type() === 'error' && errors.push(m.text()))
const step = async (n, fn) => { try { await fn(); console.log('ok  ', n) } catch (e) { console.log('FAIL', n, e.message.split('\n')[0]); await shot('fail'); console.log(errors, dir); app.process().kill('SIGKILL'); process.exit(1) } }
const read = p => { const e = new Engine(mupdf); e.open(new Uint8Array(readFileSync(p))); return e }
const saveTo = async p => app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }) }, p)
const pickFrom = async (...p) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: p }) }, p)
const cmd = c => app.evaluate(({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0].webContents.send('command', c), c)
const tool = t => win.click(`[data-tool=${t}]`)
const toast = t => win.waitForFunction(t => document.querySelector('#toast').textContent.includes(t), t, { timeout: 20000 })
const page = i => win.locator('.page').nth(i)
const drag = async (i, a, b) => { // in points
  const box = await page(i).boundingBox(); const k = await page(i).evaluate(n => n.offsetWidth) / 612
  await win.mouse.move(box.x + a[0] * k, box.y + a[1] * k); await win.mouse.down()
  await win.mouse.move(box.x + (a[0] + b[0]) / 2 * k, box.y + (a[1] + b[1]) / 2 * k, { steps: 5 }); await win.mouse.move(box.x + b[0] * k, box.y + b[1] * k, { steps: 5 }); await win.mouse.up()
}
const out = path.join(dir, 'out.pdf')
const mac = process.platform === 'darwin'
const mod = mac ? 'Meta' : 'Control'
const usDate = d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`
const clickAt = async (i, x, y) => { await page(i).evaluate(n => n.scrollIntoView({ block: 'center' })); const b = await page(i).boundingBox(); await win.mouse.click(b.x + b.width * x, b.y + b.height * y) }

await step('opens a file passed by the system', async () => { await win.waitForSelector('.field'); assert.equal(await win.locator('.page').count(), 3) })
await step('fills a form field', async () => { await win.fill('.field', 'Jane Doe'); await win.keyboard.press('Enter'); await win.waitForSelector('#undo:enabled') })
await step('adds a note', async () => {
  await tool('text'); const b = await page(0).boundingBox(); await win.mouse.click(b.x + b.width * 0.2, b.y + b.height * 0.4)
  await win.keyboard.type('Please review clause 2'); await win.keyboard.press('Control+Enter'); await win.waitForSelector('.annot.sel')
})
await step('moves the note', async () => {
  const b = await win.locator('.annot.sel').boundingBox(); await win.mouse.move(b.x + 20, b.y + 8); await win.mouse.down(); await win.mouse.move(b.x + 80, b.y + 48, { steps: 4 }); await win.mouse.up()
  await win.waitForFunction(x => { const r = document.querySelector('.annot.sel')?.getBoundingClientRect(); return r && Math.abs(r.x - x) < 3 }, b.x + 60)
})
await step('highlights, draws and boxes', async () => {
  await tool('highlight'); await drag(0, [73, 114], [300, 114])
  await tool('draw'); await drag(0, [100, 450], [260, 480])
  await tool('box'); await drag(0, [300, 450], [420, 500])
  await tool('select'); await win.waitForFunction(() => document.querySelectorAll('.annot').length === 4)
})
await step('signs', async () => {
  await tool('sign'); const b = await win.locator('#pad').boundingBox()
  await win.mouse.move(b.x + 60, b.y + 90); await win.mouse.down(); for (let i = 1; i < 40; i++) await win.mouse.move(b.x + 60 + i * 6, b.y + 80 + Math.sin(i / 2.5) * 40); await win.mouse.up()
  await shot('sign'); await win.click('#dialog menu button:last-child'); await win.waitForSelector('body[data-mode=place]')
  const p = await page(0).boundingBox(); await win.mouse.click(p.x + p.width * 0.65, p.y + p.height * 0.36); await win.waitForSelector('.annot.sel .grip')
})
await step('types a signature', async () => {
  await tool('sign'); await win.click('#sigType'); await win.fill('#sigName', 'Jane Doe')
  await win.click('#sigStyles button:nth-child(2)'); await shot('typed')
  await win.click('#dialog menu button:has-text("Use signature")'); await win.waitForSelector('body[data-mode=place]')
  await clickAt(1, 0.5, 0.5); await win.waitForSelector('.annot.sel .grip')
  const b = await win.locator('.annot.sel').boundingBox(); const k = await page(1).evaluate(n => n.offsetWidth) / 792
  assert.ok(b.height / k <= 61 && b.width / k <= 171, `signature is ${b.width / k} x ${b.height / k}`)
})
await step('adds today’s date', async () => {
  const before = usDate(new Date())
  await tool('date'); await clickAt(1, 0.5, 0.7); await win.waitForSelector('.annot.sel .chg'); await toast('Added today’s date')
  await win.click('.annot.sel .chg'); await win.waitForSelector('#dialog[open]')
  const shown = await win.locator('#dialog select option:checked').textContent()
  assert.ok([before, usDate(new Date())].includes(shown), shown)
  await win.click('#dialog menu button:has-text("Cancel")')
})
await step('changes the date', async () => {
  const [del, chg] = [await win.locator('.annot.sel .del').boundingBox(), await win.locator('.annot.sel .chg').boundingBox()]
  assert.ok(chg.x + chg.width <= del.x && chg.height < 30, 'Change date sits left of Delete on one line')
  await win.click('.annot.sel .chg'); await win.fill('#dialog input[type=date]', '2027-03-05')
  await win.selectOption('#dialog select', 'long'); await shot('date-dialog'); await win.press('#dialog input[type=date]', 'Enter')
  await win.waitForFunction(() => document.querySelector('#dialog:not([open])') && document.querySelector('.annot.sel .chg'))
  await win.waitForTimeout(500); await shot('date')
})
await win.evaluate(() => { document.querySelector('#view').scrollTop = 0 })
await shot('edit')
await step('copies selected text', async () => {
  await drag(0, [73, 88], [220, 88]); await win.waitForSelector('.quad'); await win.keyboard.press(`${mod}+c`); await toast('Copied')
  assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /Service Agreement/)
})
await step('recognizes the scanned page offline', async () => {
  await win.click('[data-cmd=ocr]'); await win.click('#dialog menu button:last-child'); await toast('words on 1 page')
  await win.fill('#query', 'thirty days'); await win.keyboard.press('Enter'); await win.waitForFunction(() => document.querySelector('#hits').textContent === '1 of 2')
  await win.click('#next'); await win.waitForTimeout(500); await shot('ocr')
})
await step('redacts every match, on text and on the scan', async () => {
  await win.fill('#query', '123-45-6789'); await win.keyboard.press('Enter'); await win.click('#markAll'); await win.waitForSelector('#apply:visible')
  await win.click('#apply'); await shot('apply'); await win.click('#dialog menu button:last-child'); await toast('checked that no text remains')
  await win.waitForTimeout(500); await shot('redacted')
})
await step('reorders by dragging and rotates', async () => {
  await win.locator('#thumbs li').nth(2).dragTo(win.locator('#thumbs li').nth(0), { targetPosition: { x: 40, y: 5 } })
  await win.waitForFunction(() => document.querySelector('#thumbs li').classList.contains('sel'))
  await win.locator('#thumbs li').nth(2).click(); await win.click('[data-cmd=rotateLeft]')
  await win.waitForFunction(() => { const p = document.querySelectorAll('.page')[2]; return p.offsetHeight > p.offsetWidth })
})
await step('inserts another PDF', async () => { await pickFrom(src); await win.click('[data-cmd=insert]'); await win.waitForFunction(() => document.querySelectorAll('.page').length === 6) })
await shot('organize')
await step('deletes and undoes', async () => {
  await win.click('[data-cmd=deletePages]'); await win.waitForFunction(() => document.querySelectorAll('.page').length === 3)
  await win.click('#undo'); await win.waitForFunction(() => document.querySelectorAll('.page').length === 6)
  await win.click('#redo'); await win.waitForFunction(() => document.querySelectorAll('.page').length === 3)
})
await step('saves a copy that contains the edits and not the redacted text', async () => {
  await saveTo(out); await cmd('saveAs'); await toast('Saved out.pdf')
  const e = read(out); const all = [0, 1, 2].map(i => e.text(i)).join('\n')
  assert.ok(!/123-45|6789/.test(all)); assert.match(e.text(0), /thirty days/); assert.match(e.text(2), /Rotated/)
  assert.deepEqual(e.layer(1).annots.map(a => a.type).sort(), ['FreeText', 'Highlight', 'Ink', 'Square', 'Stamp'])
  assert.equal(e.layer(1).widgets[0].value, 'Jane Doe')
  // The reorder step moved the scan first, so the rotated page is now page 3.
  assert.deepEqual(e.layer(2).annots.map(a => a.type).sort(), ['FreeText', 'Stamp'])
  assert.equal(e.layer(2).annots.find(a => a.type === 'FreeText').text, 'March 5, 2027')
  const raw = Buffer.from(new mupdf.PDFDocument(readFileSync(out)).saveToBuffer('decompress').asUint8Array()); assert.ok(!raw.includes('123-45'))
  writeFileSync(path.join(dir, 'p.png'), e.png(0, 1))
})
await step('splits without overwriting', async () => {
  for (const n of [3, 6]) {
    await pickFrom(dir); await win.click('[data-cmd=split]'); await win.click('#dialog menu button:last-child'); await toast('Saved 3 files'); await win.evaluate(() => { document.querySelector('#toast').textContent = '' })
    assert.equal(readdirSync(dir).filter(f => /^out p/.test(f)).length, n)
  }
})
await step('opens the download page in the browser, only when asked', async () => {
  const opened = await app.evaluate(async ({ app, Menu, dialog, shell }) => {
    const real = [dialog.showMessageBox, shell.openExternal]; const urls = []; const said = []
    shell.openExternal = async u => { urls.push(u) }
    for (const response of [1, 0]) {
      dialog.showMessageBox = async (...a) => { said.push(a.at(-1).message); return { response } }
      Menu.getApplicationMenu().getMenuItemById('latest').click(); await new Promise(resolve => setTimeout(resolve, 200))
      urls.push(response)
    }
    ;[dialog.showMessageBox, shell.openExternal] = real
    return { urls, right: said.length === 2 && said.every(s => s === `You have version ${app.getVersion()}`) }
  })
  assert.deepEqual(opened, { urls: [1, 'https://github.com/bijan86/local-pdf-editor/releases/latest', 0], right: true })
})
await step('network is blocked', async () => {
  const r = await app.evaluate(async ({ BrowserWindow, session }) => { const w = new BrowserWindow({ show: false }); try { await w.loadURL('https://registry.npmjs.org/'); return 'loaded' } catch (e) { return e.code } finally { w.destroy() } })
  assert.equal(r, 'ERR_BLOCKED_BY_CLIENT')
})
await step('asks before losing changes', async () => {
  await win.click('[data-cmd=rotateRight]'); await win.waitForTimeout(300)
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {})
  await win.waitForSelector('#dialog[open]'); assert.match(await win.textContent('#dialog h2'), /Save changes/)
  // On a Mac the app keeps running after its last window closes.
  const closed = mac ? win.waitForEvent('close') : app.waitForEvent('close')
  await win.click('#dialog button:has-text("Don’t save")'); await closed
  if (mac) assert.equal(app.windows().length, 0)
})
assert.deepEqual(errors, []); console.log('no page errors'); if (mac) app.process().kill('SIGKILL'); process.exit(0)
