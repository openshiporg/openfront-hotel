// Rate Plans availability reads only. No inventory or rate commands.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const fileName = path.resolve(__dirname, '../features/platform/rate-plans/screens/RatePlansPage.tsx')
const { outputText, diagnostics } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
})
assert.deepEqual(diagnostics, [])
const jsx = createRequire(__filename)('react/jsx-runtime')
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.actions), ...all(n.props.children)] : []
const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : typeof n === 'string' ? n : ''
function deferred() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function board() {
  const reads: ReturnType<typeof deferred>[] = [], notices: string[] = [], slots: any[] = []
  let cursor = 0, effect: any, leave: any
  const hooks = {
    useState(initial: any) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (value: any) => { slots[i] = value }]
    },
    useRef(value: any) { return slots[cursor++] ??= { current: value } },
    useMemo: (make: () => any) => make(), useCallback: (fn: any) => fn,
    useEffect(fn: any) { effect = fn },
  }
  const ports: Record<string, any> = {
    react: { __esModule: true, default: hooks }, 'react/jsx-runtime': jsx,
    sonner: { toast: { error: (title: string) => notices.push(title) } },
    '@/lib/utils': { cn: () => '' },
    '@/features/platform/lib/workspace': { applyWorkspaceView: () => [], workspaceResultLabel: () => '' },
    '../actions': { getRatePlanWorkspace() { const read = deferred(); reads.push(read); return read.promise } },
  }
  const tags = new Proxy({}, { get: (_, key) => String(key) }), mod: any = {}
  Function('exports', 'require', 'console', outputText)(mod, (id: string) => ports[id] ?? tags, { error() {} })
  const view = () => { cursor = 0; return all(mod.RatePlansPage()) }
  const part = (type: string) => view().find(n => n.type === type)?.props
  const refresh = () => view().find(n => n.type === 'Button' && text(n) === 'Refresh').props
  const cell = (label: string) => view().find(n => n.props['aria-label'] === label)?.props
  view(); leave = effect()
  return { reads, notices, part, refresh, cell, leave: () => leave?.(),
    figures: () => view().filter(n => n.type === 'p' && typeof n.props.children === 'number').map(n => n.props.children),
    notice: () => text(view().find(n => n.props.role === 'status')),
    async answer(index: number, result: object) {
      if (result instanceof Error) reads[index].reject(result)
      else reads[index].resolve(result)
      await new Promise(resolve => setImmediate(resolve))
    },
  }
}
const week = (date = '2026-12-31', name = 'Twin') => ({
  start: date + 'T00:00:00.000Z', ratePlans: [], ratePlanTotal: 0,
  roomTypes: [{ id: 'b', name: 'Suite', totalRooms: 3 }, { id: 'a', name, totalRooms: 4 }],
  availability: [
    { roomTypeId: 'a', date, available: 2, blocked: 1, booked: 1, held: 0 },
    { roomTypeId: 'b', date, available: 0, blocked: 0, booked: 3, held: 0 },
  ],
})
const block = 'Block one Twin room on Dec 31', release = 'Release one Twin room on Dec 31'

test('a failed first read is not an empty property; retry can confirm an empty property', async () => {
  const p = board()
  assert.ok(p.part('WorkspaceLoading')); assert.equal(p.part('WorkspaceEmpty'), undefined)
  await p.answer(0, new Error('Offline'))
  assert.equal(p.part('WorkspaceError').message, 'Offline')
  assert.equal(p.part('WorkspaceEmpty'), undefined); assert.equal(p.part('StatStrip'), undefined)
  void p.part('WorkspaceError').onRetry(); assert.equal(p.reads.length, 2)
  await p.answer(1, { ...week(), roomTypes: [], availability: [] })
  assert.equal(p.part('WorkspaceEmpty').title, 'No room types'); assert.equal(p.part('WorkspaceError'), undefined)
})

test('the displayed business week crosses years; missing is distinct from zero and rows are keyed by type', async () => {
  const p = board(); await p.answer(0, week())
  assert.equal(p.notice(), 'Availability: Dec 31, 2026 – Jan 6, 2027')
  assert.deepEqual(p.figures(), [0, 2])
  assert.equal(p.cell(block).disabled, false); assert.equal(p.cell(release).disabled, false)
  assert.equal(p.cell('Block one Suite room on Dec 31').disabled, true)
  assert.equal(p.cell('Release one Suite room on Dec 31').disabled, true)
  assert.ok(p.cell('Suite on Jan 1: not loaded')); assert.equal(p.cell('Block one Suite room on Jan 1'), undefined)
})

test('both controls on the previous week stay disabled through a refresh, failure and retry', async () => {
  const p = board(); await p.answer(0, week()); void p.refresh().onClick()
  const locked = () => { assert.ok(p.cell(block).disabled); assert.ok(p.cell(release).disabled) }
  locked(); assert.match(p.notice(), /Refreshing availability.*Last loaded/)
  await p.answer(1, new Error('Offline')); locked(); assert.match(p.notice(), /out of date.*Last loaded/)
  void p.part('WorkspaceError').onRetry(); locked(); assert.match(p.notice(), /Refreshing availability/)
  await p.answer(2, week('2027-01-01', 'King'))
  assert.equal(p.cell(block), undefined); assert.equal(p.cell('Block one King room on Jan 1').disabled, false)
  assert.equal(p.part('WorkspaceError'), undefined)
})

for (const older of [week(), new Error('Old failure')]) {
  test('an older ' + (older instanceof Error ? 'failure' : 'week') + ' cannot replace the current read', async () => {
    const p = board(); const read = p.refresh().onClick
    void read(); await p.answer(1, week('2027-01-01', 'King')); await p.answer(0, older)
    assert.equal(p.cell(block), undefined); assert.equal(p.cell('Block one King room on Jan 1').disabled, false)
    assert.deepEqual(p.notices, []); assert.equal(p.part('WorkspaceError'), undefined)
  })
}

test('a superseded success cannot obscure the latest failure', async () => {
  const p = board(); void p.refresh().onClick()
  await p.answer(1, new Error('New failure')); await p.answer(0, week())
  assert.equal(p.part('WorkspaceError').message, 'New failure')
  assert.deepEqual(p.figures(), []); assert.equal(p.cell(block), undefined)
})

test('an older reply cannot end another read; a departed page does not announce a late error', async () => {
  const p = board(); await p.answer(0, week()); const read = p.refresh().onClick
  void read(); void read(); await p.answer(1, week('2027-01-01', 'King'))
  assert.ok(p.refresh().disabled); assert.ok(p.cell(block).disabled)
  p.leave(); await p.answer(2, new Error('Offline')); assert.deepEqual(p.notices, [])
})
