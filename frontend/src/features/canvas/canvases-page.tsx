import { PlusIcon, ShapesIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useSettings } from "@/features/calendar/api"
import { useCanvases, type Canvas } from "@/features/canvas/api"
import { useCanvasActions } from "@/features/canvas/canvas-actions"
import { CanvasCard } from "@/features/canvas/canvas-card"
import { browserTimezone } from "@/lib/timezone"

const GRID = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"

function CanvasesSkeleton() {
  return (
    <LoadingState label="Loading canvases">
      <div className={GRID}>
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className="h-60 w-full" />
        ))}
      </div>
    </LoadingState>
  )
}

/**
 * The time now, again every minute: "Edited just now" turns into
 * "Edited 1 minute ago" while the page stays open.
 */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The last tile of the grid, as in the mockup: another way to New canvas. */
function NewCanvasTile({ onClick }: { onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-full min-h-60 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border text-sm transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="flex size-10 items-center justify-center rounded-full border bg-muted">
        <PlusIcon aria-hidden="true" className="size-5" />
      </span>
      <span className="font-semibold">New canvas</span>
      <span className="text-muted-foreground">Start from an empty board</span>
    </button>
  )
}

/**
 * /canvas: the user's canvases as cards, last changed first (spec 5.2), with
 * New canvas and a menu per card: Rename, Duplicate, Delete.
 */
export function CanvasesPage() {
  const canvases = useCanvases()
  const tz = useSettings().data?.timezone ?? browserTimezone()
  const now = useNow()
  const heading = useRef<HTMLHeadingElement>(null)
  const actions = useCanvasActions({ heading })

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight outline-none"
          >
            Canvas
          </h1>
          <p className="text-sm text-muted-foreground">
            Lay out tasks, notes and drawings on a free-form board.
          </p>
        </div>
        <Button onClick={actions.openNew}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          New canvas
        </Button>
      </div>
      {actions.elements}
      <QueryState
        query={canvases}
        errorTitle="Could not load canvases"
        loading={<CanvasesSkeleton />}
        isEmpty={(list) => list.length === 0}
        empty={
          <EmptyState
            icon={ShapesIcon}
            title="No canvases yet"
            description="A canvas is a free-form board: put your tasks on it, group them and see the whole plan at once. The tasks stay the same as in Tasks."
          >
            <Button onClick={actions.openNew}>
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              Create your first canvas
            </Button>
          </EmptyState>
        }
      >
        {(list: Canvas[]) => (
          <div className={GRID}>
            {/* role: display: contents may drop a list's role in some browsers. */}
            <ul role="list" aria-label="Canvases" className="contents">
              {list.map((canvas) => (
                <li key={canvas.id}>
                  <CanvasCard
                    canvas={canvas}
                    tz={tz}
                    now={now}
                    actions={actions.menuFor(canvas)}
                  />
                </li>
              ))}
            </ul>
            <NewCanvasTile onClick={actions.openNew} />
          </div>
        )}
      </QueryState>
    </main>
  )
}
