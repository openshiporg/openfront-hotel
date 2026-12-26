import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: updates saved for the same task must be told apart by who they assign and their notes, on screen and in the
// name of each row's button. Saving, storing and sending them must stay as they were.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-queued-updates.test.ts
const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const compile = (file: string, ports: Record<string, unknown>, globals: Record<string, unknown> = {}): any => {
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports = {}
  Function('exports', 'require', ...Object.keys(globals), outputText)(exports, (id: string) => {
    if (id === 'react/jsx-runtime') return nodeRequire(id)
    assert.ok(id in ports, `Unexpected import ${id}`)
    return ports[id]
  }, ...Object.values(globals))
  return exports
}
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

const KEY = 'hotel-housekeeping-commands-v1'
type Person = { id: string; name?: string }
const ana = { id: 'ana', name: 'Ana' }, ben = { id: 'ben', name: 'Ben' }, cy = { id: 'cy', name: 'Cy' }
const room = (assignedTo: Person | null, revision = 1, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: '101' }, assignedTo,
})

/** Dispatch with its staff loaded; `queued` is what an earlier visit left on this device, `answers` the server's replies. */
async function dispatch(first: any[], loaded: Person[], { queued = [] as any[], answers = [] as any[] } = {}) {
  let tasks = first, index = 0, changed = false
  const slots: any[] = [], stored = new Map([[KEY, JSON.stringify(queued)]]), sent: any[] = []
  let effects: Array<() => unknown> = []
  const React = {
    useState: (initial: unknown) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: unknown) => { if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useEffect: (run: () => unknown, deps: unknown[]) => {
      const i = index++
      if (!slots[i] || deps.some((value, n) => !Object.is(value, slots[i].deps[n]))) { slots[i] = { deps }; effects.push(run) }
    },
  }
  const { HousekeepingDispatch } = compile('features/platform/housekeeping/components/HousekeepingDispatch.tsx', {
    react: { __esModule: true, default: React },
    'lucide-react': { CloudUpload: 'i', ListPlus: 'i', RefreshCw: 'i', Trash2: 'i' },
    '@/components/ui/button': { Button: 'button' },
    '@/features/platform/components/Form': { ActionMessage: 'p', CheckboxField: 'input', Field: 'label', FieldInput: 'input', FormGrid: 'div', FormNote: 'p', NativeSelect: 'select' },
    '@/features/platform/components/StatusPill': { StatusPill: 'i' },
    '@/features/platform/components/Surface': { Callout: 'div' },
    '@/features/platform/lib/format': { humanize: (value: string) => value },
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); return answers.shift() ?? { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) } })
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff: [], onRefresh() {} })
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  const field = (id: string) => all(view()).find(node => node.props.id === id)
  const change = (id: string, value: string) => { field(id).props.onChange({ target: { value } }); view() }
  const press = async (label: RegExp) => { await all(view()).find(node => node.type === 'button' && label.test(text(node))).props.onClick(); view() }
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    sent, stored: () => JSON.parse(stored.get(KEY)!),
    save: async (task: string, assignee: string, notes = '', button = /Save assignment/) => {
      change('dispatch-task', task); change('dispatch-staff', assignee); change('dispatch-notes', notes)
      await press(button)
    },
    send: () => press(/^Send \d+ saved/),
    refresh: (next: any[]) => { tasks = next; view() },
    /** Each saved update as shown, with the accessible name of its button. */
    rows: () => all(view()).filter(node => node.type === 'li').map(row => {
      const [button] = all(row).filter(node => node.type === 'button')
      assert.equal(text(button), 'Discard')
      return { shows: all(row).filter(node => node.type === 'span' && typeof node.props.children === 'string' && !node.props['aria-hidden']).map(text), name: button.props['aria-label'] as string }
    }),
  }
}
const distinct = (values: unknown[]) => new Set(values.map(value => JSON.stringify(value))).size

test('two assignments saved for one task show who each is for, in the order they were saved', async () => {
  const ui = await dispatch([room(null)], [ana, ben])
  await ui.save('task-1', 'ana')
  await ui.save('task-1', 'ben')
  const rows = ui.rows()
  assert.deepEqual(rows.map(row => row.shows), [['Room 101 · deep_clean', 'Assign to Ana'], ['Room 101 · deep_clean', 'Assign to Ben']])
  assert.deepEqual(rows.map(row => row.name), ['Discard update: Room 101 · deep_clean · pending · Assign to Ana', 'Discard update: Room 101 · deep_clean · pending · Assign to Ben'])
})

test('updates that differ only in notes, status or being unassigned are told apart too', async () => {
  const ui = await dispatch([room(ana)], [ana])
  await ui.save('task-1', 'ana', 'Bring towels')
  await ui.save('task-1', 'ana', 'Check minibar')
  await ui.save('task-1', 'ana', 'Check minibar', /Mark complete/)
  await ui.save('task-1', '')
  const rows = ui.rows()
  assert.equal(distinct(rows.map(row => row.name)), 4)
  assert.deepEqual(rows.map(row => row.shows[1]), ['Assign to Ana · Bring towels', 'Assign to Ana · Check minibar', 'Assign to Ana · Check minibar', 'Unassigned'])
})

test('updates left on this device name staff who are no longer listed when a task still does, and never read as unassigned', async () => {
  const update = (assignedToId: string, key: string) => ({ taskId: 'task-1', status: 'pending', options: { assignedToId, notes: '', idempotencyKey: key, expectedStatus: 'pending', expectedUpdatedAt: room(cy).updatedAt } })
  const ui = await dispatch([room(cy)], [ana], { queued: [update('cy', 'one'), update('gone', 'two')] })
  assert.deepEqual(ui.rows().map(row => row.shows[1]), ['Assign to Cy', 'Assign to staff member (name unavailable)'])
})

test('saving and sending are unchanged: both are kept, sent in order, and a refused one stays, named', async () => {
  const ui = await dispatch([room(null)], [ana, ben], { answers: [{ ok: true, data: {} }, { ok: false, message: 'Task changed' }] })
  await ui.save('task-1', 'ana', 'Bring towels')
  await ui.save('task-1', 'ben')
  const saved = ui.stored()
  assert.deepEqual(saved.map((item: any) => [item.taskId, item.status, Object.keys(item).length, { ...item.options, idempotencyKey: '' }]), [['ana', 'Bring towels'], ['ben', '']].map(([assignedToId, notes]) =>
    ['task-1', 'pending', 3, { assignedToId, notes, idempotencyKey: '', expectedStatus: 'pending', expectedUpdatedAt: room(null).updatedAt }]))
  await ui.send()
  assert.deepEqual(ui.sent, saved.map((item: any) => [item.taskId, item.status, item.options]))
  assert.deepEqual(ui.stored(), [saved[1]])
  ui.refresh([room(ana, 2)])
  assert.deepEqual(ui.rows().map(row => row.shows[1]), ['Assign to Ben'])
})
