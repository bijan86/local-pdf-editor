import { openSignature } from './signature.js'
import { FORMATS, format, parse, toInput, fromInput } from './date.js'
import { recognize } from './ocr.js'
import { $, el, toast, ask, askPassword, progress } from './ui.js'

const api = window.api
const COLORS = [['Black', 0, 0, 0], ['Red', 0.85, 0.1, 0.1], ['Blue', 0.1, 0.3, 0.85], ['Green', 0.1, 0.55, 0.25], ['Yellow', 1, 0.85, 0.1]]
const css = c => c?.length === 3 ? `rgb(${c.map(v => Math.round(v * 255))})` : '#000'

// ---------- worker ----------
const worker = new Worker('worker.js', { type: 'module' })
const waiting = new Map()
let seq = 0
const started = new Promise((resolve, reject) => {
  worker.onerror = e => { reject(new Error('The PDF engine could not start: ' + e.message)); toast('The PDF engine stopped. Restart the app.') }
  worker.onmessage = ({ data }) => {
    if (data.ready) return resolve()
    const w = waiting.get(data.id); waiting.delete(data.id)
    data.error ? w.reject(new Error(data.error)) : w.resolve(data.value)
  }
})
async function engine (method, ...args) {
  await started
  return new Promise((resolve, reject) => { waiting.set(++seq, { resolve, reject }); worker.postMessage({ id: seq, method, args }) })
}

// ---------- state ----------
let doc = null // { name, path, info }
let views = [] // one per page: { node, canvas, over, thumb, drawn, layer }
let scale = 1
let fitted = true
let tool = 'select'
let picked = new Set([0])
let anchor = 0
let current = 0
let selected = null // { page, id }
let textSel = null // { page, quads, text }
let hits = []
let hitAt = -1
let placing = null // image waiting to be placed
let gen = 0 // bumped whenever pages are rebuilt, so late renders are dropped
const style = {
  text: { color: 0, size: 14, name: 'Size' }, highlight: { color: 4 }, draw: { color: 2, size: 2, name: 'Width' }, box: { color: 1, size: 2, name: 'Width' },
  date: { color: 0, size: 14, name: 'Size' }
}

// Runs an action, reports failures, and keeps clicks from overlapping.
let queue = Promise.resolve()
const run = fn => (queue = queue.then(fn).catch(e => { console.error(e); toast(e.message) }))

function setInfo (info) {
  doc.info = info
  $('#undo').disabled = !info.canUndo
  $('#redo').disabled = !info.canRedo
  $('#apply').hidden = !info.marks
  $('#apply').textContent = `Apply ${info.marks} redaction${info.marks === 1 ? '' : 's'}…`
  api.state({ dirty: info.dirty, name: doc.name })
}

// ---------- opening and saving ----------
async function open (file) {
  if (!file || !(await okToDiscard())) return
  let password
  for (;;) {
    const r = await engine('open', file.bytes, password)
    if (!r.needsPassword) {
      doc = { name: file.name, path: file.path }
      picked = new Set([0]); anchor = current = 0; clearFind(); $('#query').value = ''
      document.body.classList.remove('empty')
      document.querySelectorAll('[data-doc]').forEach(b => { b.disabled = false })
      setInfo(r); setTool('select'); fitted = true
      build(); $('#view').scrollTop = 0
      return
    }
    password = await askPassword(file.name, r.wrong)
    if (password == null) return
  }
}

async function okToDiscard () {
  if (!doc?.info.dirty) return true
  const a = await ask(`Save changes to ${doc.name}?`, 'If you don’t save, your changes are lost.', [['cancel', 'Cancel'], ['no', 'Don’t save'], ['yes', 'Save']])
  if (a === 'yes') return save()
  return a === 'no'
}

async function save (as = false) {
  if (doc.info.marks) {
    const a = await ask('Redactions are not applied yet', 'The marked content is still in the file and can be recovered. Apply the redactions before you share it.',
      [['cancel', 'Cancel'], ['go', 'Save anyway']])
    if (a !== 'go') return false
  }
  const bytes = await engine('save')
  if (as) {
    const r = await api.saveAs(doc.name, bytes)
    if (!r) return false
    Object.assign(doc, r)
  } else await api.save(doc.path, bytes)
  setInfo(await engine('markSaved'))
  toast(`Saved ${doc.name}`)
  return true
}

