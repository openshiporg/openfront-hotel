import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: once a refresh shows the selected task completed, or without it, the picker reads "Select open task", so
// nothing may be saved for that task.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-closed-selection.test.ts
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
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    sent, stored: () => JSON.parse(stored.get(KEY)!),
    choose: (id: string) => change('dispatch-task', id), assign: (id: string) => change('dispatch-staff', id), note: (value: string) => change('dispatch-notes', value),
    refresh: (next: any[]) => { tasks = next; view() },
    /** What the task picker shows: a browser select whose value has no option shows its first one. */
    task: () => {
      const picker = field('dispatch-task'), options = all(picker).filter(node => node.type === 'option')
      return text(options.find(option => option.props.value === picker.props.value) ?? options[0])
    },
    assignee: () => field('dispatch-staff').props.value,
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const done = (assignedTo: Person | null, revision: number) => ({ ...room(assignedTo, revision), status: 'completed' })

test('nothing can be saved for the selected task once someone else has completed it', async () => {
  const ui = await dispatch([room(ana), room(null, 1, 'task-2')], [ana, ben])
  ui.choose('task-1')
  ui.assign('ben')
  assert.deepEqual(ui.canSave(), [true, true])
  ui.refresh([done(ana, 2), room(null, 1, 'task-2')])
  assert.equal(ui.task(), 'Select open task')
  assert.deepEqual(ui.canSave(), [false, false])
  await ui.press(SAVE)
  await ui.press(COMPLETE)
  assert.deepEqual(ui.stored(), [])
})

test('a task completed under another assignee is not announced as reassigned and selected', async () => {
  const ui = await dispatch([room(ana)], [ana, ben])
  ui.choose('task-1')
  ui.refresh([done(ben, 2)])
  assert.equal(ui.message(), '')
})

test('after completing and sending a task, the next one can be chosen and saved as usual', async () => {
  const ui = await dispatch([room(ana), room(null, 1, 'task-2')], [ana, ben])
  ui.choose('task-1')
  await ui.press(COMPLETE)
  await ui.press(SEND)
  ui.refresh([done(ana, 2), room(null, 1, 'task-2')])
  assert.deepEqual(ui.canSave(), [false, false])
  ui.choose('task-2')
  assert.deepEqual([ui.assignee(), ui.canSave()], ['', [true, true]])
  ui.assign('ben')
  await ui.press(SAVE)
  assert.deepEqual(ui.stored().map((item: any) => [item.taskId, item.status, item.options.assignedToId]), [['task-2', 'pending', 'ben']])
})

test('a task that drops off the list cannot be saved, and is selected again with its draft if it returns unchanged', async () => {
  const ui = await dispatch([room(ana)], [ana, ben])
  ui.choose('task-1')
  ui.assign('ben')
  ui.refresh([])
  assert.deepEqual([ui.task(), ui.canSave()], ['Select open task', [false, false]])
  ui.refresh([room(ana)])
  assert.match(ui.task(), /Room 101/)
  assert.deepEqual([ui.assignee(), ui.canSave()], ['ben', [true, true]])
})

test('updates already saved for a task that was then completed are kept and still sent', async () => {
  const ui = await dispatch([room(ana)], [ana, ben])
  ui.choose('task-1')
  ui.note('Bring towels')
  await ui.press(SAVE)
  const saved = ui.stored()
  ui.refresh([done(ana, 2)])
  assert.deepEqual(ui.stored(), saved)
  await ui.press(SEND)
  assert.deepEqual(ui.sent, saved.map((item: any) => [item.taskId, item.status, item.options]))
})
