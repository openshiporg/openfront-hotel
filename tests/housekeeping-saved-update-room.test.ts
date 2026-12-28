// Dispatch: an update saved on this device keeps only its task's ID. Until that task is loaded, or when it is not listed,
// its row must say so rather than show a bare ID, and two such rows must still be told apart.
// The real HousekeepingPage hands its state to the real HousekeepingDispatch. Hooks, layout components, storage and server
// actions are in memory.
// Run: node --import tsx --test tests/housekeeping-saved-update-room.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const KEY = 'hotel-housekeeping-commands-v1'
/** Any named component stands in as a plain tag. */
const tags: any = new Proxy({}, { get: (_, name) => (name === '__esModule' ? undefined : name) })
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

/** A component with its own state: `view(props)` renders it and runs its effects until nothing changes. */
function mount(file: string, name: string, ports: Record<string, unknown>, localStorage?: unknown) {
  const slots: any[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const moved = (i: number, deps: unknown[]) => !slots[i] || deps.some((value, n) => !Object.is(value, slots[i].deps[n]))
  const React = {
    useState: (initial: unknown) => { const slot = slots[index++] ??= { value: initial }; return [slot.value, (next: unknown) => { if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }] },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (moved(i, deps)) slots[i] = { deps, run }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (moved(i, deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports: any = {}
  Function('exports', 'require', 'localStorage', 'console', outputText)(exports, (id: string) => id === 'react' ? { __esModule: true, default: React } : id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? tags, localStorage, { error() {} })
  return (props = {}, beforeEffects?: (nodes: any[]) => void) => {
    let tree: any
    do {
      index = 0; changed = false; effects = []; tree = exports[name](props)
      beforeEffects?.(all(tree)); beforeEffects = undefined
      effects.forEach(run => run())
    } while (changed)
    return all(tree)
  }
}

const task = (id: string, roomNumber: string) => ({ id, status: 'pending', taskType: 'deep_clean', updatedAt: '2026-01-01T00:00:01.000Z', room: { id: `r${roomNumber}`, roomNumber }, assignedTo: null })
const update = (taskId: string) => ({ taskId, status: 'pending', options: { assignedToId: 'ana', notes: '', idempotencyKey: `key-${taskId}`, expectedStatus: 'pending', expectedUpdatedAt: '2026-01-01T00:00:01.000Z' } })
const settle = () => new Promise(resolve => setImmediate(resolve))

/** The page just reloaded with `saved` on this device; `reads` answers each load of the workspace in turn. */
function reloaded(saved: any[], reads: Array<() => Promise<any>>, send = async (): Promise<any> => ({ ok: true, data: {} })) {
  const errors: string[] = []
  const stored = new Map([[KEY, JSON.stringify(saved)]]), sent: any[] = []
  const page = mount('features/platform/housekeeping/screens/HousekeepingPage.tsx', 'HousekeepingPage', {
    'next/navigation': { useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }, sonner: { toast: { error(title: string) { errors.push(title) } } },
    '../actions': { getHousekeepingWorkspace: () => reads.shift()!() },
  })
  const dispatch = mount('features/platform/housekeeping/components/HousekeepingDispatch.tsx', 'HousekeepingDispatch', {
    '@/features/platform/lib/format': { humanize: (value: string) => value },
    '@/features/platform/lib/actionOutcome': { unwrapAction: (result: any) => result.data }, '@/features/keystone/workforce/inspectionChecklist': { requiresInspectionChecklist: (task: any) => task.taskType === 'inspection', INSPECTION_CHECKLIST_NOTE: 'Checked' },
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: [{ id: 'ana', name: 'Ana' }] }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); return send() } },
  }, { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })
  const view = () => dispatch(page().find(node => node.type === 'HousekeepingDispatch').props)
  const press = async (label: RegExp) => { const work = view().find(node => node.type === 'Button' && label.test(text(node))).props.onClick(); view(); await work; await settle(); view() }
  view()
  return {
    sent, press, errors,
    change(id: string, value: string) { view().find(node => node.props.id === id).props.onChange({ target: { value } }) },
    check() { view().find(node => node.type === 'CheckboxField').props.onChange(true) },
    switchAndPress(id: string, label: RegExp) {
      view().find(node => node.props.id === 'dispatch-task').props.onChange({ target: { value: id } })
      dispatch(page().find(node => node.type === 'HousekeepingDispatch').props, nodes => {
        const button = nodes.find(node => node.type === 'Button' && label.test(text(node)))
        assert.equal(button.props.disabled, false); button.props.onClick()
      })
    },
    current: () => page().find(node => node.type === 'HousekeepingDispatch').props,
    notice: () => view().filter(node => node.props.role === 'status').map(text).join(' '),
    send: () => view().find(node => node.type === 'Button' && /^Send 1 saved$/.test(text(node))).props.onClick,
    stored: () => JSON.parse(stored.get(KEY)!),
    /** What each saved update is called on screen; its button's name must say the same. */
    rows: () => view().filter(node => node.type === 'li').map(row => {
      const label = text(all(row).find(node => /font-medium/.test(node.props.className ?? '')))
      assert.ok(all(row).find(node => node.type === 'Button').props['aria-label'].startsWith(`Discard update: ${label} · `))
      return label
    }),
  }
}
const lists = (...tasks: any[]) => async () => ({ rooms: [], assignees: [], tasks })

