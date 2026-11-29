import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ABSORBED } from '../host/domain/cuts.js'
import { dueTasks, resolveRegion } from '../host/domain/planner.js'
import {
  apply,
  init,
  initialState,
  isBeginMeta,
  isEndMeta,
  MAX_DELEGATE_FAILURES,
  parseState,
  parseView,
  PROJECTION_KEY,
  RECENT_LIMIT,
  STATE_VERSION,
  stateSchema,
  viewSchema,
  toolCalls,
  view,
} from '../host/domain/projection.js'
import { Sim } from './fixtures/sim.js'

/** @typedef {import('../host/domain/types.js').Task} Task */

/** @param {Sim} sim @param {string} id @returns {Task} */
function task(sim, id) {
  const t = sim.state.tasks[id]
  assert.ok(t, `task ${id} exists`)
  return t
}

/** @param {Sim} sim @param {string} id */
function assertFoldableAndBalanced(sim, id) {
  const region = resolveRegion(task(sim, id), sim.nodes)
  assert.equal(region.kind, 'fold', `${id} resolves to a fold region`)
  if (region.kind !== 'fold') return
  assert.ok(sim.balancedRange(region.startIndex, region.endIndex), `${id} region is tool-pairing balanced`)
}

test('constants and init', () => {
  assert.equal(PROJECTION_KEY, 'taskFolding')
  assert.equal(STATE_VERSION, 3)
  assert.deepEqual(init({}, 0), initialState())
})

test('task_begin opens a task with its cut after the begin batch and its span at the next node', () => {
  const sim = new Sim()
  sim.user()
  const { seq: msg } = sim.begin('Fix login')
  const t1 = task(sim, 'T1')
  assert.equal(t1.status, 'open')
  assert.equal(t1.title, 'Fix login')
  assert.equal(t1.beginCut, msg + 2) // message, tool/call, tool/result
  assert.equal(t1.spanStart, null)
  assert.deepEqual(sim.state.open, ['T1'])
  assert.equal(sim.state.nextId, 2)
  const { seq: next } = sim.batch([{ kind: 'other' }])
  assert.equal(task(sim, 'T1').spanStart, next)
})

test('task_end queues the task; the next assistant message makes it due', () => {
  const sim = new Sim()
  sim.begin()
  sim.work(3)
  const { seq: endMsg } = sim.end()
  const t1 = task(sim, 'T1')
  assert.equal(t1.status, 'queued')
  assert.equal(t1.endMsgSeq, endMsg)
  assert.equal(t1.endCallId, 'call_4')
  assert.equal(t1.endCut, endMsg + 2)
  assert.equal(t1.reported, false)
  assert.deepEqual(dueTasks(sim.state), [])
  assert.deepEqual(
    dueTasks(sim.state, { turnStopping: true }).map((t) => t.id),
    ['T1'],
  )
  sim.say()
  assert.equal(task(sim, 'T1').reported, true)
  assert.deepEqual(
    dueTasks(sim.state).map((t) => t.id),
    ['T1'],
  )
  assertFoldableAndBalanced(sim, 'T1')
  const node = sim.fold('T1')
  const folded = task(sim, 'T1')
  assert.equal(folded.status, 'folded')
  assert.equal(folded.foldIndex, 0)
  assert.equal(folded.closedAt, 1, 'the fold is the close')
  assert.deepEqual(sim.state.folds[0], {
    summarySeq: node - 1,
    nodeSeq: node,
    taskId: 'T1',
    shadowedCount: sim.state.folds[0]?.shadowedCount,
    shadowedTokens: sim.state.folds[0]?.shadowedTokens,
  })
  assert.ok((sim.state.folds[0]?.shadowedCount ?? 0) > 0)
})

test('relay: task_end(A) and task_begin(B) in one batch give adjacent spans', () => {
  const sim = new Sim()
  sim.begin('A')
  sim.work(2)
  sim.batch([{ kind: 'end' }, { kind: 'begin', title: 'B' }])
  const a = task(sim, 'T1')
  const b = task(sim, 'T2')
  assert.equal(a.status, 'queued')
  assert.equal(b.status, 'open')
  assert.equal(a.endCut, b.beginCut)
  assert.equal(b.parent, null)
  sim.work(2)
  sim.fold('T1')
  const moved = task(sim, 'T2')
  assert.equal(moved.beginCut, sim.state.folds[0]?.nodeSeq, 'B now starts after A’s summary node')
  sim.end()
  sim.say()
  assertFoldableAndBalanced(sim, 'T2')
  sim.fold('T2')
  assert.equal(task(sim, 'T2').status, 'folded')
})

