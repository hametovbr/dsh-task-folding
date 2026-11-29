# 11 — Session task panel

Status: design accepted 2026-11-29; host and client halves implemented by milestone M9
([05](05-implementation-plan.md#m9--session-task-panel--implemented-2026-11-29-e2e-pending)); the live
browser E2E is still open.
The decision behind the data channel is [ADR 0010](adr/0010-task-panel-detail-channel.md); the host
facts it uses are in [02 §10](02-host-api.md#10-client) and [07 Q18](07-open-questions.md#q18).

## 1. Goal and non-goals

**Goal.** One page in the right Sidebar lists the tasks and subtasks of the current session with
their status, and lets the user open, per task, its summary and the exact list of steps that fell
inside its span.

**Non-goals**

- Replacing the composer dock. The dock stays a one-line glance (`showTaskBar`, [03 §9](03-architecture.md#9-client)).
- Cross-session task browsing. The panel is session-scoped like the tab that hosts it.
- Editing tasks, re-running folds, or deleting anything. The page is read-only.
- Showing implicit turn folds as tasks. They have no task record; v1 leaves them out ([07 Q18](#q18)).

## 2. Surface

A tab type in the host's native right Sidebar. Live client inspection on 2026-11-29 confirmed the
slot, its standard props and the registry contract; the registration round-trip itself is proven by
the browser E2E (M9 task 8), which has not run at the time of this document:

1. `ctx.sidebarRightTabs.register(definition)` declares the type: `id: 'dsh-task-folding:panel'`,
   `kind: 'task-folding'`, `title`, and a `guide` entry (title, description, order, icon).
2. `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-task-folding:panel' }, Panel)`
   supplies the body. The slot is keyed by the definition's `id`, is session-scoped, and its
   standard props already include `useProjection`, `sessionId`, `useSessions`, `useSession` and
   `useTrajectory`.

The bundle declares `@deepseek-ai/dsh-client-ui-sidebar-right` in `dsh.client.inject` (activation
order only; no module import). `dsh-better-sidebar` is not a dependency: its own types register in
the same native registry, so both sidebars show the page. A bridge into its bottom workbench is out
of scope for v1.

The dock is registered before the panel (both in the same client module) and keeps working when the
panel is closed.

## 3. Data

### 3.1 Projection state v3

`stateVersion` moves 2 → 3. New fields:

```ts
spanNodes: number   // surface nodes appended while the task was open; 0 before its first one
closedAt: number    // 1-based close ordinal; 0 until the task reaches a terminal status
```

plus `closedCount: number` on the state — how many tasks have become terminal, so the next `closedAt`
is `closedCount + 1`. A merged child is numbered before the parent it closed with, so a parent always
outranks its children in close order.

`spanNodes` is incremented in the surface-append row of the reducer for every open task that already
has `spanStart` (O(open stack) per event, unchanged order of magnitude). `closedAt` is written at the
transition to a terminal status — the fold commit, absorption, the below-floor/merged close, or the
durable delegate failure cap. The old checkpoint is discarded and the log replayed once — the
documented cost of a semantic change ([02 §3](02-host-api.md)).

### 3.2 Wire view v3

`view` keeps its current fields for the dock and adds:

```ts
type PanelTask = {
  id: string; title: string; parent: string | null; depth: number
  status: TaskStatus                       // projection vocabulary, 03 §4.2
  active: boolean                          // not terminal; the panel's binary status
  outcome: 'done' | 'failed' | 'abandoned' | null
  verdict: EndVerdict | null
  span: { beginCut: number | null; spanStart: number | null; endCut: number | null }  // -1 = absorbed
  endMsgSeq: number | null; endCallId: string | null   // where the summary lives, never the text
  fold: { index: number; nodeSeq: number | null; shadowedCount: number; shadowedTokens: number } | null
  estTokens: number; spanNodes: number; openedAt: number; reported: boolean
}

type View = {
  open: …; folding: …; recent: …            // unchanged, for the dock
  tasks: PanelTask[]                        // all non-terminal + the latest panelTaskLimit terminal,
                                            // by close order, rendered in creation order
  counts: { active: number; done: number; hidden: number }
  truncated: boolean                        // closed tasks left out by the limit
}
```

`tasks` is a pure function of the state; the view keeps its memoization (same reference until a
listed field changes).

The cut is by **close order**, not creation order: a long-running task that finishes last stays
listed even though it was created first. Ties keep creation order, so a parent is rendered before the
children it closed with (a parent closes no earlier than its children, so it is never the row the cut
drops). `counts.active` is every non-terminal task — a task closed with `queued`/`delegate` is still
waiting for its fold and counts as active; `counts.done` is every terminal task (`folded`,
`below-floor`, `merged`, `absorbed`, `failed`), including the ones the limit hides; `counts.hidden`
is `done` minus the terminal rows listed, which is what `truncated` announces. A guard test pins the bound: with 200 synthetic tasks and the default limit,
the serialized view stays under 64 KiB, so a publication on a task transition cannot turn into a
megabyte message.

`panelTaskLimit` is a new `Config` field: 0–500, default 30.

## 4. Detail channel

### 4.1 Where the detail comes from

The panel reads the session's event window through the session binding:

- `ctx.sessions.binding(sessionId).eventSource` — the contiguous durable window, `entries[i].event`;
- `session.loadThrough(seq)` — pages history back until the window covers `seq`.

The bridge to the outside world is the injection payload of the tab registration; the component
receives it as props, never a module import.

### 4.2 Presenter (pure, unit-tested)

One package-local chunk (`client.span-view.js`) exports pure functions and no React:

```ts
summaryOf(task: PanelTask, events: readonly SessionEvent[]): SummaryResult
indexSpan(task: PanelTask, events: readonly SessionEvent[], tasks?: readonly PanelTask[]):
  { rows: StepRow[], truncated: boolean }
coverage(events: readonly SessionEvent[], task: PanelTask): boolean
eventsOf(entries: SessionEventWindow['entries']): SessionEvent[]
pageSeqOf(task: PanelTask): number | null
```

- `summaryOf` resolves `eventAt(endMsgSeq)` → the `tool-call` block whose `id === endCallId` →
  `JSON.parse(arguments).summary`. It reads structured arguments, never model-facing text. It returns
  `{ kind: 'missing' }` while the task is active, `{ kind: 'delegate', fold: N }` when the verdict was
  `delegate` (the summary belongs to the generated fold node), and `{ kind: 'text', text }` otherwise.
- `indexSpan` walks the window entries whose `seq` lies in `(beginCut, endCut]` (for a folded task:
  the same range; shadowed nodes are still there, ADR 0010) and produces one row per event it lists:
  the surface nodes `{ seq, kind: 'user'|'assistant'|'tool-result', label, toolName? }`, the
  `tool/call` events that name them (`kind: 'tool-call'`), and one row per replacement node. A
  replacement is a `fold` row when one of the listed tasks records its seq as `fold.nodeSeq` — the row
  is named `<id> · <title>` from the view, never from the model-facing fold text — and a `compaction`
  row otherwise. The non-surface `compaction/summary` event gets no row of its own: one row per node,
  no duplication. A nested task's fold row names that task; its own span is shown when the child is
  expanded, not duplicated in the parent.
- Both functions are bounded: at most 400 rows per task, then `truncated: true` and the component
  renders the "first N steps" footer.

### 4.3 Paging and states

On first expand of a task, the component checks whether the window covers the task's span
(`coverage`: the window's first seq is at or below the span start and, for a closed task, its last seq
reaches `endCut`). If not, it calls `loadThrough(pageSeqOf(task))` and renders the loading state; on
failure it renders the error and a retry. The states the page must render instead of a blank list: `open-task` (no summary yet),
`delegate` (summary lives in the fold node), `history-loading`, `history-error`,
`history-unavailable` (`hasMore === false` and the span is still outside the window — a log that
starts after the task), `truncated`.

## 5. Behaviour

- **Tree.** `tasks` is rendered parent-first with depth indentation; a closed parent stays visible
  with its children. Status: binary (`active`/`done`) plus the exact `status`/`verdict` as the
  secondary badge ("folded", "below-floor", "merged", "absorbed", "failed", "waiting for fold").
- **Steps.** "Did this step fall into the task?" is answered by the span interval, exactly as
  `fold_recall`'s index answers it for the model. `spanNodes` gives the count before the window is
  read; the list itself is lazy.
- **Live.** A row of an open task updates on every publication of the wire view. While a task is
  expanded, the component subscribes to `eventSource` too, so the step list grows with the turn;
  closing the expansion releases the subscription.
- **Accessibility and style.** A list with expandable rows, `aria-expanded`, keyboard focus, no DOM
  writes outside the component, `--dsw-alias-*` tokens only, all copy through the locale service.
- **Locale.** `en` plus `ru` for this page; `npm run locale:gen` stays the source of the generated
  dictionary.

## 6. Failure modes

| Situation | Behaviour |
|---|---|
| No session projection service / no `taskFolding` value | The tab renders the "no tasks in this session" empty state; the dock behaves as before |
| `sidebarRightTabs` service absent (host older than the slot) | The client half registers only the dock and the settings card; the panel registration is skipped with one debug line |
| The session has no tasks | Empty state with one line of guidance; no paging attempted |
| The task is open | Steps from the window, no summary; the row says the task is still active |
| History not loaded and `loadThrough` fails | Error row with a retry button; the tree stays usable |
| A fold was committed by a delegate or the implicit turn fold | `delegate` summary state, or no task row at all (v1) |
| The wire view is truncated | A footer line "N older tasks are not listed" and a raised `panelTaskLimit` hint |

## 7. Tests and acceptance

Unit and property (host): reducer `spanNodes`, view bound and memoization, `stateVersion` 3 replay
equivalence. Client: the presenter over synthetic windows (summary resolution, span indexing, nested
fold rows, caps), the registration contract in the style of `test/client.test.js`, the locale
generator. E2E (`scripts/e2e-browser.js`): open the guide capsule, expand an active and a folded
task, assert the summary text equals the `task_end` argument and the step list equals the recall
index, reload the page and repeat on a folded task, and check the truncated footer.

Acceptance: every task and subtask of the session is listed with a correct binary status; the
summary shown equals the one the model wrote (or the delegate fold is named); the step list equals
what `fold_recall({ task })` lists for the same task; a task older than the opening window loads on
expand; no session event is appended; the dock's behaviour and the prompt budget are unchanged.

## 8. Milestone

The work is milestone M9 in [05](05-implementation-plan.md#m9--session-task-panel--planned): spike, host view, client panel,
presenter, paging, E2E, docs. The spike result that unblocked it is [07 Q18](07-open-questions.md#q18).
