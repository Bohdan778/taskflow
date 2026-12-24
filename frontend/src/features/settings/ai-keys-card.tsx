import { type FormEvent, type RefObject, useId, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  type AIProviderStatus,
  useAiProviders,
  useDeleteAiKey,
  useSaveAiKey,
} from "@/features/settings/ai-keys-api"
import {
  DisconnectButton,
  useFocusAfterDisconnect,
} from "@/features/settings/disconnect-button"
import { describeError } from "@/lib/api/errors"

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
})

/**
 * The user's own keys for the AI assistant's providers (#33, BYOK). A key
 * is typed here once: the server checks it with the provider, keeps it
 * encrypted and only ever shows its last characters.
 */
export function AiKeysCard() {
  const titleId = useId()
  const providers = useAiProviders()

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          AI assistant
        </CardTitle>
        <CardDescription>
          The assistant works with your own API key, so its use is billed to
          your account with the provider. TaskFlow keeps the key encrypted and
          never shows it again, only its last 4 characters.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <QueryState
          query={providers}
          errorTitle="Could not load the AI assistant's keys"
        >
          {(list) =>
            list.every((p) => !p.available && !p.connected) ? (
              <p className="text-muted-foreground">
                The AI assistant is not set up on this server.
              </p>
            ) : (
              list.map((p) => <ProviderKey key={p.provider} status={p} />)
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}

function ProviderKey({ status }: { status: AIProviderStatus }) {
  // Set when the element that will take focus is about to appear: the form
  // after a remove, Replace key after a save or a cancel. Otherwise focus
  // would fall to <body> with the element that had it.
  const focusFormRef = useRef(false)
  const focusReplaceRef = useRef(false)
  const inputRef = useFocusAfterDisconnect<HTMLInputElement>(focusFormRef)
  const replaceRef = useFocusAfterDisconnect(focusReplaceRef)
  const [replacing, setReplacing] = useState(false)
  // Announced in the status line, which stays while the forms come and go.
  const [notice, setNotice] = useState("")
  const [wasConnected, setWasConnected] = useState(status.connected)
  if (wasConnected !== status.connected) {
    setWasConnected(status.connected)
    setReplacing(false)
    if (!status.connected) setNotice("Key removed")
  }

  const saved = () => {
    focusReplaceRef.current = true
    setReplacing(false)
    setNotice("Key saved")
  }

  return (
    <div className="flex flex-col gap-3">
      {status.connected ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words">
            {status.name}: key ending in{" "}
            <span className="font-mono">{status.key_hint}</span>
            {status.updated_at &&
              `, saved ${dateFormat.format(new Date(status.updated_at))}`}
          </p>
          <div className="flex touch-targets flex-wrap items-start gap-2">
            {status.available && !replacing && (
              <Button
                ref={replaceRef}
                variant="outline"
                onClick={() => {
                  setNotice("")
                  setReplacing(true)
                }}
              >
                Replace key
              </Button>
            )}
            <RemoveKey status={status} focusFormRef={focusFormRef} />
          </div>
        </div>
      ) : status.available ? (
        <KeyForm
          status={status}
          inputRef={inputRef}
          onSaved={saved}
          onEdit={() => setNotice("")}
        />
      ) : (
        <p className="text-muted-foreground">
          {status.name} keys cannot be saved on this server.
        </p>
      )}
      {replacing && (
        <KeyForm
          status={status}
          autoFocus
          onSaved={saved}
          onCancel={() => {
            focusReplaceRef.current = true
            setReplacing(false)
          }}
        />
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {notice}
      </p>
    </div>
  )
}

function RemoveKey({
  status,
  focusFormRef,
}: {
  status: AIProviderStatus
  focusFormRef: RefObject<boolean>
}) {
  const remove = useDeleteAiKey(status.provider)
  return (
    <DisconnectButton
      service={`your ${status.name} key`}
      description="TaskFlow will forget the key, and the assistant will stop working until you add one again. The key itself stays active with the provider: revoke it there if you no longer use it."
      disconnect={remove}
      focusConnectRef={focusFormRef}
      label="Remove"
      keepLabel="Keep key"
    />
  )
}

function KeyForm({
  status,
  inputRef,
  autoFocus,
  onSaved,
  onEdit,
  onCancel,
}: {
  status: AIProviderStatus
  inputRef?: RefObject<HTMLInputElement | null>
  autoFocus?: boolean
  onSaved: () => void
  /** The user typed in the field. */
  onEdit?: () => void
  /** Replacing: the form can be left without saving. */
  onCancel?: () => void
}) {
  const inputId = useId()
  const errorId = useId()
  const descriptionId = useId()
  const [value, setValue] = useState("")
  const save = useSaveAiKey(status.provider)
  const invalid = save.isError

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const key = value.trim()
    if (!key) return
    save.mutate(key, {
      onSuccess: () => {
        setValue("")
        onSaved()
      },
    })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={inputId}>
          {onCancel ? `New ${status.name} API key` : `${status.name} API key`}
        </FieldLabel>
        <Input
          ref={inputRef}
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          autoFocus={autoFocus}
          placeholder="sk-ant-…"
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : descriptionId}
          onChange={(event) => {
            setValue(event.target.value)
            onEdit?.()
            if (save.isError) save.reset()
          }}
        />
        {invalid ? (
          <FieldError id={errorId}>{describeError(save.error)}</FieldError>
        ) : (
          <FieldDescription id={descriptionId}>
            Create a key in the Claude Console under API keys. TaskFlow checks
            it with Anthropic before saving, which costs nothing.
          </FieldDescription>
        )}
      </Field>
      <div className="flex touch-targets flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={!value.trim() || save.isPending}
          focusableWhenDisabled
        >
          {save.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {onCancel ? "Save new key" : "Save key"}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}