test('two begins in one batch get distinct ids and the second nests in the first', () => {
  const sim = new Sim()
  sim.batch([
    { kind: 'begin', title: 'outer' },
    { kind: 'begin', title: 'inner' },
  ])
  assert.deepEqual(sim.state.open, ['T1', 'T2'])
  assert.equal(task(sim, 'T2').parent, 'T1')
  assert.equal(task(sim, 'T2').depth, 1)
  assert.equal(task(sim, 'T1').beginCut, task(sim, 'T2').beginCut)
})

test('nested tasks fold inner first; the outer fold contains the inner summary node', () => {
  const sim = new Sim()
  sim.begin('outer')
  sim.work()
  sim.begin('inner')
  sim.work(2)
  sim.end()
  sim.say()
  assert.deepEqual(
    dueTasks(sim.state).map((t) => t.id),
    ['T2'],
  )
  sim.fold('T2')
  sim.work()
  sim.end()
  sim.say()
  assertFoldableAndBalanced(sim, 'T1')
  const innerNode = sim.state.folds[0]?.nodeSeq
  const region = resolveRegion(task(sim, 'T1'), sim.nodes)
  assert.equal(region.kind, 'fold')
  if (region.kind === 'fold')
    assert.ok(
      sim.nodes.slice(region.startIndex, region.endIndex + 1).includes(/** @type {number} */ (innerNode)),
    )
  sim.fold('T1')
  assert.equal(task(sim, 'T1').status, 'folded')
  assert.equal(sim.state.folds[1]?.taskId, 'T1')
})

test('due order is inner-first, then close order', () => {
  const sim = new Sim()
  sim.begin('a')
  sim.work()
  sim.end()
  sim.begin('b')
  sim.begin('b.1')
  sim.work()
  sim.end()
  sim.say()
  assert.deepEqual(
    dueTasks(sim.state).map((t) => t.id),
    ['T3', 'T1'],
  )
})

test('closing a parent closes its open descendants as merged', () => {
  const sim = new Sim()
  sim.begin('parent')
  sim.work()
  sim.begin('child')
  sim.work()
  sim.end({ id: 'T1' })
  assert.equal(task(sim, 'T1').status, 'queued')
  assert.equal(task(sim, 'T2').status, 'merged')
  assert.deepEqual(sim.state.open, [])
})

test('begin and end of the same task in one batch close below the floor', () => {
  const sim = new Sim()
  sim.batch([{ kind: 'begin' }, { kind: 'end' }])
  assert.equal(task(sim, 'T1').status, 'below-floor')
})

test('verdicts below-floor and delegate come from meta', () => {
  const sim = new Sim()
  sim.begin()
  sim.work()
  sim.end({ verdict: 'below-floor' })
  sim.begin()
  sim.work()
  sim.end({ verdict: 'delegate' })
  assert.equal(task(sim, 'T1').status, 'below-floor')
  assert.equal(task(sim, 'T2').status, 'delegate')
})

test('an auto compaction that swallows an open task’s begin cut makes its close absorbed', () => {
  const sim = new Sim()
  sim.user()
  sim.begin()
  sim.work(3)
  const t1 = task(sim, 'T1')
  sim.compact(/** @type {number} */ (sim.nodes[1]), /** @type {number} */ (t1.beginCut))
  assert.equal(task(sim, 'T1').beginCut, sim.state.folds[0]?.nodeSeq, 'cut moved: range ended exactly at it')
  sim.compact(/** @type {number} */ (sim.nodes[1]), /** @type {number} */ (sim.nodes[3]))
  assert.equal(task(sim, 'T1').beginCut, ABSORBED)
  assert.equal(task(sim, 'T1').status, 'open')
  sim.end()
  assert.equal(task(sim, 'T1').status, 'absorbed')
  assert.equal(task(sim, 'T1').closedAt, 1)
})