// ---------- page views ----------
const view = $('#view')
const near = new IntersectionObserver(entries => {
  for (const e of entries) { const v = views[e.target.dataset.i]; if (v?.node === e.target) { v.near = e.isIntersecting; v.near ? draw(v) : drop(v) } }
}, { root: view, rootMargin: '600px' })
const thumbNear = new IntersectionObserver(entries => {
  for (const e of entries) { const v = views[e.target.dataset.i]; if (v?.thumb === e.target) { v.thumbNear = e.isIntersecting; if (v.thumbNear) drawThumb(v) } }
}, { root: $('#thumbs'), rootMargin: '300px' })

function build () {
  gen++
  near.disconnect(); thumbNear.disconnect()
  selected = textSel = null
  const n = doc.info.pages.length
  picked = new Set([...picked].filter(i => i < n)); if (!picked.size) picked.add(Math.min(current, n - 1))
  views = doc.info.pages.map((p, i) => {
    const canvas = el('canvas'); const over = el('div', { className: 'over' })
    const node = el('div', { className: 'page' }, canvas, over); node.dataset.i = i
    const tc = el('canvas'); const thumb = el('li', { draggable: true }, tc, String(i + 1)); thumb.dataset.i = i
    const tw = Math.min(110, 150 * p.w / p.h)
    tc.style.width = tw + 'px'; tc.style.height = tw * p.h / p.w + 'px'
    return { i, node, canvas, over, thumb, tc, tw, layer: null, rev: 0 }
  })
  $('#pages').replaceChildren(...views.map(v => v.node))
  $('#thumbs').replaceChildren(...views.map(v => v.thumb))
  if (fitted) fitScale()
  layout(); showPicked()
  for (const v of views) { near.observe(v.node); thumbNear.observe(v.thumb) }
}

function layout () {
  views.forEach((v, i) => { const p = doc.info.pages[i]; v.node.style.width = p.w * scale + 'px'; v.node.style.height = p.h * scale + 'px' })
  $('#zoom').textContent = Math.round(scale * 100) + '%'
}

function fitScale () {
  const widest = Math.max(...doc.info.pages.map(p => p.w))
  scale = Math.min(2, Math.max(0.2, (view.clientWidth - 60) / widest))
}

function zoom (to, fit = false) {
  const top = view.scrollTop / view.scrollHeight
  fitted = fit
  if (fit) fitScale(); else scale = Math.min(6, Math.max(0.2, to))
  layout()
  view.scrollTop = top * view.scrollHeight
  for (const v of views) { v.rev++; if (v.near) draw(v) }
}

function paint (canvas, r) {
  canvas.width = r.width; canvas.height = r.height
  canvas.getContext('2d').putImageData(new ImageData(r.pixels, r.width, r.height), 0, 0)
}
const alive = (v, g) => g === gen

async function draw (v) {
  const g = gen; const rev = v.rev
  if (v.drawn === rev) return paintOver(v)
  v.drawn = rev
  const p = doc.info.pages[v.i]
  // Cap very large renders (about 40 megapixels) to protect memory.
  const s = Math.min(scale * devicePixelRatio, Math.sqrt(40e6 / (p.w * p.h)))
  try {
    const [r, layer] = await Promise.all([engine('render', v.i, s), engine('layer', v.i)])
    if (!alive(v, g) || v.rev !== rev || !v.near) return
    paint(v.canvas, r); v.layer = layer; paintOver(v)
  } catch (e) { if (alive(v, g)) toast(`Page ${v.i + 1} could not be drawn: ${e.message}`) }
}
function drop (v) { v.canvas.width = v.canvas.height = 0; v.drawn = null }

async function drawThumb (v) {
  if (v.thumbRev === (v.edits ?? 0)) return
  v.thumbRev = v.edits ?? 0
  const g = gen
  const r = await engine('render', v.i, v.tw * devicePixelRatio / doc.info.pages[v.i].w).catch(() => null)
  if (r && alive(v, g)) paint(v.tc, r)
}

