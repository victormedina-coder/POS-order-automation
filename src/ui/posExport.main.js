// Arranque: componentes, usuario, marcas/sucursales y navegación entre vistas.
// Se carga al final; el resto de scripts ya registró sus propios eventos.

// ════════════════════════════════════════════════════════
// COMPONENTES
// ════════════════════════════════════════════════════════
dpInit('dp-from', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`)
dpInit('dp-to', TODAY_STR)
csInit('cs-store')
csInit('cs-brand')

// ── Indicador de usuario ──
fetch('/auth/me')
  .then(r => r.ok ? r.json() : null)
  .then(user => {
    const el = document.getElementById('nav-user')
    if (!user) {
      el.innerHTML = '<span class="nav-user-dot"></span><span>Dev mode</span>'
      return
    }
    // user.picture se asigna como atributo (no interpolado en innerHTML) para evitar XSS;
    // user.email se escapa con escapeHtml.
    const imgHtml = user.picture
      ? (() => { const img = document.createElement('img'); img.src = user.picture; img.alt = ''; return img.outerHTML })()
      : '<span class="nav-user-dot"></span>'
    el.innerHTML = `
      ${imgHtml}
      <span>${escapeHtml(user.email)}</span>
      <a href="/auth/logout" class="nav-logout" title="Cerrar sesión"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2"/><path d="M9 12h12l-3-3m0 6l3-3"/></g></svg></a>
    `
  })
  .catch(() => {})

// ════════════════════════════════════════════════════════
// SUCURSALES POR MARCA
// ════════════════════════════════════════════════════════
let locationLoadVersion = 0

// Al cambiar de marca la sucursal anterior se limpia y Consultar queda deshabilitado
// hasta que lleguen las nuevas (evita consultar con la sucursal de otra marca).
async function loadLocations(brandKey) {
  const version = ++locationLoadVersion
  locationsLoading = true
  document.getElementById('store').value = ''
  document.getElementById('cs-store-list').innerHTML = ''
  document.querySelector('#cs-store .cs-value').textContent = 'Cargando sucursales…'
  refreshConsultar()
  try {
    const { response, data } = await fetchJson(
      '/pos-export/locations' + (brandKey ? '?brand=' + encodeURIComponent(brandKey) : ''))
    if (version !== locationLoadVersion) return
    if (!response.ok) throw new Error('No se pudieron cargar las sucursales. Recarga la página para reintentar.')
    if (data.locations.length) {
      csSetOptions('cs-store', data.locations)
    } else {
      document.querySelector('#cs-store .cs-value').textContent = 'Sin sucursales'
      showError('La marca no tiene sucursales cargadas en el catálogo')
    }
  } catch (error) {
    if (version !== locationLoadVersion) return
    document.querySelector('#cs-store .cs-value').textContent = 'Error al cargar sucursales'
    showError(error.message)
  } finally {
    if (version === locationLoadVersion) {
      locationsLoading = false
      refreshConsultar()
    }
  }
}

// ── Marcas → selector de Exportar POS y selector independiente del Catálogo ──
fetchJson('/pos-export/brands')
  .then(({ data: { brands } }) => {
    if (!brands.length) {
      document.querySelector('#cs-brand .cs-value').textContent = 'Sin marcas'
      document.getElementById('catalog-brand').innerHTML = '<option value="">Sin marcas</option>'
      return
    }
    const enabledKeys = brands.map(b => b.key)
    const brandOptions = brands.map(b => ({ value: b.key, label: b.label }))

    const savedKey = localStorage.getItem('pos-brand')
    const initialKey = enabledKeys.includes(savedKey) ? savedKey : brands[0].key
    csSetOptions('cs-brand', brandOptions)
    csSelect('cs-brand', initialKey, false)
    localStorage.setItem('pos-brand', initialKey)
    loadLocations(initialKey)

    const catalogBrand = document.getElementById('catalog-brand')
    catalogBrand.innerHTML = brandOptions.map(option =>
      `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`
    ).join('')
    const savedCatalogKey = localStorage.getItem('pos-catalog-brand')
    catalogBrand.value = enabledKeys.includes(savedCatalogKey) ? savedCatalogKey : brands[0].key
    if (catalogLoaded) loadCatalogLocations()
  })
  .catch(() => showError('No se pudieron cargar las marcas. Recarga la página para reintentar.'))

// El catálogo tiene su propio selector de marca: este cambio solo afecta a Exportar POS.
function onBrandChange(newBrandKey) {
  localStorage.setItem('pos-brand', newBrandKey)
  resetExportResults()
  loadLocations(newBrandKey)
}

// Segundo listener sobre .cs-list (el de csInit ya actualiza el hidden #brand).
;(function watchBrandChange() {
  let prevBrandVal = document.getElementById('brand').value
  document.querySelector('#cs-brand .cs-list').addEventListener('click', e => {
    const opt = e.target.closest('.cs-option')
    if (!opt) return
    const newVal = opt.dataset.val
    if (newVal && newVal !== prevBrandVal) {
      prevBrandVal = newVal
      onBrandChange(newVal)
    }
  })
})()

// ════════════════════════════════════════════════════════
// NAVEGACIÓN ENTRE VISTAS (Exportar POS / Catálogo)
// ════════════════════════════════════════════════════════
function switchTab(tab) {
  document.querySelectorAll('.nav-tab').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === tab)
    if (el.dataset.tab === tab) el.setAttribute('aria-current', 'page')
    else el.removeAttribute('aria-current')
  })
  document.getElementById('view-export').classList.toggle('hidden', tab !== 'export')
  document.getElementById('view-catalog').classList.toggle('hidden', tab !== 'catalog')
  if (tab === 'catalog' && !catalogLoaded) loadCatalog()
}

document.querySelectorAll('.nav-tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab))
})

// Estado del sync al cargar; si hay corrida en curso, arranca el polling.
loadCatalogSyncStatus()
loadSyncRuns()