test('a task whose meta says queued but whose begin was absorbed closes absorbed', () => {
  const sim = new Sim()
  sim.user()
  sim.begin()
  sim.work(3)
  sim.compact(/** @type {number} */ (sim.nodes[1]), /** @type {number} */ (sim.nodes[4]))
  assert.equal(task(sim, 'T1').beginCut, ABSORBED)
  // Emulate a tool that did not notice (stale state): meta still says queued.
  const { ids } = sim.assistant([{ name: 'task_end' }])
  const id = /** @type {string} */ (ids[0])
  sim.result(id, {
    meta: {
      tf: 1,
      op: 'end',
      id: 'T1',
      merged: [],
      verdict: 'queued',
      outcome: 'done',
      estTokens: 9000,
      summaryChars: 500,
      callId: id,
    },
  })
  assert.equal(task(sim, 'T1').status, 'absorbed')
  assert.equal(task(sim, 'T1').closedAt, 1)
})

test('an auto compaction that covers part of a waiting task absorbs it', () => {
  const sim = new Sim()
  sim.user()
  sim.begin()
  sim.work(3)
  sim.end()
  sim.compactHead(6)
  assert.equal(task(sim, 'T1').status, 'absorbed')
  assert.equal(task(sim, 'T1').closedAt, 1)
  assert.equal(sim.state.folds[0]?.taskId, null)
})

test('pruning the task_end result moves the end cut and does not re-apply its meta', () => {
  const sim = new Sim()
  sim.begin()
  sim.work(2)
  sim.end()
  const before = task(sim, 'T1')
  const pruned = sim.prune(/** @type {number} */ (before.endCut))
  const after = task(sim, 'T1')
  assert.equal(after.endCut, pruned)
  assert.equal(after.status, 'queued')
  assert.deepEqual(sim.state.open, [])
  assert.equal(sim.state.order.length, 1)
  sim.say()
  assertFoldableAndBalanced(sim, 'T1')
  sim.fold('T1')
  assert.equal(task(sim, 'T1').status, 'folded')
})

test('pruning the task_begin result moves the begin cut and does not open a second task', () => {
  const sim = new Sim()
  sim.begin()
  const pruned = sim.prune(/** @type {number} */ (task(sim, 'T1').beginCut))
  assert.equal(task(sim, 'T1').beginCut, pruned)
  assert.deepEqual(sim.state.open, ['T1'])
  sim.work(2)
  sim.end()
  sim.say()
  assertFoldableAndBalanced(sim, 'T1')
})

test('pruning a result inside a span leaves the cuts alone', () => {
  const sim = new Sim()
  sim.begin()
  sim.work(3)
  const inside = /** @type {number} */ (sim.nodes[sim.nodes.length - 1])
  const before = sim.state.tasks
  sim.prune(inside)
  assert.equal(sim.state.tasks, before)
})

test('an interrupted batch is closed by step/end', () => {
  const sim = new Sim()
  sim.batch([{ kind: 'begin' }, { kind: 'other' }], { drop: 1 })
  assert.equal(sim.state.batch, null)
  assert.equal(task(sim, 'T1').status, 'open')
})

test('an interrupted batch without step/end is closed by the next assistant message', () => {
  const sim = new Sim()
  sim.batch([{ kind: 'begin' }, { kind: 'other' }], { drop: 1, stepEnd: false })
  assert.notEqual(sim.state.batch, null)
  assert.equal(task(sim, 'T1').status, 'opening')
  const { seq } = sim.say()
  assert.equal(sim.state.batch, null)
  assert.equal(task(sim, 'T1').status, 'open')
  assert.equal(task(sim, 'T1').spanStart, seq)
})

test('step/end without a batch changes nothing', () => {
  const sim = new Sim()
  const before = sim.state
  sim.stepEnd()
  assert.equal(sim.state, before)
})

test('a failed task_end call (no meta) changes no task', () => {
  const sim = new Sim()
  sim.end()
  assert.deepEqual(sim.state.order, [])
  sim.begin()
  sim.end({ id: 'T9' })
  assert.equal(task(sim, 'T1').status, 'open')
})

