(() => {
  const form = document.querySelector('[data-transaction-form]')
  if (!form) return
  const kind = form.querySelector('[data-transaction-kind]')
  const list = form.querySelector('[data-split-list]')

  function update() {
    const selectedKind = kind.value
    for (const panel of form.querySelectorAll('[data-kind-panel]')) {
      const visible = panel.dataset.kindPanel === 'transfer'
        ? selectedKind === 'transfer'
        : panel.dataset.kindPanel === 'project'
          ? selectedKind === 'expense'
        : panel.dataset.kindPanel === 'category'
          ? selectedKind === 'income' || selectedKind === 'expense'
          : selectedKind !== 'transfer'
      panel.hidden = !visible
      for (const control of panel.querySelectorAll('input, select, textarea')) control.disabled = !visible
    }
    for (const option of form.querySelectorAll('option[data-kind]')) {
      const allowed = option.dataset.kind === selectedKind
      option.hidden = !allowed
      option.disabled = !allowed
      if (!allowed && option.selected) option.selected = false
    }
  }

  form.querySelector('[data-add-split]')?.addEventListener('click', () => {
    const source = list.querySelector('[data-split-row]')
    if (!source) return
    const row = source.cloneNode(true)
    for (const field of row.querySelectorAll('input, select')) field.value = ''
    list.append(row)
    update()
  })
  list?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-split]')
    if (!button) return
    const rows = list.querySelectorAll('[data-split-row]')
    if (rows.length > 1) button.closest('[data-split-row]').remove()
  })
  kind.addEventListener('change', update)
  update()
})()
