import type { UseMutationResult } from "@tanstack/react-query"
import { type RefObject, useEffect, useRef, useState } from "react"

import { Alert, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { describeError } from "@/lib/api/errors"

/**
 * Disconnect of a connected service, after asking. The Connect button that
 * replaces it takes focus (useFocusAfterDisconnect), which would otherwise
 * fall to <body>.
 */
export function DisconnectButton({
  service,
  description,
  disconnect,
  focusConnectRef,
  label = "Disconnect",
  keepLabel = "Keep connected",
}: {
  service: string
  /** What disconnecting means, shown in the question. */
  description: string
  disconnect: UseMutationResult<void, Error, void>
  /** Set while a confirmed Disconnect runs; cleared if it fails. */
  focusConnectRef: RefObject<boolean>
  /** The button's and the question's verb, and the answer that keeps it. */
  label?: string
  keepLabel?: string
}) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Button variant="outline" onClick={() => setAsking(true)}>
        {label}
      </Button>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !disconnect.isPending) setAsking(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {label} {service}?
            </AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {disconnect.error && (
            <Alert variant="destructive">
              <AlertTitle>{describeError(disconnect.error)}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{keepLabel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={disconnect.isPending}
              onClick={() => {
                focusConnectRef.current = true
                disconnect.mutate(undefined, {
                  onSuccess: () => setAsking(false),
                  onError: () => (focusConnectRef.current = false),
                })
              }}
            >
              {disconnect.isPending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** The ref of the Connect button, or of what stands in its place, which
 * takes focus if it appears because the user disconnected. */
export function useFocusAfterDisconnect<
  E extends HTMLElement = HTMLButtonElement,
>(focusConnectRef: RefObject<boolean>) {
  const connectButton = useRef<E>(null)
  // After every render: the component may have been there all along, with only
  // the button new (Add Google), so an effect on mount would miss it.
  useEffect(() => {
    if (!focusConnectRef.current || !connectButton.current) return
    focusConnectRef.current = false
    connectButton.current.focus()
  })
  return connectButton
}
