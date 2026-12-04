import { CircleAlertIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

/** An error about the whole form, announced when it appears. */
export function FormErrorAlert({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

/** Information for the user on arrival, such as an expired session. */
export function FormNotice({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <Alert role="status">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

type SubmitButtonProps = {
  pending: boolean
  label: string
  pendingLabel: string
}

/** Disabled with a spinner while the request runs, so it is sent only once. */
export function SubmitButton({
  pending,
  label,
  pendingLabel,
}: SubmitButtonProps) {
  return (
    <Button type="submit" size="lg" disabled={pending}>
      {pending ? (
        <>
          <Spinner data-icon="inline-start" aria-hidden="true" />
          {pendingLabel}
        </>
      ) : (
        label
      )}
    </Button>
  )
}