// Applies an engine edit and refreshes what it touched. pages = null means everything.
async function edit (method, args, pages = null) {
  const r = await engine(method, ...args)
  const info = r.info ?? r
  setInfo(info)
  if (pages) {
    for (const i of pages) {
      const v = views[i]; v.rev++; v.edits = (v.edits ?? 0) + 1
      if (v.near) await draw(v)
      if (v.thumbNear) drawThumb(v)
    }
  } else { const top = view.scrollTop; build(); view.scrollTop = top }
  return r.result
}

// ---------- overlay: items, fields, selections ----------
function place (node, r) {
  Object.assign(node.style, { left: r[0] * scale + 'px', top: r[1] * scale + 'px', width: (r[2] - r[0]) * scale + 'px', height: (r[3] - r[1]) * scale + 'px' })
  return node
}
const dateFormat = () => localStorage.getItem('dateFormat') || 'mdy' // the last one chosen
const bounds = q => [Math.min(q[0], q[4]), Math.min(q[1], q[3]), Math.max(q[2], q[6]), Math.max(q[5], q[7])]

function paintOver (v) {
  if (!v.layer || v.over.querySelector('textarea.note') || v.over.contains(document.activeElement)) return
  const out = []
  if (textSel?.page === v.i) for (const q of textSel.quads) out.push(place(el('div', { className: 'quad' }), bounds(q)))
  hits.forEach((h, k) => { if (h.page === v.i) for (const q of h.quads) out.push(place(el('div', { className: 'quad hit' + (k === hitAt ? ' current' : '') }), bounds(q))) })
  if (tool === 'select') {
    for (const w of v.layer.widgets) out.push(field(v, w))
    for (const a of v.layer.annots) out.push(item(v, a))
  }
  v.over.replaceChildren(...out)
}
const repaint = () => views.forEach(v => { if (v.near) paintOver(v) })

function item (v, a) {
  const on = selected?.page === v.i && selected.id === a.id
  const node = place(el('div', { className: 'annot' + (on ? ' sel' : ''), title: a.type === 'FreeText' ? 'Double-click to edit' : '' }), a.rect)
  if (on) {
    const del = el('button', { className: 'del', textContent: 'Delete' })
    del.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); removeSelected() }
    node.append(del)
    if (a.type === 'FreeText' && parse(a.text, dateFormat())) {
      const chg = el('button', { className: 'chg', textContent: 'Change date' })
      chg.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); run(() => changeDate(v, a)) }
      node.append(chg)
    }
    if (a.resizable) node.append(el('div', { className: 'grip' }))
  }
  node.onpointerdown = e => {
    if (e.button) return
    e.stopPropagation(); e.preventDefault(); document.activeElement?.blur?.()
    const resize = e.target.className === 'grip'
    const again = on
    const start = [e.clientX, e.clientY]; let r = a.rect; let moved = false
    node.setPointerCapture(e.pointerId)
    node.onpointermove = m => {
      const dx = (m.clientX - start[0]) / scale; const dy = (m.clientY - start[1]) / scale
      if (!a.movable || (!moved && Math.hypot(dx, dy) * scale < 3)) return
      moved = true
      const [x0, y0, x1, y1] = a.rect
      if (!resize) r = [x0 + dx, y0 + dy, x1 + dx, y1 + dy]
      else {
        let w = Math.max(8, x1 - x0 + dx); let h = Math.max(8, y1 - y0 + dy)
        if (a.type === 'Stamp') { const k = Math.max(w / (x1 - x0), h / (y1 - y0)); w = (x1 - x0) * k; h = (y1 - y0) * k }
        r = [x0, y0, x0 + w, y0 + h]
      }
      place(node, r)
    }
    node.onpointerup = () => {
      node.onpointermove = node.onpointerup = null
      selected = { page: v.i, id: a.id }; textSel = null
      if (moved) run(() => edit('change', [v.i, a.id, { rect: r }], [v.i])); else if (!again) repaint()
    }
  }
  node.ondblclick = () => { if (a.type === 'FreeText') note(v, a.rect, a) }
  return node
}

function removeSelected () {
  if (!selected) return
  const { page, id } = selected; selected = null
  run(() => edit('remove', [page, id], [page]))
}

