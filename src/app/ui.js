export const $ = s => document.querySelector(s)
export function el (tag, props = {}, ...kids) { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n }

let timer
export function toast (text) {
  const t = $('#toast'); t.textContent = text; t.classList.add('on')
  clearTimeout(timer); timer = setTimeout(() => t.classList.remove('on'), 3800)
}

// Resolves to the action name, or { action, ...form values } when extra fields are passed.
export function ask (title, text, actions, ...extra) {
  const d = $('#dialog'); const form = d.querySelector('form')
  form.replaceChildren(el('h2', { textContent: title }), el('p', { textContent: text }), ...extra,
    el('menu', {}, ...actions.map(([value, label, cls], i) => el('button', { value, textContent: label, className: cls ?? (i === actions.length - 1 ? 'primary' : ''), type: 'button', onclick: () => d.close(value) }))))
  form.onsubmit = e => { e.preventDefault(); d.close(actions.at(-1)[0]) }
  d.returnValue = 'cancel'
  d.showModal()
  ;(form.querySelector('input:not([type=checkbox])') ?? form.querySelector('menu button:last-child')).focus()
  return new Promise(resolve => {
    d.onclose = () => {
      const action = d.returnValue || 'cancel'
      resolve(extra.length ? { action, ...Object.fromEntries(new FormData(form)) } : action)
      form.replaceChildren()
    }
  })
}

export async function askPassword (name, wrong) {
  const r = await ask(wrong ? 'That password didn’t work' : 'Password needed', `${name} is protected.`, [['cancel', 'Cancel'], ['go', 'Open']],
    el('input', { type: 'password', name: 'password', ariaLabel: 'Password' }))
  return r.action === 'go' ? r.password : null
}

export function progress (title) {
  const bar = el('progress', { max: 1, value: 0 }); const state = { cancelled: false, open: true }
  ask(title, 'Starting…', [['cancel', 'Stop']], bar).then(() => { if (state.open) state.cancelled = true })
  state.set = (f, text) => { bar.value = f; const p = $('#dialog p'); if (p && state.open) p.textContent = text }
  state.close = () => { state.open = false; if ($('#dialog').open) $('#dialog').close() }
  return state
}
