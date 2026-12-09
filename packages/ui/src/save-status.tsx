import { Check, Loader2 } from 'lucide-react'

export type SaveStatusProps = {
  pending?: boolean
  /** Shows a check (say, for a few seconds after a save). */
  saved?: boolean
  error?: string | null
}

/** The small mark beside a field that writes: a spinner, a check, or a red `!`. */
export function SaveStatus({ pending, saved, error }: SaveStatusProps) {
  if (pending) {
    return (
      <span data-block="save-status" title="Saving">
        <Loader2 className="text-muted-foreground size-3.5 animate-spin" />
      </span>
    )
  }
  if (error) {
    return (
      <span data-block="save-status" role="alert" title={`Save failed: ${error}`} className="text-destructive text-xs font-semibold">
        !
      </span>
    )
  }
  if (saved) {
    return (
      <span data-block="save-status" title="Saved">
        <Check className="size-3.5 text-green-600" />
      </span>
    )
  }
  return null
}
