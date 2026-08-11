export function readText(value, { label, required = true, maxLength } = {}) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (required && normalized.length === 0) throw new Error(`${label} is required`)
  if (maxLength && normalized.length > maxLength) {
    throw new Error(`${label} must be ${maxLength} characters or fewer`)
  }
  return normalized || null
}

export function readId(value, label = 'Selection') {
  const normalized = typeof value === 'string' ? value.trim() : String(value ?? '')
  if (!/^[1-9]\d*$/.test(normalized)) throw new Error(`${label} is invalid`)
  return normalized
}

export function asArray(value) {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}