test('delegate tasks fail after repeated compaction failures; queued tasks do not', () => {
  const sim = new Sim()
  sim.begin()
  sim.work()
  sim.end({ verdict: 'delegate' })
  sim.begin()
  sim.work()
  sim.end()
  assert.equal(task(sim, 'T1').closedAt, 0, 'closing is not done until the durable cap')
  for (let i = 0; i < MAX_DELEGATE_FAILURES - 1; i++) sim.failCompaction()
  assert.equal(task(sim, 'T1').status, 'delegate')
  assert.equal(task(sim, 'T1').failures, MAX_DELEGATE_FAILURES - 1)
  sim.failCompaction()
  assert.equal(task(sim, 'T1').status, 'failed')
  assert.equal(task(sim, 'T1').closedAt, 1, 'the durable failure cap is the task’s close')
  assert.equal(task(sim, 'T2').status, 'queued')
  assert.equal(task(sim, 'T2').closedAt, 0, 'a queued task is not closed until it folds')
  assert.deepEqual(view(sim.state).counts, { active: 1, done: 1, hidden: 0 })
  const before = sim.state
  sim.failCompaction()
  assert.equal(sim.state, before, 'nothing left to count')
})

test('a successful compaction/end changes nothing', () => {
  const sim = new Sim()
  const before = sim.state
  sim.push({ type: 'compaction/end', data: { compactionId: 'x' } })
  sim.push({ type: 'compaction/end', data: { compactionId: 'y', error: null } })
  sim.push({ type: 'compaction/end' })
  assert.equal(sim.state, before)
})

test('the hint latch follows hint messages and ignores other user messages', () => {
  const sim = new Sim()
  sim.user('plain')
  assert.equal(sim.state.hintKey, null)
  sim.hint('T1:25')
  assert.equal(sim.state.hintKey, 'T1:25')
  const before = sim.state
  sim.hint('T1:25')
  assert.equal(sim.state.hintKey, before.hintKey)
  sim.user('bad hint', { kind: 'task-folding:hint' })
  assert.equal(sim.state.hintKey, 'T1:25')
  sim.push({ type: 'user/message', surfaceOp: 'append' })
  assert.equal(sim.state.hintKey, 'T1:25')
})

test('request/header is remembered', () => {
  const sim = new Sim()
  const seq = sim.header()
  assert.equal(sim.state.lastHeaderSeq, seq)
})

test('compaction/summary without fields still records a fold row', () => {
  const sim = new Sim()
  sim.push({ type: 'compaction/summary' })
  assert.deepEqual(sim.state.folds, [
    { summarySeq: 1, nodeSeq: null, taskId: null, shadowedCount: 0, shadowedTokens: 0 },
  ])
  assert.equal(sim.state.pendingSummary, 0)
})

test('malformed, unknown and out-of-batch meta is ignored', () => {
  const sim = new Sim()
  const base = sim.state
  // meta on a result outside any batch
  sim.assistant([{ name: 'read' }])
  const { ids } = sim.assistant([{ name: 'read' }])
  sim.result(/** @type {string} */ (ids[0]), {
    meta: { tf: 1, op: 'begin', id: 'T1', title: 'x', parent: null },
  })
  assert.deepEqual(sim.state.order, base.order)

  const m = sim.assistant([
    { name: 'task_begin' },
    { name: 'task_begin' },
    { name: 'task_begin' },
    { name: 'task_end' },
  ])
  const [a, b, c, d] = /** @type {[string, string, string, string]} */ (m.ids)
  sim.result(a, { meta: { tf: 1, op: 'begin', id: 'X1', title: 'bad id', parent: null } })
  sim.result(b, { meta: { tf: 1, op: 'begin', id: 'T5', title: 'ok', parent: 'T404' } })
  sim.result(c, { meta: { tf: 1, op: 'begin', id: 'T5', title: 'dup', parent: null } })
  sim.result(d, {
    meta: {
      tf: 1,
      op: 'end',
      id: 'T77',
      merged: [],
      verdict: 'queued',
      outcome: 'done',
      estTokens: 1,
      summaryChars: 1,
      callId: d,
    },
  })
  assert.deepEqual(sim.state.order, ['T5'])
  assert.equal(task(sim, 'T5').title, 'ok')
  assert.equal(task(sim, 'T5').parent, null, 'unknown parent ignored')
  assert.equal(sim.state.nextId, 6)
  // a result for a call that is not in the batch
  const n = sim.assistant([{ name: 'task_end' }])
  sim.result('call_unknown', {
    meta: {
      tf: 1,
      op: 'end',
      id: 'T5',
      merged: [],
      verdict: 'queued',
      outcome: 'done',
      estTokens: 1,
      summaryChars: 1,
      callId: 'x',
    },
  })
  assert.equal(task(sim, 'T5').status, 'open')
  sim.result(/** @type {string} */ (n.ids[0]))
  assert.equal(sim.state.batch, null)
})

