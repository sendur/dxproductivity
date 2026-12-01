import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../../shared/types'

/** Tracks the self-updater's status (installed Mac builds only). */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    window.api.update.status().then(setStatus)
    return window.api.update.onStatus(setStatus)
  }, [])
  return status
}
