// All PDF work lives here. No DOM, no Electron: runs in a Web Worker in the app and in plain Node in tests.
// Coordinates are in points with the origin at the top left of the page as displayed.

const inside = (r, x, y) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]
const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const quadRect = q => [Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]),
  Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])]
const normRect = r => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]
const RESIZABLE = ['FreeText', 'Stamp', 'Square', 'Circle']
const MOVABLE = [...RESIZABLE, 'Ink', 'Line', 'Text']
const UNDO_BYTES = 600e6
const SAVE_OPTIONS = 'garbage=deduplicate,compress,encrypt=keep'

export class Engine {
  constructor (mupdf) { this.m = mupdf; this.doc = null; this.password = null; this._reset(null) }

  // Undo works on whole-file snapshots. MuPDF has a journal of its own, but saving
  // more than once corrupts it (undo then leaves the new content in place).
  _reset (bytes) { this.now = bytes; this.past = []; this.future = []; this.dirty = false }

  // ---------- open / save ----------
  _load (bytes, password) {
    const doc = this.m.Document.openDocument(bytes, 'application/pdf').asPDF()
    if (!doc) throw new Error('This file is not a PDF.')
    if (doc.needsPassword() && !(password != null && doc.authenticatePassword(password))) {
      return { needsPassword: true, wrong: password != null }
    }
    return { doc }
  }

  open (bytes, password) {
    const r = this._load(bytes, password)
    if (!r.doc) return r
    if (r.doc.countPages() < 1) throw new Error('This PDF has no pages.')
    this.doc?.destroy()
    this.doc = r.doc
    this.password = password ?? null
    this._reset(this._snapshot())
    return this.info()
  }

  info () {
    const d = this.doc
    const n = d.countPages()
    const pages = []
    let marks = 0
    for (let i = 0; i < n; i++) {
      const p = d.loadPage(i)
      const b = p.getBounds()
      pages.push({ w: b[2] - b[0], h: b[3] - b[1] })
      marks += p.getAnnotations().filter(a => a.getType() === 'Redact').length
    }
    return { pages, marks, canUndo: this.past.length > 0, canRedo: this.future.length > 0, dirty: this.dirty, encrypted: this.password != null }
  }

  _snapshot () { return this.doc.saveToBuffer('encrypt=keep').asUint8Array().slice() }

  _restore (bytes) {
    const { doc } = this._load(bytes, this.password)
    if (!doc) throw new Error('Could not reload the document.')
    this.doc.destroy()
    this.doc = doc
    this.now = bytes
  }

  // A separate document, so garbage collection never touches the one being edited.
  _copy () {
    const { doc } = this._load(this.now, this.password)
    if (!doc) throw new Error('Could not prepare the file for saving.')
    return doc
  }

  save () { return this._copy().saveToBuffer(SAVE_OPTIONS).asUint8Array().slice() }
  markSaved () { this.dirty = false; return this.info() }

  extract (indexes) {
    const d = this._copy()
    d.rearrangePages(indexes)
    return d.saveToBuffer(SAVE_OPTIONS).asUint8Array().slice()
  }

  // Runs fn as one undoable step. If it fails, the document is put back exactly as it was.
  _op (fn) {
    let result, next
    try { result = fn(); next = this._snapshot() } catch (e) { this._restore(this.now); throw e }
    this.past.push(this.now)
    this.now = next
    this.future = []
    this.dirty = true
    let total = this.past.reduce((n, b) => n + b.length, 0)
    while (this.past.length > 1 && total > UNDO_BYTES) total -= this.past.shift().length
    return { info: this.info(), result }
  }

  _step (from, to) {
    if (from.length) { to.push(this.now); this._restore(from.pop()); this.dirty = true }
    return this.info()
  }

  undo () { return this._step(this.past, this.future) }
  redo () { return this._step(this.future, this.past) }

  // ---------- viewing ----------
  render (i, scale) {
    const pix = this.doc.loadPage(i).toPixmap([scale, 0, 0, scale, 0, 0], this.m.ColorSpace.DeviceRGB, true, true)
    const out = { width: pix.getWidth(), height: pix.getHeight() }
    const src = pix.getPixels()
    const px = new Uint8ClampedArray(src.length)
    // Composite onto white: PDF pages are paper, not transparent.
    for (let k = 0; k < src.length; k += 4) {
      const w = 255 - src[k + 3]
      px[k] = src[k] + w; px[k + 1] = src[k + 1] + w; px[k + 2] = src[k + 2] + w; px[k + 3] = 255
    }
    out.pixels = px
    pix.destroy()
    return out
  }