function field (v, w) {
  const send = value => run(() => edit('setField', [v.i, w.id, value], [v.i]))
  let n
  if (w.kind === 'text') {
    n = el(w.multiline ? 'textarea' : 'input', { value: w.value })
    if (w.password) n.type = 'password'
    if (w.maxLen) n.maxLength = w.maxLen
    n.style.fontSize = (w.multiline ? 11 : Math.min(12, (w.rect[3] - w.rect[1]) * 0.7)) * scale + 'px'
    n.onkeydown = e => { if (e.key === 'Escape') { n.value = w.value; n.blur() } if (e.key === 'Enter' && !w.multiline) n.blur() }
    n.onblur = () => { if (n.value !== w.value) { w.value = n.value; send(n.value) } }
  } else if (w.options) {
    n = el('select')
    if (!w.options.includes(w.value)) n.append(new Option(w.value || '', w.value))
    n.append(...w.options.map(o => new Option(o, o))); n.value = w.value
    n.onchange = () => { n.blur(); send(n.value) }
  } else {
    n = el('button', { type: 'button' }); n.onclick = () => { n.blur(); send(null) }
  }
  n.classList.add('field'); n.disabled = w.readOnly; n.ariaLabel = w.name || 'Form field'
  n.addEventListener('pointerdown', e => e.stopPropagation())
  return place(n, w.rect)
}

// Text box editor for new and existing notes.
function note (v, rect, a) {
  const st = style.text
  const size = a?.size || st.size; const color = a ? a.color : COLORS[st.color].slice(1)
  const t = el('textarea', { className: 'note', value: a?.text ?? '' })
  Object.assign(t.style, { left: rect[0] * scale + 'px', top: rect[1] * scale + 'px', fontSize: size * scale + 'px', color: css(color) })
  let done = false
  const finish = keep => {
    if (done) return
    done = true
    const text = t.value.trimEnd()
    const w = Math.max(t.scrollWidth, t.offsetWidth) / scale + 6; const h = Math.max(t.scrollHeight, t.offsetHeight) / scale + 4
    t.remove()
    const r = [rect[0], rect[1], rect[0] + w, rect[1] + h]
    if (!keep || text === (a?.text ?? '')) return repaint()
    if (!text) return run(() => edit('remove', [v.i, a.id], [v.i]))
    if (a) run(() => edit('change', [v.i, a.id, { text, rect: r }], [v.i]))
    else run(async () => { selected = { page: v.i, id: await edit('add', [v.i, { type: 'FreeText', rect: r, text, size, color }], [v.i]) }; setTool('select') })
  }
  t.onpointerdown = e => e.stopPropagation()
  t.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') finish(false); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) finish(true) }
  t.onblur = () => finish(true)
  v.over.replaceChildren(t); t.focus()
}

// ---------- dates ----------
// A one-line box for the text, moved in from the right and bottom edges of the page if needed.
function dateRect (i, x, y, text, size) {
  const ctx = el('canvas').getContext('2d'); ctx.font = `${size}px Helvetica, Arial, sans-serif`
  const w = ctx.measureText(text).width + 8; const h = size * 1.2 + 6
  const p = doc.info.pages[i]
  x = Math.max(0, Math.min(x, p.w - w)); y = Math.max(0, Math.min(y, p.h - h))
  return [x, y, x + w, y + h]
}

function addDate (v, at) {
  const { size, color } = style.date
  const text = format(new Date(), dateFormat())
  const spec = { type: 'FreeText', rect: dateRect(v.i, at[0], at[1] - size * 0.6, text, size), text, size, color: COLORS[color].slice(1) }
  run(async () => {
    selected = { page: v.i, id: await edit('add', [v.i, spec], [v.i]) }; setTool('select')
    toast('Added today’s date. Use “Change date” to pick another.')
  })
}

async function changeDate (v, a) {
  const was = parse(a.text, dateFormat()); if (!was) return
  const day = el('input', { type: 'date', name: 'date', value: toInput(was.date) })
  const pick = el('select', { name: 'format' }, ...FORMATS.map(([id]) => new Option('', id)))
  pick.value = was.id
  const show = () => { const d = fromInput(day.value) ?? was.date; for (const o of pick.options) o.textContent = format(d, o.value) }
  day.oninput = show; show()
  day.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#dialog').close('go') } }
  const r = await ask('Change the date', '', [['cancel', 'Cancel'], ['go', 'Change date']], el('label', {}, 'Date', day), el('label', {}, 'Format', pick))
  if (r.action !== 'go') return
  const d = fromInput(r.date)
  if (!d) throw new Error('Choose a date first.')
  localStorage.setItem('dateFormat', r.format)
  const text = format(d, r.format)
  if (text !== a.text) await edit('change', [v.i, a.id, { text, rect: dateRect(v.i, a.rect[0], a.rect[1], text, a.size) }], [v.i])
  else repaint()
}