test('end meta for a task that is already closing is ignored', () => {
  const sim = new Sim()
  sim.begin()
  const m = sim.assistant([{ name: 'task_end' }, { name: 'task_end' }])
  const [a, b] = /** @type {[string, string]} */ (m.ids)
  const end = (/** @type {string} */ id) => ({
    tf: 1,
    op: 'end',
    id: 'T1',
    merged: ['T1', 'T9'],
    verdict: 'queued',
    outcome: 'done',
    estTokens: 1,
    summaryChars: 1,
    callId: id,
  })
  sim.result(a, { meta: end(a) })
  sim.result(b, { meta: end(b) })
  assert.equal(task(sim, 'T1').status, 'queued', 'the span is the end batch itself')
  assert.equal(task(sim, 'T1').endCallId, a)
})

test('meta validators', () => {
  assert.equal(isBeginMeta(null), false)
  assert.equal(isBeginMeta([]), false)
  assert.equal(isBeginMeta({ tf: 2, op: 'begin', id: 'T1', title: 'x', parent: null }), false)
  assert.equal(isBeginMeta({ tf: 1, op: 'begin', id: 'T1', title: 'x', parent: 3 }), false)
  assert.equal(isBeginMeta({ tf: 1, op: 'begin', id: 'T1', title: 'x', parent: 'T0' }), true)
  const end = {
    tf: 1,
    op: 'end',
    id: 'T1',
    merged: [],
    verdict: 'queued',
    outcome: 'done',
    estTokens: 1,
    summaryChars: 1,
    callId: 'c',
  }
  assert.equal(isEndMeta(end), true)
  assert.equal(isEndMeta({ ...end, op: 'begin' }), false)
  assert.equal(isEndMeta({ ...end, merged: [1] }), false)
  assert.equal(isEndMeta({ ...end, verdict: 'folded' }), false)
  assert.equal(isEndMeta({ ...end, outcome: 'meh' }), false)
  assert.equal(isEndMeta({ ...end, estTokens: '1' }), false)
  assert.equal(isEndMeta({ ...end, callId: 1 }), false)
})

test('toolCalls reads only well-formed tool-call blocks', () => {
  assert.deepEqual(toolCalls({ type: 'assistant/message', seq: 1 }), [])
  assert.deepEqual(
    toolCalls({
      type: 'assistant/message',
      seq: 1,
      data: {
        message: {
          content: [
            null,
            { type: 'text' },
            { type: 'tool-call', id: 1, name: 'x' },
            { type: 'tool-call', id: 'a', name: 'b' },
          ],
        },
      },
    }),
    [{ id: 'a', name: 'b' }],
  )
})

test('replace ops on non-surface events or with malformed ranges are ignored', () => {
  const state = initialState()
  assert.equal(
    apply(state, { type: 'compaction/prune', seq: 1, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } }),
    state,
  )
  const odd = /** @type {any} */ ({ op: 'replace', startSeq: '1', endSeq: 2 })
  // A malformed replacement is not applied as one: the event is a plain surface append, so only the
  // turn's first-node marker moves (docs/03 §5.6); no cut and no epoch is touched.
  const next = apply(state, { type: 'tool/result', seq: 2, surfaceOp: odd })
  assert.equal(next.surfaceEpoch, state.surfaceEpoch)
  assert.equal(next.tasks, state.tasks)
  assert.equal(next.turnStartSeq, 2)
  const other = /** @type {any} */ ({ op: 'move' })
  const moved = apply(state, { type: 'tool/result', seq: 3, surfaceOp: other })
  assert.equal(moved.surfaceEpoch, state.surfaceEpoch)
  assert.equal(moved.turnStartSeq, 3)
})

test('a replacement with no pending fold row and no tracked cuts changes only the epoch', () => {
  const sim = new Sim()
  sim.work()
  const before = sim.state
  sim.prune(/** @type {number} */ (sim.nodes[sim.nodes.length - 1]))
  assert.equal(sim.state.tasks, before.tasks, 'no task was translated')
  assert.equal(sim.state.folds, before.folds)
  assert.equal(sim.state.surfaceEpoch, before.surfaceEpoch + 1, 'the surface version moved anyway')
  assert.equal(sim.state.surfaceEpoch, 1)
})