  png (i, scale) {
    const pix = this.doc.loadPage(i).toPixmap([scale, 0, 0, scale, 0, 0], this.m.ColorSpace.DeviceRGB, false, false)
    const bytes = pix.asPNG().slice()
    pix.destroy()
    return bytes
  }

  text (i) { return this.doc.loadPage(i).toStructuredText('').asText() }

  selectText (i, p, q) {
    const st = this.doc.loadPage(i).toStructuredText('')
    return { quads: st.highlight(p, q, 2000), text: st.copy(p, q) }
  }

  search (needle) {
    const hits = []
    if (!needle.trim()) return hits
    for (let i = 0; i < this.doc.countPages(); i++) {
      for (const quads of this.doc.loadPage(i).search(needle, {})) hits.push({ page: i, quads })
    }
    return hits
  }

  // ---------- annotations ----------
  layer (i) {
    const page = this.doc.loadPage(i)
    const annots = page.getAnnotations().filter(a => a.getType() !== 'Popup').map(a => {
      const type = a.getType()
      const o = {
        id: a.getObject().asIndirect(), type, movable: MOVABLE.includes(type), resizable: RESIZABLE.includes(type),
        rect: type === 'FreeText' || type === 'Stamp' ? a.getRect() : a.getBounds()
      }
      if (type === 'FreeText') { const d = a.getDefaultAppearance(); o.text = a.getContents(); o.size = d.size; o.color = d.color }
      return o
    })
    const widgets = page.getWidgets().filter(w => !w.isPushButton() && w.getFieldType() !== 'signature').map(w => ({
      id: w.getObject().asIndirect(), rect: w.getBounds(), kind: w.getFieldType(), value: w.getValue(), name: w.getLabel() || w.getName(),
      readOnly: w.isReadOnly(), multiline: w.isText() && w.isMultiline(), password: w.isText() && w.isPassword(),
      maxLen: w.isText() ? w.getMaxLen() : 0, options: w.isChoice() ? w.getOptions() : null
    }))
    return { annots, widgets }
  }

  _find (page, id) {
    const a = page.getAnnotations().find(a => a.getObject().asIndirect() === id)
    if (!a) throw new Error('That item no longer exists.')
    return a
  }

  add (i, spec) {
    return this._op(() => {
      const page = this.doc.loadPage(i)
      const a = page.createAnnotation(spec.type)
      switch (spec.type) {
        case 'FreeText':
          a.setRect(normRect(spec.rect)); a.setBorderWidth(0)
          a.setDefaultAppearance('Helv', spec.size, spec.color); a.setContents(spec.text)
          break
        case 'Highlight': case 'Underline': case 'StrikeOut':
          a.setQuadPoints(spec.quads); a.setColor(spec.color)
          break
        case 'Ink':
          a.setInkList(spec.strokes); a.setColor(spec.color); a.setBorderWidth(spec.width)
          break
        case 'Square':
          a.setRect(normRect(spec.rect)); a.setColor(spec.color); a.setBorderWidth(spec.width)
          break
        case 'Stamp':
          a.setRect(normRect(spec.rect)); a.setStampImage(new this.m.Image(spec.image))
          a.setRect(normRect(spec.rect))
          break
        case 'Redact':
          if (spec.quads) a.setQuadPoints(spec.quads); else a.setRect(normRect(spec.rect))
          break
        default: throw new Error('Unknown item type')
      }
      a.update()
      if (spec.type === 'Stamp') this._upright(i, a)
      return a.getObject().asIndirect()
    })
  }

  // On a rotated page, turn an image back so it appears the right way up.
  _upright (i, a) {
    const rot = this.doc.findPage(i).getInheritable('Rotate')
    const t = (rot.isNumber() ? rot.asNumber() : 0) * Math.PI / 180
    const [c, s] = [Math.round(Math.cos(t)), Math.round(Math.sin(t))]
    if (c !== 1) a.getObject().get('AP', 'N').put('Matrix', [c, s, -s, c, 0, 0])
  }

