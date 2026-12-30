import test from 'node:test'
import assert from 'node:assert/strict'
import * as mupdf from 'mupdf'
import { Engine } from '../src/app/engine.js'

const has = (bytes, s) => Buffer.from(bytes).includes(s)
// Decompressed bytes of every object, to look for leaked content.
const expand = bytes => new mupdf.PDFDocument(bytes).saveToBuffer('decompress').asUint8Array().slice()

export function sample ({ pages = 3, encrypt } = {}) {
  const d = new mupdf.PDFDocument()
  const f = d.addSimpleFont(new mupdf.Font('Helvetica'))
  for (let i = 0; i < pages; i++) {
    d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { Font: { F1: f } },
      `BT /F1 18 Tf 72 700 Td (Page ${i + 1} account 123-45-6789 end) Tj 0 -40 Td (Keep this line) Tj ET`))
  }
  const field = d.addObject({ Type: d.newName('Annot'), Subtype: d.newName('Widget'), FT: d.newName('Tx'), T: d.newString('name'), V: d.newString('FIELDSECRET'), Rect: [72, 500, 300, 524], F: 4, DA: d.newString('/Helv 12 Tf 0 g') })
  d.findPage(0).put('Annots', [field])
  d.getTrailer().get('Root').put('AcroForm', d.addObject({ Fields: [field], DA: d.newString('/Helv 12 Tf 0 g'), DR: { Font: { Helv: f } } }))
  d.setMetaData('info:Title', 'TITLESECRET')
  return d.saveToBuffer(encrypt ? 'encrypt=aes-256,user-password=pw,owner-password=pw' : '').asUint8Array().slice()
}
const make = o => { const e = new Engine(mupdf); e.open(sample(o)); return e }
const labels = e => e.info().pages.map((_, i) => e.text(i).slice(5, 6)).join('')

test('reorder, delete, rotate, undo, redo', () => {
  const e = make()
  e.arrange([2, 0]); assert.equal(labels(e), '31')
  e.undo(); assert.equal(labels(e), '123')
  e.redo(); assert.equal(labels(e), '31')
  e.rotate([0], 90); assert.equal(e.info().pages[0].w, 792)
  e.rotate([0], -90); assert.equal(e.info().pages[0].w, 612)
  assert.throws(() => e.arrange([]))
})

test('merge keeps order and extract makes a standalone file', () => {
  const e = make()
  assert.equal(e.insert(sample({ pages: 2 }), 'b.pdf', 1).result, 2)
  assert.equal(labels(e), '11223')
  const out = new Engine(mupdf); out.open(e.extract([4, 0]))
  assert.equal(labels(out), '31')
  assert.equal(labels(e), '11223')
})

test('merging asks for a password when the other file has one', () => {
  const e = make()
  assert.equal(e.insert(sample({ encrypt: true }), 'b.pdf', 0).needsPassword, true)
  assert.equal(e.insert(sample({ encrypt: true }), 'b.pdf', 0, 'pw').result, 3)
})

test('annotations are saved, movable and removable', () => {
  const e = make()
  const id = e.add(0, { type: 'FreeText', rect: [100, 300, 300, 330], text: 'My note', size: 14, color: [1, 0, 0] }).result
  const ink = e.add(0, { type: 'Ink', strokes: [[[10, 10], [50, 50]]], color: [0, 0, 1], width: 2 }).result
  e.change(0, id, { rect: [150, 350, 350, 380] })
  const before = e.layer(0).annots.find(a => a.id === ink).rect
  e.change(0, ink, { rect: before.map(v => v + 100) })
  const r = new Engine(mupdf); r.open(e.save())
  const { annots } = r.layer(0)
  assert.deepEqual(annots.map(a => a.type), ['FreeText', 'Ink'])
  assert.equal(annots[0].text, 'My note')
  assert.equal(Math.round(annots[0].rect[0]), 150)
  assert.ok(Math.abs(annots[1].rect[0] - before[0] - 100) < 1)
  e.remove(0, id); assert.equal(e.layer(0).annots.length, 1)
})

