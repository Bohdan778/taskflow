import { api, ApiError, type components } from "@/lib/api"

/**
 * Passkeys in the browser (#211): turning the server's options, whose binary
 * values travel as base64url, into what navigator.credentials takes, and the
 * PublicKeyCredential it gives back into the JSON the server reads. Done by
 * hand rather than with PublicKeyCredential.parseCreationOptionsFromJSON and
 * toJSON(), which older browsers lack.
 */

export type PasskeyStart = components["schemas"]["PasskeyStart"]

type Json = Record<string, unknown>

export function base64urlToBytes(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function bytesToBase64url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function descriptors(list: unknown): PublicKeyCredentialDescriptor[] {
  if (!Array.isArray(list)) return []
  return list.map((item: Json) => ({
    ...(item as object),
    type: "public-key",
    id: base64urlToBytes(item.id as string),
  })) as PublicKeyCredentialDescriptor[]
}

export function creationOptions(
  options: Json
): PublicKeyCredentialCreationOptions {
  const user = options.user as Json
  return {
    ...(options as object),
    challenge: base64urlToBytes(options.challenge as string),
    user: { ...(user as object), id: base64urlToBytes(user.id as string) },
    excludeCredentials: descriptors(options.excludeCredentials),
  } as PublicKeyCredentialCreationOptions
}

export function requestOptions(
  options: Json
): PublicKeyCredentialRequestOptions {
  return {
    ...(options as object),
    challenge: base64urlToBytes(options.challenge as string),
    allowCredentials: descriptors(options.allowCredentials),
  } as PublicKeyCredentialRequestOptions
}

function common(credential: PublicKeyCredential): Json {
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
  }
}

export function registrationJson(credential: PublicKeyCredential): Json {
  const response = credential.response as AuthenticatorAttestationResponse
  return {
    ...common(credential),
    response: {
      clientDataJSON: bytesToBase64url(response.clientDataJSON),
      attestationObject: bytesToBase64url(response.attestationObject),
      transports:
        typeof response.getTransports === "function"
          ? response.getTransports()
          : [],
    },
  }
}

export function authenticationJson(credential: PublicKeyCredential): Json {
  const response = credential.response as AuthenticatorAssertionResponse
  return {
    ...common(credential),
    response: {
      clientDataJSON: bytesToBase64url(response.clientDataJSON),
      authenticatorData: bytesToBase64url(response.authenticatorData),
      signature: bytesToBase64url(response.signature),
      userHandle: response.userHandle
        ? bytesToBase64url(response.userHandle)
        : undefined,
    },
  }
}

/** Whether this browser can make and use passkeys at all. */
export function passkeysSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential === "function" &&
    typeof navigator.credentials?.create === "function"
  )
}

/** Whether the browser offers passkeys in the email field's suggestions
 * (conditional mediation, autocomplete="username webauthn"). */
export async function autofillSupported(): Promise<boolean> {
  if (!passkeysSupported()) return false
  const check = (
    PublicKeyCredential as unknown as {
      isConditionalMediationAvailable?: () => Promise<boolean>
    }
  ).isConditionalMediationAvailable
  try {
    return (
      typeof check === "function" && (await check.call(PublicKeyCredential))
    )
  } catch {
    return false
  }
}

/**
 * The user closed the browser's dialog, it timed out, or another request
 * replaced it: nothing to tell them. Browsers give NotAllowedError for all of
 * these, on purpose, so a page cannot tell whether a passkey exists.
 */
export function isCancelled(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "AbortError")
  )
}

/** The device already has a passkey of this account (excludeCredentials). */
export function isAlreadyOnDevice(error: unknown): boolean {
  return error instanceof DOMException && error.name === "InvalidStateError"
}

/** Starts a passkey sign-in: options for any passkey of this site. */
export async function startPasskeyLogin(signal?: AbortSignal) {
  const { data } = await api.POST("/api/v1/auth/passkeys/login/options", {
    signal,
  })
  return data!
}

/**
 * Tells the password manager that this site no longer knows the passkey,
 * so it stops offering it (Chrome 132+, Safari 26; elsewhere nothing).
 */
async function forgetUnknown(rpId: unknown, credentialId: string) {
  const signal = (
    PublicKeyCredential as unknown as {
      signalUnknownCredential?: (options: {
        rpId: string
        credentialId: string
      }) => Promise<void>
    }
  ).signalUnknownCredential
  if (typeof signal !== "function" || typeof rpId !== "string") return
  try {
    await signal.call(PublicKeyCredential, { rpId, credentialId })
  } catch {
    // Only a hint to the password manager.
  }
}

/**
 * Signs in with a passkey: asks the browser for one and sends its answer.
 * With "conditional" the browser waits until the user picks a passkey from
 * the email field's suggestions, until `signal` aborts it. `onPicked` runs
 * once the user picked one, before its answer goes to the server. Gives the
 * access token, or null when the user picked none.
 */
export async function signInWithPasskey(
  mediation: "conditional" | "optional",
  signal: AbortSignal,
  onPicked?: () => void
): Promise<string | null> {
  const started = await startPasskeyLogin(signal)
  let credential: Credential | null
  try {
    credential = await navigator.credentials.get({
      publicKey: requestOptions(started.options),
      mediation,
      signal,
    })
  } catch (error) {
    if (isCancelled(error)) return null
    throw error
  }
  if (!(credential instanceof PublicKeyCredential)) return null
  onPicked?.()
  try {
    const { data } = await api.POST("/api/v1/auth/passkeys/login", {
      body: {
        ceremony: started.ceremony,
        credential: authenticationJson(credential),
      },
      signal,
    })
    return data!.access_token
  } catch (error) {
    if (error instanceof ApiError && error.code === "unknown_passkey") {
      await forgetUnknown(started.options.rpId, credential.id)
    }
    throw error
  }
}
