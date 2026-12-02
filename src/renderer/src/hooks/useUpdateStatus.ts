import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../../shared/types'

/** Tracks the self-updater's status (installed Mac builds only). */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    window.api.update.status().then(setStatus)
    return window.api.update.onStatus(setStatus)
  }, [])
  // Re-render every 30s so "checked 2 min ago" stays current.
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(id)
  }, [])
  return status
}
