// Utilidades y componentes compartidos. Scripts clásicos: comparten el ámbito global
// y se cargan en orden shared → export → catalog → sync → main.

// Escapado HTML contra XSS; null/undefined → cadena vacía.
function escapeHtml(str) {
  if (str == null) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const pad = n => String(n).padStart(2, '0')
const now = new Date()
const TODAY_STR = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`
const MAX_RANGE_DAYS = 93

const MONTHS_ES    = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']
const MONTHS_SHORT = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']

// ════════════════════════════════════════════════════════
// RED Y MENSAJES
// ════════════════════════════════════════════════════════

/**
 * fetch + JSON tolerante: un 502 con HTML (proxy) lanza un mensaje claro
 * en lugar de "Unexpected token <". Devuelve { response, data }.
 */
let sessionExpired = false

function throwIfSessionExpired(response, data) {
  if (response.status !== 401 || data.error !== 'SESSION_EXPIRED') return
  sessionExpired = true
  showError('Tu sesión caducó')
  throw new Error('Tu sesión caducó')
}

async function fetchJson(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: { 'X-Requested-With': 'XMLHttpRequest', ...options?.headers },
  })
  let data
  try {
    data = await response.json()
  } catch {
    throw new Error('El servidor respondió algo inesperado (HTTP ' + response.status + '). Intenta de nuevo en un momento.')
  }
  throwIfSessionExpired(response, data)
  return { response, data }
}

function showError(message) {
  const element = document.getElementById('error-banner')
  if (sessionExpired) element.innerHTML = 'Tu sesión caducó. <a href="/auth/google">Volver a iniciar sesión</a>'
  else element.textContent = message
  element.style.display = 'block'
}

function hideError() {
  if (sessionExpired) return
  document.getElementById('error-banner').style.display = 'none'
}

function apiErrorMessage(data, fallback) {
  if (typeof data.message === 'string' && data.message) return data.message
  if (typeof data.error === 'string' && data.error) return data.error
  if (data.error && typeof data.error === 'object' &&
      typeof data.error.message === 'string' && data.error.message) return data.error.message
  return fallback
}

// Pestañas con role=tab: flechas, Home y End mueven la selección.
function bindTabKeys(selector, activate) {
  const tabs = [...document.querySelectorAll(selector)]
  tabs.forEach(button => button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = tabs.indexOf(button)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    activate(tabs[next])
    tabs[next].focus()
  }))
}

// ════════════════════════════════════════════════════════
// CLOSE ALL POPUPS
// ════════════════════════════════════════════════════════
function closeAllPopups() {
  document.querySelectorAll('.custom-select.open, .date-picker.open')
    .forEach(el => el.classList.remove('open'))
}
document.addEventListener('click', e => {
  if (!e.target.closest('.custom-select, .date-picker')) closeAllPopups()
})

// ════════════════════════════════════════════════════════
// CUSTOM SELECT
// ════════════════════════════════════════════════════════
function csInit(id) {
  const el      = document.getElementById(id)
  const trigger = el.querySelector('.cs-trigger')
  const list    = el.querySelector('.cs-list')

  trigger.addEventListener('click', e => {
    e.stopPropagation()
    const wasOpen = el.classList.contains('open')
    closeAllPopups()
    if (!wasOpen) el.classList.add('open')
  })

  list.addEventListener('click', e => {
    const opt = e.target.closest('.cs-option')
    if (!opt) return
    csSelect(id, opt.dataset.val)
  })
}

/**
 * Popula un custom-select con opciones: string[] (cs-store) o {value,label}[] (cs-brand).
 */
function csSetOptions(id, options) {
  const list = document.querySelector(`#${id} .cs-list`)
  const normalized = options.map(opt =>
    typeof opt === 'string' ? { value: opt, label: opt } : opt
  )
  list.innerHTML = normalized.map(({ value, label }) => `
    <button type="button" class="cs-option" data-val="${escapeHtml(value)}" data-label="${escapeHtml(label)}">
      <span class="cs-check">✓</span>
      <span>${escapeHtml(label)}</span>
    </button>
  `).join('')
  if (normalized.length) csSelect(id, normalized[0].value, false)
}

