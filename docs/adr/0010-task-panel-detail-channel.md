# 0010 — The session task panel reads details from the session event window

**Status:** Accepted (2026-11-29). Extends [0005](0005-durable-state-only.md): the projection stays the
only owner of task state, and this record settles how the Client reads what the state deliberately
does not carry — a task's summary and the exact list of steps inside its span. Design:
[11-task-panel.md](../11-task-panel.md). Not implemented yet; M9 builds it.

## Context

The plugin's only host→client channel is a projection wire view (`view(state)`), which the docs and
the DSH practices both call the way a Client gets derived session values. Two of the panel's three
data classes fit that channel badly:

- **Step list.** A step is a surface node inside the task's span. Its content lives in the session
  log; the projection state never holds it. A step index for every task is proportional to the whole
  session (hundreds of lines per task), so it cannot ride a value that is re-serialized to the browser
  whenever task state changes.
- **Summary.** The model writes it in the `task_end` arguments, which sit in the `assistant/message`
  inside the span. The projection stores the pointer (`endMsgSeq`, `endCallId`) and not the text, on
  purpose: copying it into the state would grow every checkpoint by the summary size per task.

The Client, however, already receives the whole durable log range it has loaded: the session binding
publishes a contiguous `SessionEventSource` window, and a page is `events.slice(cut, end)` of the
journal. Replaced (shadowed) events stay in that window — the Conversation layer hides them while
rendering, but it receives them. Two facts therefore matter: whether the transport keeps shadowed
events in a page, and whether the jump loader can walk back to a task older than the opening page.

## Options

1. **Everything in the wire view.** One owner, no client-side reading. Rejected: the checkpoint and
   the published view grow with the session's work, and a per-task step list cannot be bounded without
   silently losing tasks the user asked to see. It also re-introduces the summary text that §4.1
   deliberately keeps out of the state.
2. **Compact wire view + lazy read of the session event window** (chosen). The view carries the tree,
   statuses and the pointers a task needs (`span`, `endMsgSeq`, `endCallId`, `fold`); the Client
   resolves the summary from the `task_end` call arguments and the steps from the window's events by
   seq, paging back with `session.loadThrough(seq)` when the task is older than the loaded window.
3. **Host HTTP route** (`ctx.webServer.register`) plus `fetch`. The host would own recall logic and the
   state would not grow, but an HTTP route carries no Peer and would need its own authorization — a
   new trust boundary on a LAN-served GUI, against the plugin's no-runtime-I/O philosophy. Kept as the
   documented fallback if option 2 ever fails its evidence.
4. **Typert `@Remote`.** The host's own RPC, but it needs the Typert generator and decorators; this
   package is plain ES modules with no build step. Rejected.

## Decision

Option 2. The state and the wire view stay the only source of task truth; the Client gets a pure
*presenter* that reads specific events by seq and renders them. It derives no task state: the task it
renders comes from the view, and the events it reads are addressed by seqs the view names.

The view gains a bounded task list (all open tasks plus the latest `panelTaskLimit` closed ones) and
the projection gains one O(1) counter, `spanNodes`, so a task row can say how many steps it holds
without reading the log. `stateVersion` moves to 3 for that field; old checkpoints are discarded and
the log replayed once, as the projection contract requires.

## Evidence (M9.0 spike, host 0.2.2-rc.5, 2026-11-29)

Read paths, all read-only:

- `@deepseek-ai/dsh-api-session-controller/lib/types/history.js` `paginate()` returns
  `events.slice(cut, end)` and nothing else; only the **cut** is computed from message counts
  (`MESSAGE_TYPES` + `isAppendSurfaceEvent`) and the turn window. Nothing filters the page by surface.
- `@deepseek-ai/dsh-api-session-controller/src/client/sessions/session.ts` `installWindow()` stores the
  page verbatim: `assistantStream.replace(entries)` returns `[...entries]` (plus live chunks) and that
  list goes to `eventSource.replace(visible, hasMore)`.
- `ISession.loadThrough(seq)` pages backwards with `JUMP_PAGE_OPTIONS` until `baseSeq <= seq`, and
  `prependWindow` publishes the collected pages through the same `eventSource`.

Executable probe (`npm`-free, the installed `paginate` over a real journal, 1944 events, 62 folds):

| Fact | Value |
|---|---|
| Opening page range | seqs `481…1943`, 1463 events |
| Events in that range | 1463 — every event between the cut and the tail, no filtering |
| Folds fully inside the opening page | 50 of 62 |
| Oldest fold | target seq `14`; one jump page moved the base to `0` |
| Shadowed seqs of that fold covered by window + jump | 20 of 20 |

Every shadowed seq of every fold is still a durable event and is listed by its replacement's
`sourceEventSeqs` (a superset that also lists the checkpoint's own events, as [02 §2](02-host-api.md)
records). The probe script is kept outside the package (`M9` task 9.0); its numbers are what this ADR
rests on.

## Consequences

- No new session events, no new host service, no HTTP surface, no checkpoint growth proportional to
  task detail. The invariants in [03 §12](../03-architecture.md) stay as they are.
- The Client owns a presentation reader (summary extraction from the `task_end` arguments, step
  labelling, paging). It is pure and unit-tested; it must not be used to derive task state.
- A task older than the loaded window costs one `loadThrough` round-trip on first expand, and the
  panel must show the loading and error states instead of an empty list.
- Option 3 stays the fallback: if a host release ever drops shadowed events from pages or makes the
  jump loader unable to reach a span, the detail path moves to a host route and this record is
  superseded, not quietly amended.
