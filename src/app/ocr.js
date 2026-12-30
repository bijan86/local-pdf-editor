import Tesseract from './vendor/tesseract/tesseract.esm.min.js'

const at = p => new URL(p, location.href).href
const DPI = 300

export async function recognize (pages, { image, size, progress, result, cancelled }) {
  const worker = await Tesseract.createWorker('eng', 1, {
    workerPath: at('vendor/tesseract/worker.min.js'), corePath: at('vendor/tesseract-core'), langPath: at('vendor/lang'),
    workerBlobURL: false, cacheMethod: 'none', gzip: true,
    logger: m => { if (m.status === 'recognizing text') progress(m.progress) }
  })
  try {
    for (const i of pages) {
      if (cancelled()) return
      progress(0)
      const p = size(i)
      const s = Math.min(DPI / 72, Math.sqrt(25e6 / (p.w * p.h)))
      const { data } = await worker.recognize(new Blob([await image(i, s)], { type: 'image/png' }), {}, { blocks: true, text: false })
      const words = []
      for (const b of data.blocks ?? []) for (const para of b.paragraphs) for (const line of para.lines) {
        // Share the line's height so words sit on one baseline, unless the scan is skewed.
        const tallest = Math.max(...line.words.map(w => w.bbox.y1 - w.bbox.y0))
        const level = line.bbox.y1 - line.bbox.y0 < tallest * 1.6
        for (const w of line.words) {
          if (w.confidence < 30 || !w.text.trim()) continue
          const y = level ? line.bbox : w.bbox
          words.push({ text: w.text, rect: [w.bbox.x0 / s, y.y0 / s, w.bbox.x1 / s, y.y1 / s] })
        }
      }
      if (cancelled()) return
      await result(i, words)
    }
  } finally { await worker.terminate() }
}
