import { ask, el } from './ui.js'

const KEY = 'signature' // Kept in this app's local storage only, until the user forgets it.
const toBytes = async url => new Uint8Array(await (await fetch(url)).arrayBuffer())

// Handwriting fonts already on the computer (Mac, then Windows), with a preview size that evens them out.
const FONTS = [
  ['"Snell Roundhand", "Segoe Script", cursive', 24], ['"Savoye LET", "Gabriola", cursive', 34, 8],
  ['"Bradley Hand", "Ink Free", cursive', 21], ['"Brush Script MT", "Segoe Script", cursive', 27]
]

// The typed name on a transparent picture, cropped to the letters.
function written (name, font) {
  const out = el('canvas'); const ctx = out.getContext('2d'); const size = `200px ${font}`; const m = 20
  ctx.font = size
  const t = ctx.measureText(name)
  out.width = Math.ceil(t.actualBoundingBoxLeft + t.actualBoundingBoxRight) + 2 * m
  out.height = Math.ceil(t.actualBoundingBoxAscent + t.actualBoundingBoxDescent) + 2 * m
  ctx.font = size; ctx.fillStyle = '#10206b' // Resizing a canvas resets these.
  ctx.fillText(name, m + t.actualBoundingBoxLeft, m + t.actualBoundingBoxAscent)
  return out.toDataURL('image/png')
}

// Returns PNG or JPEG bytes, or null.
export async function openSignature (api) {
  const saved = localStorage.getItem(KEY)
  if (saved) {
    const img = el('img', { src: saved, alt: 'Saved signature' }); img.style.cssText = 'max-width:100%;max-height:130px;background:#fff;border-radius:8px;padding:8px'
    const a = await ask('Use your saved signature?', 'It is stored on this computer only.', [['cancel', 'Cancel'], ['forget', 'Forget it'], ['use', 'Use it']], img)
    if (a.action === 'use') return toBytes(saved)
    if (a.action !== 'forget') return null
    localStorage.removeItem(KEY)
  }

  const pad = el('canvas', { id: 'pad' })
  const clear = el('button', { type: 'button', textContent: 'Clear' })
  const keep = el('input', { type: 'checkbox', name: 'keep' })
  const typed = el('input', { type: 'text', id: 'sigName', name: 'typed', maxLength: 60, placeholder: 'Type your name', ariaLabel: 'Your name', autocomplete: 'off' })
  let mode = 'draw'; let font = 0
  const looks = FONTS.map(([family, size, drop = 0], i) => {
    const b = el('button', { type: 'button', ariaLabel: `Style ${i + 1}` })
    b.style.fontFamily = family; b.style.fontSize = size + 'px'; b.style.paddingTop = drop + 'px' // Savoye rides high.
    b.onclick = () => { font = i; show() }
    return b
  })
  const grid = el('div', { id: 'sigStyles', role: 'group', ariaLabel: 'Signature style' }, ...looks)
  const drawing = el('div', {}, pad, clear)
  const typing = el('div', { hidden: true }, typed, grid)
  const tabs = [['draw', 'sigDraw', 'Draw'], ['type', 'sigType', 'Type']].map(([value, id, label]) => {
    const b = el('button', { type: 'button', id, textContent: label })
    b.onclick = () => { mode = value; show(); if (mode === 'type') typed.focus() }
    return b
  })
  const tabRow = el('div', { className: 'tabs', role: 'group', ariaLabel: 'How to sign' }, ...tabs)
  const show = () => {
    drawing.hidden = mode !== 'draw'; typing.hidden = mode !== 'type'
    tabs.forEach((b, i) => b.setAttribute('aria-pressed', (i === 0) === (mode === 'draw')))
    looks.forEach((b, i) => { b.textContent = typed.value.trim() || 'Your name'; b.setAttribute('aria-pressed', i === font) })
  }
  typed.oninput = show
  show()

  const answer = ask('Add your signature', 'Draw it, or type your name. You can also use a picture of it.', [['cancel', 'Cancel'], ['file', 'Use a picture…'], ['use', 'Use signature']],
    tabRow, drawing, typing, el('label', {}, keep, 'Remember it on this computer'))
  drawing.closest('form').querySelector('menu button:last-child').focus() // Not the hidden name box.
  const ctx = pad.getContext('2d'); const k = 3
  pad.width = pad.clientWidth * k; pad.height = pad.clientHeight * k
  Object.assign(ctx, { lineWidth: 2.4 * k, lineCap: 'round', lineJoin: 'round', strokeStyle: '#10206b' })
  const at = e => { const b = pad.getBoundingClientRect(); return [(e.clientX - b.left) * k, (e.clientY - b.top) * k] }
  let last = null; let box = null
  const mark = ([x, y]) => { box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y] }
  pad.onpointerdown = e => { pad.setPointerCapture(e.pointerId); last = at(e); mark(last) }
  pad.onpointermove = e => {
    if (!last) return
    for (const c of e.getCoalescedEvents?.() ?? [e]) { const p = at(c); ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke(); last = p; mark(p) }
  }
  pad.onpointerup = pad.onpointercancel = () => { last = null }
  clear.onclick = () => { ctx.clearRect(0, 0, pad.width, pad.height); box = null }

  const a = await answer
  if (a.action === 'file') return (await api.pick('image'))[0]?.bytes ?? null
  if (a.action !== 'use') return null
  let url
  if (mode === 'type') {
    const name = typed.value.trim()
    if (!name) throw new Error('Type your name first.')
    url = written(name, FONTS[font][0])
  } else {
    if (!box) throw new Error('Draw a signature first.')
    const m = 4 * k; const [x, y] = [box[0] - m, box[1] - m]; const [w, h] = [box[2] - box[0] + 2 * m, box[3] - box[1] + 2 * m]
    const out = el('canvas', { width: w, height: h }); out.getContext('2d').drawImage(pad, -x, -y)
    url = out.toDataURL('image/png')
  }
  if (a.keep) localStorage.setItem(KEY, url)
  return toBytes(url)
}