// ---------- drawing on the page ----------
$('#pages').addEventListener('pointerdown', e => {
  const over = e.target.closest('.over'); if (!over || e.button) return
  const v = views[over.parentNode.dataset.i]
  const pt = m => { const b = over.getBoundingClientRect(); return [Math.min(b.width, Math.max(0, m.clientX - b.left)) / scale, Math.min(b.height, Math.max(0, m.clientY - b.top)) / scale] }
  const p = pt(e)
  const typing = document.activeElement?.matches('.note, .field')
  document.activeElement?.blur?.()
  e.preventDefault(); view.focus({ preventScroll: true })
  if (typing) return // The click only finishes the typing.

  if (tool === 'text') return note(v, [p[0], p[1] - style.text.size * 0.6])
  if (tool === 'date') return addDate(v, p)
  if (tool === 'place') {
    const w = Math.min(placing.w, doc.info.pages[v.i].w * 0.8); const h = w * placing.h / placing.w
    const spec = { type: 'Stamp', image: placing.bytes, rect: [p[0] - w / 2, p[1] - h / 2, p[0] + w / 2, p[1] + h / 2] }
    return run(async () => { selected = { page: v.i, id: await edit('add', [v.i, spec], [v.i]) }; setTool('select') })
  }

  if (selected || textSel) { selected = textSel = null; repaint() }
  over.setPointerCapture(e.pointerId)
  const color = COLORS[style[tool]?.color ?? 0].slice(1); const width = style[tool]?.size
  let move, end
  if (tool === 'draw') {
    const pts = [p]
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.classList.add('live'); svg.append(line); over.append(svg)
    line.setAttribute('style', `fill:none;stroke:${css(color)};stroke-width:${width * scale};stroke-linecap:round;stroke-linejoin:round`)
    move = m => { for (const c of m.getCoalescedEvents?.() ?? [m]) pts.push(pt(c)); line.setAttribute('points', pts.map(q => q.map(n => n * scale)).join(' ')) }
    end = () => pts.length > 1 && run(() => edit('add', [v.i, { type: 'Ink', strokes: [pts], color, width }], [v.i]))
  } else if (tool === 'box' || tool === 'redact') {
    const band = el('div', { className: 'rubber ' + tool }); over.append(band); let r = null
    move = m => { const q = pt(m); r = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]; place(band, r) }
    end = () => {
      if (!r || r[2] - r[0] < 3 || r[3] - r[1] < 3) return band.remove()
      run(() => edit('add', [v.i, { type: tool === 'box' ? 'Square' : 'Redact', rect: r, color, width }], [v.i]))
    }
  } else { // select or highlight text
    let last = null; let busy = false; let next = null; let work = Promise.resolve()
    const update = async q => {
      if (busy) { next = q; return }
      busy = true
      last = await engine('selectText', v.i, p, q).catch(() => null)
      textSel = last?.quads.length ? { page: v.i, ...last } : null
      paintOver(v); busy = false
      if (next) { const n = next; next = null; await update(n) }
    }
    let moved = false
    move = m => { const q = pt(m); if (moved || Math.hypot(q[0] - p[0], q[1] - p[1]) > 2) { moved = true; work = Promise.all([work, update(q)]) } }
    end = async () => {
      await work
      if (tool !== 'highlight' || !moved) return
      const quads = textSel?.quads; textSel = null; paintOver(v)
      if (quads) run(() => edit('add', [v.i, { type: 'Highlight', quads, color }], [v.i]))
      else toast('No text found there. If this is a scan, use Recognize text first.')
    }
  }
  over.onpointermove = move
  over.onpointerup = over.onpointercancel = () => { over.onpointermove = over.onpointerup = over.onpointercancel = null; end() }
})

document.addEventListener('copy', e => {
  if (textSel && !document.activeElement?.matches('input, textarea')) { e.clipboardData.setData('text/plain', textSel.text); e.preventDefault(); toast('Copied') }
})

