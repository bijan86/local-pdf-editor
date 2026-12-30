import * as mupdf from './vendor/mupdf/mupdf.js'
import { Engine } from './engine.js'

const engine = new Engine(mupdf)

self.onmessage = ({ data: { id, method, args } }) => {
  try {
    const value = engine[method](...args)
    const transfer = []
    if (value instanceof Uint8Array) transfer.push(value.buffer)
    if (value?.pixels) transfer.push(value.pixels.buffer)
    self.postMessage({ id, value }, transfer)
  } catch (e) {
    self.postMessage({ id, error: e?.message || String(e) })
  }
}
self.postMessage({ ready: true })
