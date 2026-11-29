/* global window */
// The task panel's presenter (docs/11 §4.2, ADR 0010): the pure half that turns the seqs the wire
// view names into what the panel shows — the `task_end` summary and the step rows of a task's span.
// It has no React, no DOM, no locale and no session state: the component owns copy and layout, this
// chunk owns the address algebra. Nothing here derives task state; the task comes from the view.
//
// It is a package-local chunk of `client/module.js`, fetched with
// `require.async('./client.span-view.js')`. The host's chunk route serves a package-local file only
// when its name starts with `client.`.

window.__ModuleLoader__.load({
  id: 'dsh-task-folding',
  chunk: 'client.span-view.js',
  factory() {
    /** Step rows one task may show before the list is cut (docs/11 §4.2). */
    const ROW_LIMIT = 400

    /**
     * One step of a task's span. `label` carries the specific, untranslated detail (a task name for
     * a fold row); the component supplies the localized kind word from `kind` and `toolName`.
     *
     * @typedef {{ seq: number, kind: string, label: string, toolName?: string }} StepRow
     */

    /**
     * The seq interval a task's steps come from. `beginCut` is the seq of the last node of the
     * begin batch and is exclusive; after an absorption it is -1, so `spanStart` is the fallback.
     * A null `endCut` marks a task whose span is still open and therefore reaches the window tail.
     *
     * @param {any} task
     * @returns {{ from: number | null, to: number | null }} `from` is inclusive; `to` is null while
     *   the span is open.
     */
    function boundsOf(task) {
      const span = task && task.span ? task.span : {}
      const beginCut = typeof span.beginCut === 'number' && span.beginCut >= 0 ? span.beginCut : null
      const spanStart = typeof span.spanStart === 'number' && span.spanStart >= 0 ? span.spanStart : null
      const endCut = typeof span.endCut === 'number' && span.endCut >= 0 ? span.endCut : null
      return { from: beginCut === null ? spanStart : beginCut + 1, to: endCut }
    }

    /**
     * The seq to page history back to before the span is readable: `beginCut` itself (or the first
     * known span node after an absorption), which is what `session.loadThrough(seq)` is designed for.
     *
     * @param {any} task
     * @returns {number | null}
     */
    function pageSeqOf(task) {
      const span = task && task.span ? task.span : {}
      if (typeof span.beginCut === 'number' && span.beginCut >= 0) return span.beginCut
      return typeof span.spanStart === 'number' && span.spanStart >= 0 ? span.spanStart : null
    }

    /** @param {any} value @returns {number | undefined} */
    function seqOf(value) {
      const seq = value && value.seq
      return typeof seq === 'number' ? seq : undefined
    }

    /** @param {any} value @returns {boolean} */
    function isReplacement(value) {
      const op = value && value.surfaceOp
      return op !== null && typeof op === 'object' && op.op === 'replace'
    }

    /**
     * Index of the first event at or after `seq`. The session window is contiguous and ordered by
     * seq, so one binary search keeps the read proportional to the span, not to the window.
     *
     * @param {readonly any[]} events
     * @param {number} seq
     * @returns {number}
     */
    function lowerBound(events, seq) {
      let low = 0
      let high = events.length
      while (low < high) {
        const mid = (low + high) >>> 1
        const value = seqOf(events[mid])
        if (value === undefined || value < seq) low = mid + 1
        else high = mid
      }
      return low
    }

    /**
     * The event with exactly this seq, or undefined.
     *
     * @param {readonly any[]} events
     * @param {number} seq
     * @returns {any}
     */
    function eventAt(events, seq) {
      const index = lowerBound(events, seq)
      const event = events[index]
      return event !== undefined && seqOf(event) === seq ? event : undefined
    }

    /**
     * The task each listed fold node belongs to, keyed by the node's seq: this is how a nested fold
     * row gets a name without reading the model-facing fold text.
     *
     * @param {readonly any[]} tasks
     * @returns {Map<number, string>}
     */
    function foldNames(tasks) {
      /** @type {Map<number, string>} */
      const names = new Map()
      if (!Array.isArray(tasks)) return names
      for (const task of tasks) {
        const fold = task && task.fold
        if (!fold || typeof fold.nodeSeq !== 'number' || names.has(fold.nodeSeq)) continue
        names.set(fold.nodeSeq, task.id + ' · ' + task.title)
      }
      return names
    }

    /**
     * The tool name of a `tool/result`, resolved from its `tool/call` source event: a result carries
     * the call id only, and the name is structured data on the call.
     *
     * @param {any} event
     * @param {readonly any[]} events
     * @returns {string | undefined}
     */
    function resultToolName(event, events) {
      const sources = Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs : []
      for (const source of sources) {
        const call = eventAt(events, source)
        if (call !== undefined && call.type === 'tool/call' && typeof call.data?.name === 'string') {
          return call.data.name
        }
      }
      return undefined
    }

    /**
     * One row for a durable event, or undefined for an event the panel does not list. A replacement
     * node is a fold: it is a `fold` row when a listed task records that node, and a `compaction` row
     * for a host compaction no listed task owns.
     *
     * @param {any} event
     * @param {Map<number, string>} folds
     * @param {readonly any[]} events
     * @returns {StepRow | undefined}
     */
    function rowOf(event, folds, events) {
      const seq = seqOf(event)
      if (seq === undefined) return undefined
      if (isReplacement(event)) {
        const name = folds.get(seq)
        return name === undefined
          ? { seq, kind: 'compaction', label: '' }
          : { seq, kind: 'fold', label: name }
      }
      switch (event.type) {
        case 'user/message':
          return { seq, kind: 'user', label: '' }
        case 'assistant/message':
          return { seq, kind: 'assistant', label: '' }
        case 'tool/call': {
          const name = event.data && typeof event.data.name === 'string' ? event.data.name : undefined
          return name === undefined
            ? { seq, kind: 'tool-call', label: '' }
            : { seq, kind: 'tool-call', label: name, toolName: name }
        }
        case 'tool/result': {
          const name = resultToolName(event, events)
          return name === undefined
            ? { seq, kind: 'tool-result', label: '' }
            : { seq, kind: 'tool-result', label: name, toolName: name }
        }
        default:
          return undefined
      }
    }

    /**
     * The summary the model wrote for a closed task: the `summary` argument of the `task_end`
     * `tool-call` block the view names, read as JSON and never parsed as prose (docs/11 §4.2).
     *
     * @param {any} task
     * @param {readonly any[]} events
     * @returns {{ kind: 'text', text: string } | { kind: 'delegate', fold: number | null }
     *   | { kind: 'missing' }}
     */
    function summaryOf(task, events) {
      if (!task || task.active === true) return { kind: 'missing' }
      if (task.verdict === 'delegate') {
        const fold = task.fold && typeof task.fold.index === 'number' ? task.fold.index : null
        return { kind: 'delegate', fold }
      }
      if (typeof task.endMsgSeq !== 'number' || typeof task.endCallId !== 'string') {
        return { kind: 'missing' }
      }
      const event = eventAt(Array.isArray(events) ? events : [], task.endMsgSeq)
      if (event === undefined || event.type !== 'assistant/message') return { kind: 'missing' }
      const content = event.data && event.data.message ? event.data.message.content : undefined
      if (!Array.isArray(content)) return { kind: 'missing' }
      for (const block of content) {
        if (!block || block.type !== 'tool-call' || block.id !== task.endCallId) continue
        if (typeof block.arguments !== 'string') continue
        /** @type {any} */
        let parsed
        try {
          parsed = JSON.parse(block.arguments)
        } catch {
          return { kind: 'missing' }
        }
        const summary = parsed && parsed.summary
        if (typeof summary !== 'string' || summary.trim() === '') return { kind: 'missing' }
        return { kind: 'text', text: summary }
      }
      return { kind: 'missing' }
    }

    /**
     * The steps of one task's span, in log order and capped: at most {@link ROW_LIMIT} rows, then
     * `truncated` tells the component to render a footer.
     *
     * @param {any} task
     * @param {readonly any[]} events
     * @param {readonly any[]} [tasks] every listed task, for naming nested fold nodes
     * @returns {{ rows: StepRow[], truncated: boolean }}
     */
    function indexSpan(task, events, tasks) {
      const list = Array.isArray(events) ? events : []
      const { from, to } = boundsOf(task)
      /** @type {StepRow[]} */
      const rows = []
      if (from === null) return { rows, truncated: false }
      const folds = foldNames(Array.isArray(tasks) ? tasks : [])
      let index = lowerBound(list, from)
      let truncated = false
      while (index < list.length) {
        const event = list[index]
        const seq = seqOf(event)
        if (seq === undefined) {
          index += 1
          continue
        }
        if (to !== null && seq > to) break
        const row = rowOf(event, folds, list)
        if (row !== undefined) {
          if (rows.length >= ROW_LIMIT) {
            truncated = true
            break
          }
          rows.push(row)
        }
        index += 1
      }
      return { rows, truncated }
    }

    /**
     * Whether the loaded event window already covers the task's span. The window is contiguous and
     * always reaches the tail, so the lower edge decides; a task whose span is open also reaches the
     * tail and needs only the lower edge.
     *
     * @param {readonly any[]} events
     * @param {any} task
     * @returns {boolean}
     */
    function coverage(events, task) {
      const { from, to } = boundsOf(task)
      if (from === null) return true
      if (!Array.isArray(events) || events.length === 0) return false
      const first = seqOf(events[0])
      const last = seqOf(events[events.length - 1])
      if (first === undefined || last === undefined) return false
      if (first > from) return false
      return to === null || last >= to
    }

    /**
     * The durable events of a window snapshot, in order. Transient Assistant live chunks are
     * presentation-only and carry no durable seq, so the presenter never sees them.
     *
     * @param {readonly any[]} entries `SessionEventWindow.entries`
     * @returns {any[]}
     */
    function eventsOf(entries) {
      /** @type {any[]} */
      const events = []
      if (!Array.isArray(entries)) return events
      for (const entry of entries) {
        if (entry !== null && typeof entry === 'object' && entry.type === 'event') events.push(entry.event)
      }
      return events
    }

    return { ROW_LIMIT, summaryOf, indexSpan, coverage, eventsOf, pageSeqOf }
  },
})
