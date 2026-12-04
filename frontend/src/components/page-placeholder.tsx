import type { ReactNode } from "react"

type PagePlaceholderProps = {
  title: string
  description: string
  children?: ReactNode
}

/** Temporary screen body until the feature's own issue (#15–#21) fills it in. */
export function PagePlaceholder({
  title,
  description,
  children,
}: PagePlaceholderProps) {
  return (
    <main className="flex min-h-svh flex-col gap-2 p-6">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-muted-foreground">{description}</p>
      {children}
    </main>
  )
}