// ---------- tools ----------
function setTool (t) {
  tool = t
  if (t !== 'select') selected = textSel = null
  document.body.dataset.mode = t
  document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t))
  const s = style[t]
  $('#options').hidden = !s
  $('#sizeWrap').hidden = !s?.size
  if (s) {
    $('#sizeName').textContent = s.name; $('#size').value = s.size ?? ''
    ;[...$('#colors').children].forEach((b, i) => b.setAttribute('aria-pressed', i === s.color))
  }
  repaint()
}
COLORS.forEach(([name, ...c], i) => {
  const b = el('button', { title: name, ariaLabel: name }); b.style.background = css(c); b.style.setProperty('--c', css(c))
  b.onclick = () => { style[tool].color = i; setTool(tool) }
  $('#colors').append(b)
})
$('#size').oninput = e => { const n = +e.target.value; if (n >= 1 && n <= 96 && style[tool]) style[tool].size = n }

async function toPlace (bytes, maxWidth, maxHeight = Infinity) {
  const bmp = await createImageBitmap(new Blob([bytes]))
  const w = Math.min(maxWidth, bmp.width * 0.75, maxHeight * bmp.width / bmp.height)
  placing = { bytes, w, h: w * bmp.height / bmp.width }
  setTool('place'); toast('Click on the page to place it')
}
const toolStart = {
  async image () { const [f] = await api.pick('image'); if (f) await toPlace(f.bytes, 260) },
  async sign () { const png = await openSignature(api); if (png) await toPlace(png, 170, 60) },
  async redact () { setTool('redact'); toast('Drag over what you want to remove, then apply') }
}
document.querySelectorAll('[data-tool]').forEach(b => { b.onclick = () => { const t = b.dataset.tool; toolStart[t] ? run(toolStart[t]) : setTool(t) } })

// ---------- page list ----------
const chosen = () => [...picked].sort((a, b) => a - b)
function showPicked () { views.forEach((v, i) => { v.thumb.classList.toggle('sel', picked.has(i)); v.thumb.ariaCurrent = i === current }) }
const thumbs = $('#thumbs')
thumbs.addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return
  const i = +li.dataset.i
  if (e.shiftKey) { picked = new Set(); for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) picked.add(k) } else if (e.ctrlKey || e.metaKey) {
    if (picked.has(i) && picked.size > 1) picked.delete(i); else picked.add(i)
    anchor = i
  } else { picked = new Set([i]); anchor = i }
  current = i; showPicked()
  views[i].node.scrollIntoView({ block: 'start' })
})
let dragging = false
const dropAt = e => {
  const li = e.target.closest?.('li'); if (!li) return views.length
  const b = li.getBoundingClientRect(); return +li.dataset.i + (e.clientY > b.top + b.height / 2 ? 1 : 0)
}
const clearDrop = () => thumbs.querySelectorAll('.before, .after').forEach(n => n.classList.remove('before', 'after'))
thumbs.addEventListener('dragstart', e => {
  const i = +e.target.closest('li').dataset.i
  if (!picked.has(i)) { picked = new Set([i]); anchor = current = i; showPicked() }
  dragging = true; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '')
})
thumbs.addEventListener('dragover', e => {
  if (!dragging) return
  e.preventDefault(); clearDrop()
  const at = dropAt(e); if (at < views.length) views[at].thumb.classList.add('before'); else views.at(-1).thumb.classList.add('after')
})
thumbs.addEventListener('dragend', () => { dragging = false; clearDrop() })
thumbs.addEventListener('drop', e => {
  if (!dragging) return
  e.preventDefault(); e.stopPropagation(); clearDrop(); dragging = false
  const at = dropAt(e); const mv = chosen(); const all = views.map((_, i) => i)
  const before = all.filter(i => i < at && !picked.has(i)); const after = all.filter(i => i >= at && !picked.has(i))
  const order = [...before, ...mv, ...after]
  if (order.every((v, i) => v === i)) return
  picked = new Set(mv.map((_, k) => before.length + k)); anchor = current = before.length
  clearFind(); run(() => edit('arrange', [order]))
})
view.addEventListener('scroll', () => {
  if (!doc) return
  const mid = view.getBoundingClientRect().top + 120
  const i = views.findIndex(v => v.node.getBoundingClientRect().bottom > mid)
  if (i >= 0 && i !== current) {
    current = i
    if (picked.size === 1) { picked = new Set([i]); anchor = i; showPicked(); views[i].thumb.scrollIntoView({ block: 'nearest' }) }
  }
}, { passive: true })