test('form values survive saving', () => {
  const e = make()
  const w = e.layer(0).widgets[0]
  assert.equal(w.value, 'FIELDSECRET')
  e.setField(0, w.id, 'Jane')
  const r = new Engine(mupdf); r.open(e.save())
  assert.equal(r.layer(0).widgets[0].value, 'Jane')
})

test('password protection is kept on save', () => {
  const e = new Engine(mupdf); const bytes = sample({ encrypt: true })
  assert.equal(e.open(bytes).needsPassword, true)
  assert.equal(e.open(bytes, 'nope').wrong, true)
  assert.equal(e.open(bytes, 'pw').pages.length, 3)
  e.arrange([1])
  const r = new Engine(mupdf); const saved = e.save()
  assert.equal(r.open(saved).needsPassword, true)
  assert.equal(r.open(saved, 'pw').pages.length, 1)
})

test('redaction removes text, field values and metadata from the saved file', () => {
  const e = make()
  const hits = e.search('123-45-6789'); assert.equal(hits.length, 3)
  e.redactHits(hits)
  e.add(0, { type: 'Redact', rect: e.layer(0).widgets[0].rect })
  assert.equal(e.info().marks, 4)
  assert.ok(has(expand(e.save()), '123-45-6789'), 'marks alone do not remove anything')
  assert.equal(e.applyRedactions().result, 3)
  assert.equal(e.info().marks, 0)
  const out = expand(e.save())
  for (const s of ['123-45', '6789', 'FIELDSECRET', 'TITLESECRET']) assert.ok(!has(out, s), s + ' leaked')
  assert.match(e.text(0), /Keep this line/)
  e.undo(); assert.equal(e.search('123-45-6789').length, 3)
})

test('undo works across repeated saves', () => {
  const e = make()
  e.redactHits(e.search('123-45-6789')); e.save()
  e.applyRedactions(); e.save()
  e.undo(); assert.equal(e.search('123-45-6789').length, 3); e.save()
  e.redo(); assert.equal(e.search('123-45-6789').length, 0)
  e.undo(); e.undo(); assert.equal(e.info().marks, 0); assert.equal(e.info().canUndo, false)
})

test('a failed operation leaves the document untouched', () => {
  const e = make()
  assert.throws(() => e.insert(new Uint8Array([1, 2, 3]), 'broken.png', 1))
  assert.throws(() => e.applyRedactions())
  assert.equal(labels(e), '123'); assert.equal(e.info().canUndo, false)
})

test('images stay upright on rotated pages, also after moving', () => {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 20, 20], false); pix.clear(255)
  pix.getPixels().fill(0, 0, 20 * 10 * 3) // top half black, bottom half white
  const png = pix.asPNG().slice()
  for (const rot of [0, 90, 180, 270]) {
    const e = new Engine(mupdf); const d = new mupdf.PDFDocument()
    d.insertPage(-1, d.addPage([0, 0, 300, 300], rot, {}, '')); e.open(d.saveToBuffer('').asUint8Array().slice())
    const id = e.add(0, { type: 'Stamp', rect: [10, 10, 110, 110], image: png }).result
    for (const y of [0, 100]) {
      if (y) e.change(0, id, { rect: [10, 110, 110, 210] })
      const r = e.render(0, 1); const at = (px, py) => r.pixels[(py * r.width + px) * 4]
      assert.ok(at(60, y + 30) < 50 && at(60, y + 90) > 200, `rotation ${rot}, offset ${y}`)
    }
  }
})

for (const rot of [0, 90, 180, 270]) {
  test(`OCR text lands under the word, rotation ${rot}`, () => {
    const e = make(); if (rot) e.rotate([1], rot)
    e.addOcr(1, [{ text: 'Scanned', rect: [200, 400, 280, 416] }, { text: 'word’s', rect: [290, 400, 340, 416] }])
    const [h] = e.search('Scanned'); assert.equal(h.page, 1)
    const q = h.quads[0]
    assert.ok(Math.abs(q[0] - 200) < 2 && Math.abs(q[2] - 280) < 4, q.join())
    assert.ok(Math.min(q[1], q[5]) > 390 && Math.max(q[1], q[5]) < 426, q.join())
    assert.equal(e.search("Scanned word's").length, 1)
    e.redactHits([h]); e.applyRedactions()
    assert.equal(e.search('Scanned').length, 0)
  })
}