test('a replacement without sourceEventSeqs translates nothing', () => {
  const sim = new Sim()
  sim.begin()
  const before = sim.state.tasks
  sim.push({ type: 'tool/result', data: {}, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } })
  assert.equal(sim.state.tasks, before)
})

test('a checkpoint whose fold row was lost still gets a node seq when no task matches', () => {
  const sim = new Sim()
  sim.user()
  sim.work(2)
  sim.compactHead(4)
  assert.equal(typeof sim.state.folds[0]?.nodeSeq, 'number')
})

test('view lists open, folding and recent tasks and is memoized', () => {
  const sim = new Sim()
  for (let i = 0; i < RECENT_LIMIT + 2; i++) {
    sim.begin()
    sim.work()
    sim.end({ verdict: 'below-floor' })
  }
  sim.begin('waiting')
  sim.work()
  sim.end()
  sim.begin('outer')
  sim.begin('inner')
  const v = view(sim.state)
  assert.deepEqual(v.open, [
    { id: 'T9', title: 'outer', depth: 0 },
    { id: 'T10', title: 'inner', depth: 1 },
  ])
  assert.deepEqual(v.folding, [{ id: 'T8', title: 'waiting' }])
  assert.equal(v.recent.length, RECENT_LIMIT)
  assert.equal(v.recent[RECENT_LIMIT - 1]?.id, 'T7')
  assert.equal(view(sim.state), v)
  assert.equal(view({ ...sim.state, assistantCount: 99 }), v, 'unrelated changes keep the view')
  assert.notEqual(view({ ...sim.state, open: ['T9'] }), v)
  const broken = { ...sim.state, tasks: { ...sim.state.tasks }, open: ['T404', 'T9'], order: ['T404', 'T9'] }
  assert.deepEqual(view(broken).open, [{ id: 'T9', title: 'outer', depth: 0 }])
})

test('spanNodes counts every surface node of the span', () => {
  const sim = new Sim()
  sim.begin('counted')
  assert.equal(task(sim, 'T1').spanNodes, 0)
  sim.work(1) // one assistant message plus its tool result
  assert.equal(task(sim, 'T1').spanNodes, 2)
  sim.user()
  assert.equal(task(sim, 'T1').spanNodes, 3)
  const row = view(sim.state).tasks[0]
  assert.equal(row?.spanNodes, 3)
  assert.equal(row?.active, true)
  assert.equal(row?.span.spanStart, task(sim, 'T1').spanStart)
})

test('the panel lists every open task and the latest closed ones by close order', () => {
  const sim = new Sim()
  // T1 is created first and closes last, so creation order and close order disagree on purpose:
  // the panel must keep the task that just finished, not the tasks that were created last.
  sim.begin('long one')
  sim.work()
  for (let index = 0; index < 4; index += 1) {
    sim.begin(`quick ${index}`)
    sim.work()
    sim.end({ verdict: 'below-floor' })
  }
  sim.end({ verdict: 'below-floor' })
  const bounded = view(sim.state, 2)
  assert.deepEqual(
    bounded.tasks.map((row) => row.id),
    ['T1', 'T5'],
  )
  // `done` counts every terminal task, `below-floor` included; `hidden` is done minus listed.
  assert.deepEqual(bounded.counts, { active: 0, done: 5, hidden: 3 })
  assert.equal(bounded.truncated, true)
  // The limit is part of the memoization key: the same limit returns the same object.
  assert.equal(view(sim.state, 2), bounded)
  const all = view(sim.state, 50)
  assert.equal(all.tasks.length, 5)
  assert.equal(all.truncated, false)
  assert.deepEqual(all.counts, { active: 0, done: 5, hidden: 0 })
  // A different limit is a different view, not the cached one.
  assert.notEqual(view(sim.state, 3), bounded)
})