  redactHits (hits) {
    return this._op(() => {
      for (const h of hits) {
        const a = this.doc.loadPage(h.page).createAnnotation('Redact')
        a.setQuadPoints(h.quads); a.update()
      }
    })
  }

  change (i, id, patch) {
    return this._op(() => {
      const a = this._find(this.doc.loadPage(i), id)
      const type = a.getType()
      if (patch.rect) {
        const r = normRect(patch.rect)
        if (RESIZABLE.includes(type) || type === 'Text') a.setRect(r)
        else {
          const b = a.getBounds()
          const mv = p => [p[0] + r[0] - b[0], p[1] + r[1] - b[1]]
          if (type === 'Ink') a.setInkList(a.getInkList().map(s => s.map(mv)))
          else if (type === 'Line') { const l = a.getLine(); a.setLine(mv(l[0]), mv(l[1])) }
        }
      }
      if (patch.text != null) a.setContents(patch.text)
      if (patch.size) a.setDefaultAppearance('Helv', patch.size, patch.color)
      // Redrawing a moved image resets its rotation, so put that back.
      const look = () => a.getObject().get('AP', 'N')
      const turn = type === 'Stamp' && look().get('Matrix').isArray() ? look().get('Matrix').asJS() : null
      a.update()
      if (turn) look().put('Matrix', turn)
    })
  }

  remove (i, id) {
    return this._op(() => { const p = this.doc.loadPage(i); p.deleteAnnotation(this._find(p, id)) })
  }

  setField (i, id, value) {
    return this._op(() => {
      const page = this.doc.loadPage(i)
      const w = page.getWidgets().find(w => w.getObject().asIndirect() === id)
      if (!w || w.isReadOnly()) return
      if (w.isText()) w.setTextValue(value)
      else if (w.isChoice()) w.setChoiceValue(value)
      else w.toggle()
      w.update()
      page.update()
    })
  }

  // ---------- pages ----------
  arrange (order) {
    if (!order.length) throw new Error('A PDF needs at least one page.')
    return this._op(() => this.doc.rearrangePages(order))
  }

  rotate (indexes, by) {
    return this._op(() => {
      for (const i of indexes) {
        const o = this.doc.findPage(i)
        const now = o.getInheritable('Rotate')
        o.put('Rotate', (((now.isNumber() ? now.asNumber() : 0) + by) % 360 + 360) % 360)
      }
    })
  }

  // Inserts a PDF or an image before page `at`.
  insert (bytes, name, at, password) {
    const isPdf = /\.pdf$/i.test(name)
    let src
    if (isPdf) {
      const r = this._load(bytes, password)
      if (!r.doc) return r
      src = r.doc
      // Copying pages between files drops annotations and fields, so draw them into the page first.
      src.bake(true, true)
    }
    return this._op(() => {
      if (isPdf) {
        const n = src.countPages()
        const map = this.doc.newGraftMap()
        for (let k = 0; k < n; k++) map.graftPage(at + k, src, k)
        return n
      }
      const img = new this.m.Image(bytes)
      const s = Math.min(1, 612 / img.getWidth(), 792 / img.getHeight())
      const w = img.getWidth() * s; const h = img.getHeight() * s
      const page = this.doc.addPage([0, 0, w, h], 0, { XObject: { Im0: this.doc.addImage(img) } }, `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`)
      this.doc.insertPage(at, page)
      return 1
    })
  }

