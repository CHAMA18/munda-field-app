export function clock(iso?: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export function dayLabel(date = new Date()): string {
  return date.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

export function shortDate(iso?: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export function relative(iso?: string | null): string {
  if (!iso) return 'not yet'
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.round(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  return `${days} days ago`
}

/**
 * How long an item has been waiting at the desk, in whole minutes. Null when
 * neither timestamp is readable; a device clock ahead of the desk's makes the
 * wait negative, which reads as zero rather than a negative age.
 */
export function waitingMinutes(item: { receivedAt: string | null; createdAt: string | null }): number | null {
  const since = item.receivedAt ?? item.createdAt
  if (!since) return null
  const minutes = Math.floor((Date.now() - Date.parse(since)) / 60000)
  if (!Number.isFinite(minutes)) return null
  return Math.max(0, minutes)
}

export function waitingLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

export function durationLabel(km: number): string {
  const minutes = Math.round((km / 4.5) * 60)
  if (minutes < 60) return `${minutes} min walk`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} hr walk` : `${hours} hr ${rest} min walk`
}
