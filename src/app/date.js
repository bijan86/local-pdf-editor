// Date formats for the Date tool. No DOM here, so node can test it.
export const FORMATS = [['mdy', 'MM/DD/YYYY'], ['long', 'Month D, YYYY'], ['dmy', 'DD/MM/YYYY'], ['dlong', 'D Month YYYY'], ['iso', 'YYYY-MM-DD']]
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n, w = 2) => String(n).padStart(w, '0')

// Always the local day: toISOString would shift it around midnight.
export function format (d, id) {
  const y = pad(d.getFullYear(), 4); const m = d.getMonth(); const day = d.getDate()
  switch (id) {
    case 'long': return `${MONTHS[m]} ${day}, ${y}`
    case 'dmy': return `${pad(day)}/${pad(m + 1)}/${y}`
    case 'dlong': return `${day} ${MONTHS[m]} ${y}`
    case 'iso': return `${y}-${pad(m + 1)}-${pad(day)}`
    default: return `${pad(m + 1)}/${pad(day)}/${y}`
  }
}

// setFullYear, because new Date() reads years below 100 as 19xx. Impossible days roll over.
function make (y, m, day) { const d = new Date(2000, 0, 1); d.setFullYear(y, m, day); return d }

const month = name => MONTHS.indexOf(name)
const READ = {
  mdy: [/^(\d\d)\/(\d\d)\/(\d{4})$/, a => make(+a[3], a[1] - 1, +a[2])],
  long: [/^([A-Za-z]+) (\d\d?), (\d{4})$/, a => month(a[1]) < 0 ? null : make(+a[3], month(a[1]), +a[2])],
  dmy: [/^(\d\d)\/(\d\d)\/(\d{4})$/, a => make(+a[3], a[2] - 1, +a[1])],
  dlong: [/^(\d\d?) ([A-Za-z]+) (\d{4})$/, a => month(a[2]) < 0 ? null : make(+a[3], month(a[2]), +a[1])],
  iso: [/^(\d{4})-(\d\d)-(\d\d)$/, a => make(+a[1], a[2] - 1, +a[3])]
}

// { date, id } when the whole text is a date, else null. The preferred format wins a tie (01/02/2027).
export function parse (text, preferred) {
  const s = String(text).trim()
  for (const id of [preferred, ...FORMATS.map(f => f[0])]) {
    if (!Object.hasOwn(READ, id)) continue
    const [re, read] = READ[id]; const a = re.exec(s); const date = a && read(a)
    if (date && format(date, id) === s) return { date, id }
  }
  return null
}

export const toInput = d => format(d, 'iso') // for <input type=date>
export const fromInput = s => /^\d{4}-/.test(s) ? parse(s, 'iso')?.date ?? null : null