/**
 * Selecciona una opción por su value. El trigger muestra el data-label
 * ("Ariat") aunque el hidden input guarde la clave ("ariat").
 * Depende de lastRows/exportLoading/resetExportResults (export.js).
 */
function csSelect(id, value, close = true) {
  if (id === 'cs-store' && document.getElementById('store').value !== value && (lastRows || exportLoading)) {
    resetExportResults()
  }
  let displayLabel = value
  document.querySelectorAll(`#${id} .cs-option`).forEach(opt => {
    const isSelected = opt.dataset.val === value
    opt.classList.toggle('selected', isSelected)
    if (isSelected && opt.dataset.label) displayLabel = opt.dataset.label
  })
  document.querySelector(`#${id} .cs-value`).textContent = displayLabel
  // hidden input: cs-store → store, cs-brand → brand
  const hidden = document.getElementById(id.replace('cs-', ''))
  if (hidden) hidden.value = value
  if (close) document.getElementById(id).classList.remove('open')
}

// ════════════════════════════════════════════════════════
// CUSTOM DATE PICKER
// ════════════════════════════════════════════════════════
const dpState = {}

function dpInit(id, defaultDate) {
  const [y, m] = defaultDate.split('-').map(Number)
  dpState[id] = { year: y, month: m - 1, selected: defaultDate }

  const el = document.getElementById(id)

  el.querySelector('.dp-trigger').addEventListener('click', e => {
    e.stopPropagation()
    const wasOpen = el.classList.contains('open')
    closeAllPopups()
    if (!wasOpen) el.classList.add('open')
  })
  el.querySelector('.dp-prev').addEventListener('click', e => {
    e.stopPropagation()
    dpChangeMonth(id, -1)
  })
  el.querySelector('.dp-next').addEventListener('click', e => {
    e.stopPropagation()
    dpChangeMonth(id, 1)
  })
  el.querySelector('.dp-grid').addEventListener('click', e => {
    e.stopPropagation()
    const cell = e.target.closest('.dp-cell:not(.dp-empty)')
    if (cell) dpSelect(id, cell.dataset.date)
  })

  dpSetDisplay(id, defaultDate)
  dpRender(id)
}

function dpSetDisplay(id, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  document.querySelector(`#${id} .dp-value`).textContent =
    `${pad(d)} ${MONTHS_SHORT[m-1]} ${y}`
  // hidden input: dp-from → date-from, dp-to → date-to
  const hidden = document.getElementById(id.replace('dp-', 'date-'))
  if (hidden) hidden.value = dateStr
}

function dpChangeMonth(id, delta) {
  const s = dpState[id]
  s.month += delta
  if (s.month > 11) { s.month = 0; s.year++ }
  if (s.month < 0)  { s.month = 11; s.year-- }
  dpRender(id)
}

function dpSelect(id, dateStr) {
  if (dpState[id].selected !== dateStr && (lastRows || exportLoading)) resetExportResults()
  dpState[id].selected = dateStr
  dpSetDisplay(id, dateStr)
  dpRender(id)
  document.getElementById(id).classList.remove('open')
}

function dpRender(id) {
  const { year, month, selected } = dpState[id]
  document.querySelector(`#${id} .dp-month-label`).textContent =
    `${MONTHS_ES[month]} ${year}`

  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7  // lunes primero
  const totalDays = new Date(year, month + 1, 0).getDate()

  const cells = []
  for (let i = 0; i < firstDow; i++) cells.push(null)
  for (let d = 1; d <= totalDays; d++) {
    const dateStr = `${year}-${pad(month+1)}-${pad(d)}`
    cells.push({ d, dateStr, isSelected: dateStr === selected, isToday: dateStr === TODAY_STR })
  }

  document.getElementById(`${id}-grid`).innerHTML = cells.map(c => {
    if (!c) return '<span class="dp-cell dp-empty"></span>'
    const cls = ['dp-cell', c.isSelected && 'selected', c.isToday && 'today'].filter(Boolean).join(' ')
    return `<button type="button" class="${cls}" data-date="${c.dateStr}">${c.d}</button>`
  }).join('')
}