async function rotate (by) { clearFind(); await edit('rotate', [chosen(), by]) }

async function insert () {
  const files = await api.pick('insert')
  let at = Math.max(...picked) + 1; const first = at
  for (const f of files) {
    let password
    for (;;) {
      const r = await engine('insert', f.bytes, f.name, at, password)
      if (!r.needsPassword) { setInfo(r.info); at += r.result; break }
      password = await askPassword(f.name, r.wrong)
      if (password == null) break
    }
  }
  if (at === first) return
  clearFind(); picked = new Set(Array.from({ length: at - first }, (_, k) => first + k)); anchor = first
  build(); views[first].node.scrollIntoView()
  toast(`Added ${at - first} page${at - first === 1 ? '' : 's'}`)
}

const stem = () => doc.name.replace(/\.pdf$/i, '')
// Extracted files carry unapplied redaction marks too, so warn just like Save does.
async function marksOk () {
  return !doc.info.marks || await ask('Redactions are not applied yet', 'The marked content will still be in the new file.', [['cancel', 'Cancel'], ['go', 'Continue']]) === 'go'
}
async function split () {
  const n = views.length
  const a = await ask('Split into several PDFs', `This document has ${n} pages. The original stays as it is.`, [['cancel', 'Cancel'], ['go', 'Choose folder…']],
    el('label', {}, 'Pages in each file', el('input', { type: 'number', name: 'every', value: 1, min: 1, max: n })))
  if (a.action !== 'go' || !(await marksOk())) return
  const every = Math.max(1, Math.floor(+a.every) || 1); const files = []
  for (let s = 0; s < n; s += every) {
    const idx = Array.from({ length: Math.min(every, n - s) }, (_, k) => s + k); const pad = x => String(x).padStart(String(n).length, '0')
    files.push({ name: `${stem()} p${pad(s + 1)}${idx.length > 1 ? '-' + pad(s + idx.length) : ''}.pdf`, bytes: await engine('extract', idx) })
  }
  const saved = await api.saveMany(files)
  if (saved) toast(`Saved ${saved} files`)
}

// ---------- find ----------
function clearFind () { hits = []; hitAt = -1; $('#hits').textContent = ''; for (const id of ['#prev', '#next', '#markAll']) $(id).hidden = true }
async function find () {
  const q = $('#query').value
  clearFind()
  if (q.trim()) {
    hits = await engine('search', q); hitAt = hits.length ? 0 : -1
    for (const id of ['#prev', '#next', '#markAll']) $(id).hidden = !hits.length
    if (!hits.length) $('#hits').textContent = 'No matches'
  }
  go(0)
}
function go (by) {
  if (hits.length) {
    hitAt = (hitAt + by + hits.length) % hits.length
    const h = hits[hitAt]
    $('#hits').textContent = `${hitAt + 1} of ${hits.length}`
    view.scrollTop = views[h.page].node.offsetTop + bounds(h.quads[0])[1] * scale - view.clientHeight / 3
  }
  repaint()
}
let found = ''
$('#find').onsubmit = e => { e.preventDefault(); const q = $('#query').value; if (q === found && hits.length) go(1); else { found = q; run(find) } }
$('#query').oninput = e => { if (!e.target.value) { clearFind(); repaint() } }
$('#prev').onclick = () => go(-1)
$('#next').onclick = () => go(1)
$('#markAll').onclick = () => run(async () => {
  const pages = [...new Set(hits.map(h => h.page))]; const list = hits
  clearFind(); await edit('redactHits', [list], pages); toast(`Marked ${list.length} for redaction. Apply to remove them.`)
})

// ---------- redaction and OCR ----------
async function apply () {
  if (!doc.info.marks) return toast('Mark something with Redact first')
  const a = await ask('Permanently remove marked content?', 'Text, images, form values and comments under the marks are deleted, not just covered. You can undo until you close the file.',
    [['cancel', 'Cancel'], ['go', 'Apply redactions', 'danger']],
    el('label', {}, el('input', { type: 'checkbox', name: 'strictShapes', checked: true }), 'Also remove lines and shapes that touch a mark. Safest, but may remove table borders or backgrounds.'),
    el('label', {}, el('input', { type: 'checkbox', name: 'scrub', checked: true }), 'Also remove title, author, bookmarks and attachments.'))
  if (a.action !== 'go') return
  clearFind()
  const n = await edit('applyRedactions', [{ strictShapes: !!a.strictShapes, scrub: !!a.scrub }])
  toast(`Redacted ${n} page${n === 1 ? '' : 's'} and checked that no text remains under the marks`)
}

