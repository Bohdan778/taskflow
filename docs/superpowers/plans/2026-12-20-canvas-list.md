# Canvas list (#216) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the first Canvas screen. A Canvas item in the menu after Projects (lucide `Shapes`), a lazy route `/canvas` with a grid of the user's canvases (preview, name, item count, when it was edited), New canvas, and a menu per card: Rename, Duplicate, Delete with a confirmation that the tasks stay. Loading, empty and error states come from `QueryState`.

**Architecture:** a new module `frontend/src/features/canvas/`, built like `features/projects/`:

- `api.ts`: `canvasesKey = ["canvases"]`, `useCanvases()` (GET /canvases), `useCreateCanvas()`, `useUpdateCanvas(id)`, `useDuplicateCanvas()`, `useDeleteCanvas()`. Each write puts the server's answer into the list at once (last changed first, as the server orders it) and then reloads the list without waiting. The editor's key `["tasks", "canvas", id]` comes with #217 and is not touched here.
- `preview.ts`: `previewViewBox(rects)`, the SVG viewBox that fits the item rectangles with a margin and a minimum size, so one small card does not fill the preview.
- `edited.ts`: `editedLabel(updatedAt, tz, now)`: "Edited just now", "Edited 5 minutes ago", "Edited 2 hours ago" (same day), "Edited yesterday", else "Edited 5 Dec" (`shortDate` from tasks, the year when not this year). `itemsLabel(n)`: "1 item", "24 items".
- `canvas-preview.tsx`: the dotted background (CSS) and an SVG of the rectangles by kind; decorative (`aria-hidden`), the count is in text.
- `canvas-card.tsx`: a canvas in the grid. The name is plain text until #217 adds `/canvas/:canvasId`.
- `canvas-dialog.tsx`: New canvas and Rename: name (required, up to 100 characters, as `NAME_MAX` in `app/modules/canvases/models.py`) and description (`descriptionError`).
- `canvas-actions.tsx`: `useCanvasActions({ heading })`, like `useProjectActions`: the menu, the dialogs, a polite announcement, an alert for a failure. 404 says "This canvas no longer exists."; 409 `canvas_limit` shows the server's message.
- `canvases-page.tsx`: the page. Its empty state explains Canvas and has "Create your first canvas"; a non-empty grid ends with a dashed "New canvas" tile, as in the mockup.

The app: `NAV_ITEMS` gets Canvas after Projects, `routes.tsx` gets `canvas` in `pages` and the route `/canvas` (title "Canvas").

**Tech Stack:** React 19, React Router (data router, lazy routes), TanStack Query, Base UI dialogs from shadcn, Vitest + Testing Library.

**Spec:** issue #216, docs/canvas/spec.md 5.1, 5.2, 9, 10; mockup docs/canvas/images/01-canvas-list.svg.

## Global Constraints

- No new dependencies. Tokens and components already in the app (light and dark themes).
- No editor route: #217 adds `/canvas/:canvasId` and makes the name a link.
- Tests stub the API the way `src/test/projects.ts` does.

## Review Focus

1. The list after each write: created and duplicated canvases at the top, a renamed one replaced in place by the server's copy, a deleted one gone; no reload needed for any of it.
2. Dialogs cannot be closed while a write runs (a create would be sent twice).
3. The 100-canvas limit reads as the server's message, not "Something went wrong".

---

### Task 1: Pure helpers

**Files:** create `features/canvas/preview.ts`, `features/canvas/edited.ts` and their tests.

- [x] **Step 1:** Tests: the viewBox of no rectangles, of one card (the minimum size, centred), of a wide spread (margin around the bounding box); `editedLabel` for each band in Kyiv time, including yesterday across midnight and another year; `itemsLabel` for 0, 1 and 24.
- [x] **Step 2:** See them fail, write the helpers, see them pass.

### Task 2: API hooks, page, card, dialogs, actions

**Files:** create the rest of `features/canvas/`, `src/test/canvas.ts` (stub), `features/canvas/canvases-page.test.tsx`.

- [x] **Step 1:** Page tests: the cards with name, count and edited label; the empty state and its button; the error state; New canvas (validation, the new card at the top, the announcement); Rename; Duplicate; Delete after confirmation, Keep canvas keeps it; the 409 limit message; 404 on rename.
- [x] **Step 2:** See them fail, implement, see them pass.

### Task 3: Menu item and route

**Files:** modify `app/nav-items.ts`, `app/routes.tsx` and the lists in `app/protected-layout.test.tsx`, `app/routes.test.tsx`, `app/document-title.test.tsx`.

- [x] **Step 1:** Add Canvas to the lists in the tests, see them fail; add the item and the lazy route; see them pass.
- [x] **Step 2:** The whole frontend suite, `tsc -b`, `eslint`, `prettier --check`, the build and `check:chunks`.

### Task 4: Browser check and README

- [x] **Step 1:** Playwright (the official Docker image; Chromium cannot be downloaded here, so not `playwright-cli`) against `vite preview` with the API stubbed in the page: list, empty, error, every action, light and dark themes.
- [x] **Step 2:** README "Canvas": the list screen.