test('a parent that closed with merged children outranks them at the limit', () => {
  const sim = new Sim()
  sim.begin('older')
  sim.work()
  sim.end({ verdict: 'below-floor' })
  // One batch closes T2 (the target) and T3 (its open child), which closes as `merged`.
  sim.begin('outer')
  sim.work()
  sim.begin('inner')
  sim.work()
  sim.end({ id: 'T2', verdict: 'below-floor' })
  assert.equal(task(sim, 'T2').status, 'below-floor')
  assert.equal(task(sim, 'T3').status, 'merged')
  sim.work()
  // Close order is the durable ordinal, so the tie inside one batch is decided there too.
  assert.equal(task(sim, 'T1').closedAt, 1)
  assert.equal(task(sim, 'T3').closedAt, 2, 'the merged child is numbered before the parent it closed with')
  assert.equal(task(sim, 'T2').closedAt, 3)
  const bounded = view(sim.state, 1)
  assert.deepEqual(
    bounded.tasks.map((row) => row.id),
    ['T2'],
  )
  assert.deepEqual(bounded.counts, { active: 0, done: 3, hidden: 2 })
})

test('a queued task takes its close ordinal when it folds, not when task_end returns', () => {
  const sim = new Sim()
  sim.begin('long one')
  sim.work()
  sim.end()
  assert.equal(task(sim, 'T1').status, 'queued')
  assert.equal(task(sim, 'T1').closedAt, 0, 'a queued task is closed only by its fold')
  sim.begin('quick')
  sim.work()
  sim.end({ verdict: 'below-floor' })
  assert.equal(task(sim, 'T2').closedAt, 1)
  // The fold channel still holds a closed task: the panel counts it active until the fold lands.
  const waiting = view(sim.state)
  assert.deepEqual(waiting.counts, { active: 1, done: 1, hidden: 0 })
  const byId = new Map(waiting.tasks.map((row) => [row.id, row]))
  assert.equal(byId.get('T1')?.active, true)
  assert.equal(byId.get('T1')?.verdict, 'queued')
  // Folding is the close: the long task moves ahead of the quick one and becomes done.
  sim.fold('T1')
  assert.equal(task(sim, 'T1').status, 'folded')
  assert.equal(task(sim, 'T1').closedAt, 2)
  const after = view(sim.state, 1)
  assert.deepEqual(
    after.tasks.map((row) => row.id),
    ['T1'],
  )
  assert.deepEqual(after.counts, { active: 0, done: 2, hidden: 1 })
})

test('the panel view stays under the size guard with 200 tasks', () => {
  const sim = new Sim()
  for (let index = 0; index < 200; index += 1) {
    sim.begin(`task ${index}`)
    sim.work()
    sim.end({ verdict: 'below-floor' })
  }
  const bounded = view(sim.state, 30)
  assert.equal(bounded.tasks.length, 30)
  assert.deepEqual(bounded.counts, { active: 0, done: 200, hidden: 170 })
  assert.equal(bounded.truncated, true)
  assert.ok(JSON.stringify(bounded).length <= 64 * 1024, 'the published view stays under 64 KiB')
  assert.doesNotThrow(() => parseView(bounded))
})

test('parseState accepts states the reducer produced and rejects anything else', () => {
  const sim = new Sim()
  sim.begin()
  sim.work()
  sim.end()
  sim.header()
  sim.hint('T1:25')
  sim.push({ type: 'compaction/summary' })
  const round = JSON.parse(JSON.stringify(sim.state))
  assert.deepEqual(parseState(round), sim.state)
  assert.equal(stateSchema.parse, parseState)

  const bad = (/** @type {object} */ patch) => () => parseState({ ...round, ...patch })
  assert.throws(() => parseState(null), /root/)
  assert.throws(bad({ nextId: 0 }), /nextId/)
  assert.throws(bad({ nextId: 1.5 }), /nextId/)
  assert.throws(bad({ open: [1] }), /open/)
  assert.throws(bad({ order: 'T1' }), /order/)
  assert.throws(bad({ tasks: [] }), /tasks/)
  assert.throws(bad({ tasks: {} }), /task T1/)
  assert.throws(bad({ tasks: { T1: { id: 'T2', status: 'open' } } }), /task T1/)
  assert.throws(bad({ tasks: { T1: { ...round.tasks.T1, spanNodes: -1 } } }), /spanNodes/)
  assert.throws(bad({ closedCount: -1 }), /closedCount/)
  assert.throws(bad({ closedCount: 1.5 }), /closedCount/)
  assert.throws(bad({ tasks: { T1: { ...round.tasks.T1, closedAt: -1 } } }), /closedAt/)
  assert.throws(bad({ tasks: { T1: { ...round.tasks.T1, closedAt: 0.5 } } }), /closedAt/)
  assert.throws(bad({ batch: 3 }), /batch/)
  assert.throws(bad({ assistantCount: 'x' }), /assistantCount/)
  assert.throws(bad({ folds: {} }), /folds/)
  assert.throws(bad({ pendingSummary: 'x' }), /pendingSummary/)
  assert.throws(bad({ hintKey: 3 }), /hintKey/)
  assert.throws(bad({ lastHeaderSeq: 'x' }), /lastHeaderSeq/)
  assert.doesNotThrow(
    bad({ batch: { msgSeq: 1, waiting: [], last: 1, begins: [], ends: [] }, pendingSummary: null }),
  )
})