async function ocr () {
  const all = views.map((_, i) => i); const todo = []
  for (const i of all) if (!(await engine('hasText', i))) todo.push(i)
  if (!todo.length) return toast('Every page already has searchable text')
  const a = await ask('Recognize text in scanned pages', `${todo.length} of ${all.length} pages have no searchable text. Recognition runs on this computer, in English, and takes a few seconds per page.`,
    [['cancel', 'Cancel'], ['go', `Recognize ${todo.length} page${todo.length === 1 ? '' : 's'}`]])
  if (a !== 'go') return
  const bar = progress('Recognizing text…'); let words = 0; let done = 0
  try {
    await recognize(todo, {
      image: (i, s) => engine('png', i, s), size: i => doc.info.pages[i], cancelled: () => bar.cancelled,
      progress: f => bar.set((done + f) / todo.length, `Page ${done + 1} of ${todo.length}`),
      result: async (i, list) => { done++; words += list.length; if (list.length) await edit('addOcr', [i, list], [i]) }
    })
  } finally { bar.close() }
  toast(words ? `Found ${words} words on ${done} page${done === 1 ? '' : 's'}` : 'No text was found')
}

// ---------- commands ----------
const commands = {
  open: async () => open((await api.pick('open'))[0]),
  save: () => save(), saveAs: () => save(true),
  undo: async () => { clearFind(); await edit('undo', []) }, redo: async () => { clearFind(); await edit('redo', []) },
  zoomIn: () => zoom(scale * 1.2), zoomOut: () => zoom(scale / 1.2), fit: () => zoom(0, true),
  rotateLeft: () => rotate(-90), rotateRight: () => rotate(90), insert, split, apply, ocr,
  find: () => { $('#query').focus(); $('#query').select() },
  async extract () {
    if (!(await marksOk())) return
    const r = await api.saveAs(`${stem()} pages.pdf`, await engine('extract', chosen())); if (r) toast(`Saved ${r.name}`)
  },
  async deletePages () {
    if (picked.size === views.length) throw new Error('A PDF needs at least one page.')
    const keep = views.map((_, i) => i).filter(i => !picked.has(i)); const at = Math.min(...picked)
    clearFind(); picked = new Set([Math.min(at, keep.length - 1)]); current = anchor = [...picked][0]
    await edit('arrange', [keep]); toast('Deleted. Undo brings the pages back.')
  },
  async close () { if (await okToDiscard()) api.close() }
}
function command (id) {
  const f = document.activeElement
  // In a text box, undo belongs to the typing.
  if ((id === 'undo' || id === 'redo') && f?.matches('input, textarea')) return document.execCommand(id)
  if (!doc && !['open', 'close'].includes(id)) return
  if ($('#dialog').open) return
  f?.matches('.note, .field') && f.blur() // Commit typing first, so Save includes it.
  run(commands[id])
}
document.querySelectorAll('[data-cmd]').forEach(b => { b.onclick = () => command(b.dataset.cmd) })
api.onCommand(command)
api.onOpenFile(f => run(() => open(f)))

document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select') || $('#dialog').open) return
  if (e.key === 'Escape') { selected = null; if (doc) setTool('select') }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (selected) removeSelected(); else if (thumbs.contains(document.activeElement)) command('deletePages') }
})
document.addEventListener('dragover', e => { if (!dragging && e.dataTransfer.types.includes('Files')) e.preventDefault() })
document.addEventListener('drop', e => { const f = e.dataTransfer?.files[0]; if (f) { e.preventDefault(); run(async () => open(await api.dropped(f))) } })
let resizeTimer
new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (doc && fitted) zoom(0, true) }, 120) }).observe(view)

document.querySelectorAll('[data-doc]').forEach(b => { b.disabled = true })
$('#options').hidden = true
started.then(() => api.ready(), e => toast(e.message))