test('while tasks load after a reload the row says so, then names the room', async () => {
  let arrive = (_: unknown) => {}
  const page = reloaded([update('t1')], [() => new Promise(resolve => { arrive = resolve })])
  await settle()
  assert.deepEqual(page.rows(), ['Room still loading (task reference t1)'])
  arrive(await lists(task('t1', '101'))())
  await settle()
  assert.deepEqual(page.rows(), ['Room 101 · deep_clean'])
})

test('when tasks cannot be loaded the row says so, and Refresh tasks recovers it', async () => {
  const page = reloaded([update('t1')], [async () => { throw new Error('offline') }, lists(task('t1', '101'))])
  await settle()
  assert.deepEqual(page.rows(), ['Room could not be loaded (task reference t1)'])
  await page.press(/^Refresh tasks$/)
  assert.deepEqual(page.rows(), ['Room 101 · deep_clean'])
})

test('tasks that are no longer listed are not given a room, and stay distinguishable', async () => {
  const page = reloaded([update('t1'), update('t2'), update('t3')], [lists(task('t2', '102'))])
  await settle()
  assert.deepEqual(page.rows(), ['Room unknown, task not in the current list (task reference t1)', 'Room 102 · deep_clean', 'Room unknown, task not in the current list (task reference t3)'])
})

test('nothing new is stored or sent', async () => {
  const saved = [update('t1')]
  const page = reloaded(saved, [lists(), lists()])
  await settle()
  page.rows()
  assert.deepEqual(page.stored(), saved)
  await page.press(/^Send 1 saved/)
  assert.deepEqual(page.sent, [['t1', 'pending', saved[0].options]])
  assert.deepEqual([page.stored(), page.rows()], [[], []])
})

for (const complete of [false, true]) {
  test('a quick task switch cannot transfer a note or checklist into ' + (complete ? 'completion' : 'assignment'), async () => {
    const next = { ...task('t2', '202'), taskType: 'inspection', status: 'inspection_needed', updatedAt: '2026-01-02T00:00:00.000Z', assignedTo: { id: 'ben', name: 'Ben' } }
    const page = reloaded([], [lists({ ...task('t1', '101'), taskType: 'inspection' }, next)])
    await settle(); page.change('dispatch-task', 't1'); page.change('dispatch-notes', 'Only 101'); page.check()
    page.switchAndPress('t2', complete ? /Mark complete/ : /Save assignment/)
    if (complete) {
      assert.deepEqual(page.stored(), [])
      page.check(); await page.press(/Mark complete/)
    }
    assert.deepEqual(page.stored().map((x: any) => [x.taskId, x.options.assignedToId, x.options.notes,
      x.status, x.options.expectedStatus, x.options.expectedUpdatedAt]),
      [['t2', 'ben', complete ? 'Checked' : '', complete ? 'completed' : next.status, next.status, next.updatedAt]])
    assert.deepEqual(page.sent, [])
  })
}

function deferred() {
  let resolve!: (value: any) => void, reject!: (reason: Error) => void
  const promise = new Promise<any>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const assigned = (id: string) => ({ tasks: [{ ...task('t1', '101'), assignedTo: { id, name: id } }] })

for (const older of ['succeeds', 'fails']) {
  test('an older read that ' + older + ' last cannot undo reassignment or report an obsolete error', async () => {
    const first = deferred(), page = reloaded([], [() => first.promise, async () => assigned('Ben')])
    await page.current().onRefresh()
    if (older === 'fails') first.reject(new Error('offline'))
    else first.resolve(assigned('Ana'))
    await settle()
    assert.equal(page.current().tasksRead, 'done')
    assert.equal(page.current().tasks[0].assignedTo.id, 'Ben')
    assert.deepEqual(page.errors, [])
  })
}

test('only the latest refresh ends loading; failed, stale and empty lists are distinct', async () => {
  const slow = deferred(), latest = deferred()
  const page = reloaded([], [async () => assigned('Ana'), () => slow.promise, () => latest.promise, lists()])
  await settle(); assert.equal(page.notice(), '')
  const a = page.current().onRefresh(), b = page.current().onRefresh()
  slow.resolve(assigned('Ben')); await a
  assert.equal(page.current().tasksRead, 'loading'); assert.match(page.notice(), /Loading tasks.*last loaded/)
  latest.reject(new Error('offline')); await b
  assert.equal(page.current().tasksRead, 'failed'); assert.match(page.notice(), /could not be refreshed.*last loaded/)
  assert.equal(page.current().tasks[0].assignedTo.id, 'Ana'); assert.equal(page.errors.length, 1)
  await page.press(/^Refresh tasks$/); assert.equal(page.notice(), 'No open tasks.')
  assert.deepEqual(page.sent, [])
})

test('one send per mounted Dispatch until the answer, then an explicit retry uses the same key', async () => {
  const wait = deferred(), item = update('t1')
  let attempts = 0
  const page = reloaded([item], [lists(), lists()], async () => ++attempts === 1 ? wait.promise : { ok: true, data: {} })
  await settle()
  const send = page.send(), first = send(), second = send()
  assert.equal(page.sent.length, 1)
  wait.reject(new Error('offline')); await Promise.all([first, second]); await settle()
  assert.equal(page.stored()[0].unconfirmed, true); assert.equal(page.sent.length, 1)
  await page.press(/^Send 1 saved$/)
  assert.deepEqual(page.sent, Array(2).fill(['t1', 'pending', item.options])); assert.deepEqual(page.stored(), [])
})