test('unknown events return the same state', () => {
  const state = initialState()
  assert.equal(apply(state, { type: 'tool/call', seq: 1, data: {} }), state)
  assert.equal(apply(state, { type: 'session/notice', seq: 2, data: {} }), state)
})

test('parseView accepts the wire view and rejects malformed shapes', () => {
  const sim = new Sim()
  sim.begin('outer')
  sim.work()
  sim.begin('inner')
  sim.end()
  sim.begin('third')
  const live = view(sim.state)
  assert.deepEqual(parseView(live), live)
  assert.equal(viewSchema.parse, parseView)
  const empty = {
    open: [],
    folding: [],
    recent: [],
    tasks: [],
    counts: { active: 0, done: 0, hidden: 0 },
    truncated: false,
  }
  assert.deepEqual(parseView(empty), empty)

  const panelTask = {
    id: 'T1',
    title: 'a',
    parent: null,
    depth: 0,
    status: 'folded',
    active: false,
    outcome: 'done',
    verdict: 'queued',
    span: { beginCut: 4, spanStart: 5, endCut: 12 },
    endMsgSeq: 11,
    endCallId: 'c1',
    fold: { index: 0, nodeSeq: 13, shadowedCount: 6, shadowedTokens: 1200 },
    estTokens: 5000,
    spanNodes: 6,
    openedAt: 1,
    reported: true,
  }
  const ok = {
    open: [{ id: 'T1', title: 'a', depth: 0 }],
    folding: [{ id: 'T2', title: 'b' }],
    recent: [{ id: 'T3', title: 'c', status: 'folded' }],
    tasks: [panelTask],
    counts: { active: 1, done: 1, hidden: 0 },
    truncated: false,
  }
  assert.doesNotThrow(() => parseView(ok))
  assert.throws(() => parseView(null), /root/)
  assert.throws(() => parseView({ open: {}, folding: [], recent: [] }), /open/)
  assert.throws(() => parseView({ open: [{ id: 1, title: 'a', depth: 0 }], folding: [], recent: [] }), /open/)
  assert.throws(() => parseView({ open: ['T1'], folding: [], recent: [] }), /open/)
  assert.throws(() => parseView({ open: [], folding: [{ id: 'T2' }], recent: [] }), /folding/)
  assert.throws(() => parseView({ open: [], folding: { id: 'T2' }, recent: [] }), /folding/)
  assert.throws(() => parseView({ open: [], folding: [], recent: [{ id: 'T3', title: 'c' }] }), /recent/)
  assert.throws(() => parseView({ open: [], folding: [] }), /recent/)
  // The panel part is as strict as the dock part: a broken row fails instead of reaching the page.
  assert.doesNotThrow(() => parseView({ ...empty, tasks: [{ ...panelTask, fold: null }] }))
  assert.throws(() => parseView({ ...empty, tasks: {} }), /tasks/)
  assert.throws(() => parseView({ ...empty, tasks: [{ ...panelTask, active: 'yes' }] }), /tasks/)
  assert.throws(() => parseView({ ...empty, tasks: [{ ...panelTask, span: { beginCut: 1 } }] }), /tasks/)
  assert.throws(() => parseView({ ...empty, tasks: [{ ...panelTask, fold: { index: -1 } }] }), /tasks/)
  assert.throws(() => parseView({ ...empty, counts: { active: 0, done: 0 } }), /counts/)
  assert.throws(() => parseView({ ...empty, truncated: 'no' }), /truncated/)
})
