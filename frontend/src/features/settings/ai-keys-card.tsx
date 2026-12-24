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
            list.every((p) => !p.available) ? (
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
  const focusFormRef = useRef(false)
  const [replacing, setReplacing] = useState(false)
  const formRef = useFocusAfterDisconnect<HTMLInputElement>(focusFormRef)

  if (!status.connected) {
    return <KeyForm status={status} inputRef={formRef} />
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-words">
          {status.name}: key ending in{" "}
          <span className="font-mono">{status.key_hint}</span>
          {status.updated_at &&
            `, saved ${dateFormat.format(new Date(status.updated_at))}`}
        </p>
        <div className="flex touch-targets flex-wrap items-start gap-2">
          {!replacing && (
            <Button variant="outline" onClick={() => setReplacing(true)}>
              Replace key
            </Button>
          )}
          <RemoveKey status={status} focusFormRef={focusFormRef} />
        </div>
      </div>
      {replacing && (
        <KeyForm status={status} autoFocus onDone={() => setReplacing(false)} />
      )}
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
    />
  )
}

function KeyForm({
  status,
  inputRef,
  autoFocus,
  onDone,
}: {
  status: AIProviderStatus
  inputRef?: RefObject<HTMLInputElement | null>
  autoFocus?: boolean
  /** Replacing: the form goes away when saved or cancelled. */
  onDone?: () => void
}) {
  const inputId = useId()
  const errorId = useId()
  const descriptionId = useId()
  const [value, setValue] = useState("")
  const [justSaved, setJustSaved] = useState(false)
  const save = useSaveAiKey(status.provider)
  const invalid = save.isError

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const key = value.trim()
    if (!key) return
    save.mutate(key, {
      onSuccess: () => {
        setValue("")
        setJustSaved(true)
        onDone?.()
      },
    })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={inputId}>
          {onDone ? `New ${status.name} API key` : `${status.name} API key`}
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
            setJustSaved(false)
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
          {onDone ? "Save new key" : "Save key"}
        </Button>
        {onDone && (
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
        )}
        <p role="status" className="text-sm text-muted-foreground">
          {justSaved && "Key saved"}
        </p>
      </div>
    </form>
  )
}
