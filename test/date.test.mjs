import test from 'node:test'
import assert from 'node:assert/strict'
import { FORMATS, format, parse, toInput, fromInput } from '../src/app/date.js'

const day = new Date(2027, 2, 5)

test('writes every format', () => {
  assert.deepEqual(FORMATS.map(([id]) => format(day, id)), ['03/05/2027', 'March 5, 2027', '05/03/2027', '5 March 2027', '2027-03-05'])
  assert.equal(format(day, 'nope'), '03/05/2027')
})

test('reads back every format', () => {
  for (const [id] of FORMATS) {
    const r = parse(` ${format(day, id)} `, id)
    assert.equal(r.id, id); assert.equal(toInput(r.date), '2027-03-05')
  }
})

test('the preferred format decides an ambiguous date', () => {
  assert.equal(toInput(parse('01/02/2027', 'mdy').date), '2027-01-02')
  assert.equal(toInput(parse('01/02/2027', 'dmy').date), '2027-02-01')
  assert.equal(parse('01/02/2027', 'iso').id, 'mdy')
  assert.equal(parse('25/12/2027', 'mdy').id, 'dmy')
})

test('rejects impossible dates and ordinary text', () => {
  for (const s of ['02/31/2027', '31/02/2027', 'February 29, 2027', '2027-13-01', '', 'Jane Doe', 'Smarch 5, 2027', 'Signed 03/05/2027', '3/5/2027', 'March 05, 2027']) {
    assert.equal(parse(s, 'mdy'), null, s)
  }
})

test('keeps the local day late in the evening', () => {
  assert.equal(format(new Date(2027, 2, 5, 23, 59), 'iso'), '2027-03-05')
  assert.equal(format(new Date(2027, 2, 5, 0, 1), 'iso'), '2027-03-05')
})

test('date input values round trip', () => {
  assert.equal(toInput(fromInput('2028-02-29')), '2028-02-29')
  assert.equal(fromInput('2028-02-29').getDate(), 29)
  for (const s of ['', '2027-02-30', '03/05/2027', undefined]) assert.equal(fromInput(s), null)
})