  // ---------- redaction ----------
  // Permanently deletes text, image pixels, vector art, form values and annotations under every mark.
  applyRedactions ({ strictShapes = true, scrub = true } = {}) {
    return this._op(() => {
      const areas = []
      for (let i = 0; i < this.doc.countPages(); i++) {
        const page = this.doc.loadPage(i)
        const rects = page.getAnnotations().filter(a => a.getType() === 'Redact')
          .flatMap(a => { const q = a.getQuadPoints(); return q.length ? q.map(quadRect) : [a.getRect()] })
        if (!rects.length) continue
        for (const a of page.getAnnotations()) {
          if (a.getType() !== 'Redact' && rects.some(r => overlaps(r, a.getBounds()))) page.deleteAnnotation(a)
        }
        for (const w of page.getWidgets()) {
          if (!rects.some(r => overlaps(r, w.getBounds()))) continue
          // The value is stored on the field, which outlives the box on the page.
          for (let f = w.getObject(); f && !f.isNull(); f = f.get('Parent')) {
            for (const k of ['V', 'DV', 'RV', 'TU', 'Opt', 'I']) f.delete(k)
          }
          page.deleteAnnotation(w)
        }
        page.applyRedactions(true, 2, strictShapes ? 2 : 1, 0)
        page.getObject().delete('Thumb'); page.getObject().delete('PieceInfo')
        areas.push({ i, rects })
      }
      if (!areas.length) throw new Error('Nothing is marked for redaction.')

      const root = this.doc.getTrailer().get('Root')
      // Tagged PDFs keep a second copy of some text here.
      root.delete('StructTreeRoot'); root.delete('MarkInfo')
      if (root.get('AcroForm').isDictionary()) root.get('AcroForm').delete('XFA')
      if (scrub) {
        root.delete('Metadata'); root.delete('Outlines'); root.delete('PieceInfo')
        for (const n of Object.keys(this.doc.getEmbeddedFiles())) this.doc.deleteEmbeddedFile(n)
        const info = this.doc.getTrailer().get('Info')
        if (info.isDictionary()) { const keys = []; info.forEach((_, k) => keys.push(k)); keys.forEach(k => info.delete(k)) }
      }

      // Check the result rather than trust it.
      let left = 0
      for (const { i, rects } of areas) {
        this.doc.loadPage(i).toStructuredText('').walk({
          onChar: (c, _o, _f, _s, quad) => {
            if (!c.trim()) return
            const b = quadRect(quad)
            if (rects.some(r => inside(r, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2))) left++
          }
        })
      }
      if (left) throw new Error(`Redaction check failed: ${left} characters remained under the marks. Nothing was changed.`)
      return areas.length
    })
  }

  // ---------- OCR ----------
  // A little text over a picture (a page number stamped on a scan) still needs OCR.
  hasText (i) {
    let chars = 0; let images = 0
    this.doc.loadPage(i).toStructuredText('preserve-images').walk({ onChar: c => { if (c.trim()) chars++ }, onImageBlock: () => { images++ } })
    return chars > 20 || (chars > 0 && !images)
  }

  // words: [{ text, rect }] in page coordinates. Written as invisible text over the scan.
  addOcr (i, words) {
    return this._op(() => {
      const page = this.doc.loadPage(i)
      const obj = page.getObject()
      const font = new this.m.Font('Helvetica')
      let res = obj.getInheritable('Resources')
      if (!res.isDictionary()) res = this.doc.newDictionary()
      obj.put('Resources', res)
      let fonts = res.get('Font')
      if (!fonts.isDictionary()) { res.put('Font', this.doc.newDictionary()); fonts = res.get('Font') }
      fonts.put('OcrHelv', this.doc.addSimpleFont(font, 'Latin'))

      const inv = this.m.Matrix.invert(page.getTransform())
      const num = v => v.toFixed(3)
      let ops = 'q BT 3 Tr\n'
      for (const { text, rect } of words) {
        const bytes = toWinAnsi(text)
        if (!bytes.length) continue
        const size = Math.max(1, rect[3] - rect[1])
        let adv = 0
        for (const b of bytes) adv += font.advanceGlyph(font.encodeCharacter(b)) || 0.5
        const sx = (rect[2] - rect[0]) / (adv * size)
        // Text space -> displayed page -> PDF space, so rotated pages work too.
        const m = this.m.Matrix.concat([sx, 0, 0, -1, rect[0], rect[3] - size * 0.2], inv)
        const hex = [...bytes, 32].map(b => b.toString(16).padStart(2, '0')).join('')
        ops += `/OcrHelv ${num(size)} Tf ${m.map(num).join(' ')} Tm <${hex}> Tj\n`
      }
      ops += 'ET Q\n'

      const contents = this.doc.newArray()
      contents.push(this.doc.addStream('q\n', {}))
      const old = obj.get('Contents')
      if (old.isArray()) old.forEach(s => contents.push(s)); else if (!old.isNull()) contents.push(old)
      contents.push(this.doc.addStream('\nQ\n' + ops, {}))
      obj.put('Contents', contents)
    })
  }
}

const SMART = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '•': '*' }
function toWinAnsi (s) {
  return [...s].flatMap(c => [...(SMART[c] ?? c)]).map(c => c.charCodeAt(0)).filter(c => (c >= 32 && c < 127) || (c >= 160 && c < 256))
}
