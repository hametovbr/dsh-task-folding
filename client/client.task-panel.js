/* global window */
// The panel half of dsh-task-folding (docs/11, ADR 0010): a right-Sidebar page that renders the
// session's task tree from the wire view and, for one expanded task at a time, its summary and the
// exact steps of its span. The tree, statuses and pointers come from the view; the text is read from
// the session event window by the seqs the view names. This component derives no task state, and it
// scans no more of the window than the one open task needs.
//
// It is a package-local chunk of `client/module.js`, fetched with
// `require.async('./client.task-panel.js')`. The host's chunk route serves a package-local file only
// when its name starts with `client.`. The presenter lives in its own chunk; the loader awaits the
// exports a chunk factory returns, so this factory may resolve after fetching it.

window.__ModuleLoader__.load({
  id: 'dsh-task-folding',
  chunk: 'client.task-panel.js',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** The Host projection key (host/domain/projection.js PROJECTION_KEY). */
    const PROJECTION_KEY = 'taskFolding'
    /** Stable empties: a fresh array every render would defeat the memoized rows. */
    const NO_TASKS = []
    const NO_COUNTS = { active: 0, done: 0, hidden: 0 }
    /** Stable empty index for an uncovered span. */
    const NO_ROWS = []

    /** The panel's own styles; only theme aliases carry colour (docs/11 §5). */
    const PANEL_CSS = `
.task-folding-panel {
  box-sizing: border-box;
  display: grid;
  gap: 10px;
  align-content: start;
  height: 100%;
  padding: 12px;
  overflow: auto;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.task-folding-panel-header {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  align-items: baseline;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.task-folding-panel-tree {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.task-folding-panel-row {
  box-sizing: border-box;
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  margin: 0;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.task-folding-panel-row:hover {
  background: var(--dsw-alias-bg-layer-2);
}
.task-folding-panel-row:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.task-folding-panel-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.task-folding-panel-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.task-folding-panel-status {
  flex: none;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.task-folding-panel-badge {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.task-folding-panel-meta {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.task-folding-panel-detail {
  display: grid;
  gap: 8px;
  margin: 2px 0 8px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.task-folding-panel-section-label {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.task-folding-panel-summary {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.task-folding-panel-note {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
}
.task-folding-panel-note-error {
  color: var(--dsw-alias-state-error-primary);
}
.task-folding-panel-steps {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.task-folding-panel-step {
  display: flex;
  gap: 8px;
  align-items: baseline;
}
.task-folding-panel-step-seq {
  flex: none;
  min-width: 48px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.task-folding-panel-step-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
.task-folding-panel-footer {
  display: grid;
  gap: 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.task-folding-panel-retry {
  justify-self: start;
  padding: 2px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
`

    /**
     * The exact projection status or fold verdict as the secondary badge (docs/11 §5): the binary
     * status says active/done, the badge says why. Nothing is shown for a task that is only open.
     *
     * @param {any} task
     * @param {(key: string, params?: Record<string, string | number>) => string} t
     * @returns {string | undefined}
     */
    function badgeOf(task, t) {
      if (task.active) {
        if (task.status === 'queued' || task.status === 'delegate') return t('panel.badge.' + task.status)
        return undefined
      }
      return t('panel.badge.' + task.status)
    }

    /** @param {any} task */
    function taskLabel(task) {
      return task.id + ' · ' + task.title
    }

    return require.async('./client.span-view.js').then((presenter) => {
      const { summaryOf, indexSpan, coverage, eventsOf, pageSeqOf } = presenter

      /**
       * The localized line of one step row: the kind word from the locale and, when the presenter
       * resolved one, the tool name or the fold's task name as data after it.
       *
       * @param {any} row
       * @param {(key: string, params?: Record<string, string | number>) => string} t
       * @returns {string}
       */
      function stepCopy(row, t) {
        const kind = t('panel.step.' + row.kind)
        const detail = row.toolName === undefined ? row.label : row.toolName
        return detail === undefined || detail === '' ? kind : kind + ': ' + detail
      }

      /**
       * The summary section of one expanded task.
       *
       * @param {any} props
       * @returns {any}
       */
      function SummarySection(props) {
        const { task, summary, t } = props
        const children = [
          h(
            'h4',
            { key: 'label', className: 'task-folding-panel-section-label' },
            t('panel.section.summary'),
          ),
        ]
        if (task.active) {
          children.push(
            h('p', { key: 'pending', className: 'task-folding-panel-note' }, t('panel.summary.pending')),
          )
        } else if (summary.kind === 'text') {
          children.push(h('p', { key: 'text', className: 'task-folding-panel-summary' }, summary.text))
        } else if (summary.kind === 'delegate') {
          children.push(
            h(
              'p',
              { key: 'delegate', className: 'task-folding-panel-note' },
              summary.fold === null
                ? t('panel.summary.delegatePending')
                : t('panel.summary.delegate', { fold: summary.fold }),
            ),
          )
        } else {
          children.push(
            h('p', { key: 'missing', className: 'task-folding-panel-note' }, t('panel.summary.missing')),
          )
        }
        return h('section', { className: 'task-folding-panel-summary-section' }, children)
      }

      /**
       * The step list of one expanded task, with the truncation footer.
       *
       * @param {any} props
       * @returns {any}
       */
      function StepsSection(props) {
        const { task, index, t } = props
        const children = [
          h(
            'h4',
            { key: 'label', className: 'task-folding-panel-section-label' },
            t('panel.section.steps', { n: task.spanNodes }),
          ),
        ]
        if (index.rows.length === 0) {
          children.push(
            h('p', { key: 'empty', className: 'task-folding-panel-note' }, t('panel.steps.empty')),
          )
        } else {
          children.push(
            h(
              'ol',
              { key: 'rows', className: 'task-folding-panel-steps' },
              index.rows.map((row) =>
                h(
                  'li',
                  { key: row.seq, className: 'task-folding-panel-step', 'data-kind': row.kind },
                  h('span', { className: 'task-folding-panel-step-seq' }, '#' + String(row.seq)),
                  h('span', { className: 'task-folding-panel-step-label' }, stepCopy(row, t)),
                ),
              ),
            ),
          )
        }
        if (index.truncated) {
          children.push(
            h(
              'p',
              { key: 'truncated', className: 'task-folding-panel-note' },
              t('panel.steps.truncated', { n: index.rows.length }),
            ),
          )
        }
        return h('section', { className: 'task-folding-panel-steps-section' }, children)
      }

      /** The history state row: loading, error with retry, or an unavailable log (docs/11 §4.3). */
      function HistoryState(props) {
        const { phase, onRetry, t } = props
        if (phase === 'error') {
          return h(
            'div',
            { className: 'task-folding-panel-history', role: 'status' },
            h(
              'p',
              { className: 'task-folding-panel-note task-folding-panel-note-error' },
              t('panel.history.error'),
            ),
            h(
              'button',
              { type: 'button', className: 'task-folding-panel-retry', onClick: onRetry },
              t('panel.retry'),
            ),
          )
        }
        if (phase === 'unavailable' || phase === 'done') {
          return h(
            'p',
            { className: 'task-folding-panel-note', role: 'status' },
            t('panel.history.unavailable'),
          )
        }
        return h('p', { className: 'task-folding-panel-note', role: 'status' }, t('panel.history.loading'))
      }

      /**
       * One expanded task: the summary and the span's steps, loaded lazily. The event window is read
       * through `useSyncExternalStore`, so the list grows with the turn while it stays expanded and
       * the subscription is released when the row collapses (this component unmounts).
       *
       * @param {any} props
       * @returns {any}
       */
      function TaskDetail(props) {
        const { task, tasks, binding, t } = props
        const source = binding.eventSource
        const subscribe = React.useCallback((listener) => source.subscribe(listener), [source])
        const getSnapshot = React.useCallback(() => source.getSnapshot(), [source])
        const eventWindow = React.useSyncExternalStore(subscribe, getSnapshot)
        const events = React.useMemo(() => eventsOf(eventWindow.entries), [eventWindow])
        const covered = coverage(events, task)
        const [phase, setPhase] = React.useState('idle')
        const [attempt, setAttempt] = React.useState(0)
        // A page that resolves after the row collapsed must not write state: the effect cannot own the
        // request's lifetime, because a window publication during the load may re-run the effect.
        const alive = React.useRef(true)
        React.useEffect(() => {
          alive.current = true
          return () => {
            alive.current = false
          }
        }, [])
        React.useEffect(() => {
          if (covered || phase !== 'idle') return
          // `loadThrough` pages history back; a log that starts after the task cannot be paged to it.
          if (eventWindow.hasMore === false) {
            setPhase('unavailable')
            return
          }
          const target = pageSeqOf(task)
          if (target === null || typeof binding.session.loadThrough !== 'function') {
            setPhase('unavailable')
            return
          }
          setPhase('loading')
          // A released binding throws synchronously; that is the same failed page as a rejected load.
          try {
            binding.session.loadThrough(target).then(
              () => {
                if (alive.current) setPhase('done')
              },
              () => {
                if (alive.current) setPhase('error')
              },
            )
          } catch {
            setPhase('error')
          }
        }, [attempt, binding, covered, eventWindow, phase, task])
        const summary = React.useMemo(() => summaryOf(task, events), [task, events])
        const index = React.useMemo(
          () => (covered ? indexSpan(task, events, tasks) : { rows: NO_ROWS, truncated: false }),
          [covered, events, task, tasks],
        )
        const retry = () => {
          setPhase('idle')
          setAttempt((value) => value + 1)
        }
        // A summary that is merely not loaded yet must not read as "missing" (docs/11 §4.3), so the
        // summary section appears with the steps once the window covers the span; an active task can
        // state that its summary is pending at once.
        const children = []
        if (covered) {
          children.push(h(SummarySection, { key: 'summary', task, summary, t }))
          children.push(h(StepsSection, { key: 'steps', task, index, t }))
        } else {
          if (task.active) children.push(h(SummarySection, { key: 'summary', task, summary, t }))
          children.push(h(HistoryState, { key: 'history', phase, onRetry: retry, t }))
        }
        return h('div', { className: 'task-folding-panel-detail' }, children)
      }

      /**
       * One row of the task tree: a button that expands the task on click or from the keyboard
       * (a `<button>` handles Enter and Space), and the detail body while it is expanded.
       *
       * @param {any} props
       * @returns {any}
       */
      function TaskRow(props) {
        const { task, tasks, binding, expanded, onToggle, t } = props
        const badge = badgeOf(task, t)
        const button = h(
          'button',
          {
            type: 'button',
            className: 'task-folding-panel-row',
            'aria-expanded': expanded,
            'aria-label': expanded
              ? t('panel.collapse', { id: task.id })
              : t('panel.expand', { id: task.id }),
            'data-status': task.status,
            style: { paddingInlineStart: String(10 + task.depth * 14) + 'px' },
            onClick: () => onToggle(task.id),
          },
          h('span', { className: 'task-folding-panel-chevron', 'aria-hidden': 'true' }, expanded ? '▾' : '▸'),
          h('span', { className: 'task-folding-panel-title' }, taskLabel(task)),
          h(
            'span',
            { className: 'task-folding-panel-status' },
            t(task.active ? 'panel.status.active' : 'panel.status.done'),
          ),
          badge === undefined ? null : h('span', { className: 'task-folding-panel-badge' }, badge),
          h(
            'span',
            { className: 'task-folding-panel-meta' },
            t('panel.section.steps', { n: task.spanNodes }),
          ),
        )
        return h(
          'li',
          { className: 'task-folding-panel-item', 'data-task': task.id },
          button,
          expanded ? h(TaskDetail, { task, tasks, binding, t }) : null,
        )
      }

      /** The panel shell: its styles, the accessible name, and the body it was given. */
      function PanelShell(props) {
        const { t, body } = props
        return h(
          'section',
          {
            className: 'task-folding-panel',
            'data-task-folding-panel': '',
            'aria-label': t('panel.label'),
          },
          [h('style', { key: 'style' }, PANEL_CSS), body],
        )
      }

      /**
       * The session task page: the tree from the wire view, one expanded task's detail, and the
       * counts and truncation footer. Every task row comes from the view; no state is derived here.
       *
       * @param {any} props `useProjection`, `sessionId`, `sessions` and the locale's `t`.
       * @returns {any}
       */
      function TaskFoldingPanel(props) {
        const { useProjection, sessionId, sessions, t } = props
        const value = useProjection(PROJECTION_KEY)
        const view = value === undefined || value === null ? null : value
        const [expandedId, setExpandedId] = React.useState(null)
        const tasks = view !== null && Array.isArray(view.tasks) ? view.tasks : NO_TASKS
        const counts = view !== null && view.counts ? view.counts : NO_COUNTS
        const binding =
          sessionId === undefined || sessions === undefined ? undefined : sessions.binding(sessionId)
        if (sessionId === undefined) {
          return h(PanelShell, {
            t,
            body: h('p', { key: 'no-session', className: 'task-folding-panel-note' }, t('panel.noSession')),
          })
        }
        // No projection value or no bound session: the documented empty state (docs/11 §6).
        if (binding === undefined || tasks.length === 0) {
          return h(PanelShell, {
            t,
            body: h('p', { key: 'empty', className: 'task-folding-panel-note' }, t('panel.empty')),
          })
        }
        const toggle = (id) => setExpandedId((current) => (current === id ? null : id))
        const children = [
          h(
            'header',
            { key: 'header', className: 'task-folding-panel-header' },
            h('span', null, t('panel.counts', { active: counts.active, done: counts.done })),
          ),
          h(
            'ul',
            { key: 'tree', className: 'task-folding-panel-tree' },
            tasks.map((task) =>
              h(TaskRow, {
                key: task.id,
                task,
                tasks,
                binding,
                expanded: task.id === expandedId,
                onToggle: toggle,
                t,
              }),
            ),
          ),
        ]
        if (view !== null && view.truncated) {
          children.push(
            h(
              'footer',
              { key: 'footer', className: 'task-folding-panel-footer' },
              h('span', null, t('panel.truncated', { n: counts.hidden })),
            ),
          )
        }
        return h(PanelShell, { t, body: children })
      }

      return { TaskFoldingPanel }
    })
  },
})
