import { ask, el } from './ui.js'

const KEY = 'signature' // Kept in this app's local storage only, until the user forgets it.
const toBytes = async url => new Uint8Array(await (await fetch(url)).arrayBuffer())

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
  const answer = ask('Draw your signature', 'Use a mouse, trackpad or pen. You can also use a picture of it.', [['cancel', 'Cancel'], ['file', 'Use a picture…'], ['use', 'Use signature']],
    pad, clear, el('label', {}, keep, 'Remember it on this computer'))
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
  if (!box) throw new Error('Draw a signature first.')
  const m = 4 * k; const [x, y] = [box[0] - m, box[1] - m]; const [w, h] = [box[2] - box[0] + 2 * m, box[3] - box[1] + 2 * m]
  const out = el('canvas', { width: w, height: h }); out.getContext('2d').drawImage(pad, -x, -y)
  const url = out.toDataURL('image/png')
  if (a.keep) localStorage.setItem(KEY, url)
  return toBytes(url)
}
