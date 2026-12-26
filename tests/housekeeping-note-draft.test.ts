import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: a note being typed must survive a refresh that brings a newer revision of its task, without being saved twice,
// saved for another task, or carrying an old checklist confirmation with it.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-note-draft.test.ts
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
async function dispatch(first: any[], loaded: Person[], { queued = [] as any[] | string, answers = [] as any[] } = {}) {
  let tasks = first, index = 0, changed = false
  const device = { full: false }
  const slots: any[] = [], stored = new Map([[KEY, typeof queued === 'string' ? queued : JSON.stringify(queued)]]), sent: any[] = []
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
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { if (device.full) throw new Error('QuotaExceededError'); stored.set(key, value) } } })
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
    sent, device, stored: () => JSON.parse(stored.get(KEY)!),
    choose: (id: string) => change('dispatch-task', id), assign: (id: string) => change('dispatch-staff', id), note: (value: string) => change('dispatch-notes', value),
    refresh: (next: any[]) => { tasks = next; view() },
    /** What the task picker shows: a browser select whose value has no option shows its first one. */
    task: () => {
      const picker = field('dispatch-task'), options = all(picker).filter(node => node.type === 'option')
      return text(options.find(option => option.props.value === picker.props.value) ?? options[0])
    },
    assignee: () => field('dispatch-staff').props.value, notes: () => field('dispatch-notes').props.value,
    inspect: () => { all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.onChange(true); view() },
    inspected: () => all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.checked,
    rows: () => all(view()).filter(node => node.type === 'li').length,
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const DRAFT = 'Lamp broken, guest reported leak'
const saved = (ui: any) => ui.stored().map((item: any) => [item.taskId, item.options.notes, item.options.expectedUpdatedAt])

test('a note being typed survives a colleague changing the task, says so, and is saved against the new revision', async () => {
  const ui = await dispatch([room(ana)], [ana, ben])
  ui.choose('task-1')
  ui.note(DRAFT)
  ui.refresh([room(ana, 2)])
  assert.equal(ui.notes(), DRAFT)
  assert.match(ui.message(), /Check your unsaved note/)
  ui.refresh([room(ben, 3)])
  assert.deepEqual([ui.notes(), ui.assignee()], [DRAFT, 'ben'])
  assert.match(ui.message(), /reassigned/)
  assert.deepEqual(ui.stored(), [])
  await ui.press(SAVE)
  assert.deepEqual(saved(ui), [['task-1', DRAFT, room(ben, 3).updatedAt]])
})

test('a note already saved is cleared by the next revision, so it cannot be added twice', async () => {
  const ui = await dispatch([room(ana)], [ana])
  ui.choose('task-1')
  ui.note(DRAFT)
  await ui.press(SAVE)
  await ui.press(SEND)
  ui.refresh([room(ana, 2)])
  assert.deepEqual([ui.notes(), ui.message()], ['', ''])
  await ui.press(SAVE)
  assert.deepEqual(saved(ui), [['task-1', '', room(ana, 2).updatedAt]])
})

test('a different note typed after saving is kept when the saved one is sent', async () => {
  const ui = await dispatch([room(ana)], [ana])
  ui.choose('task-1')
  ui.note('Bring towels')
  await ui.press(SAVE)
  ui.note(DRAFT)
  await ui.press(SEND)
  ui.refresh([room(ana, 2)])
  assert.equal(ui.notes(), DRAFT)
})

test('a note never follows the operator to another task, or back again', async () => {
  const tasks = (revision: number) => [room(ana, revision), room(ben, revision, 'task-2')]
  const ui = await dispatch(tasks(1), [ana, ben])
  ui.choose('task-1')
  ui.note(DRAFT)
  ui.refresh(tasks(2))
  ui.choose('task-2')
  assert.deepEqual([ui.notes(), ui.message()], ['', ''])
  ui.refresh(tasks(3))
  assert.equal(ui.notes(), '')
  ui.choose('task-1')
  assert.equal(ui.notes(), '')
})

test('a note for a task that was completed or dropped off is not saved, says so, and returns with an unchanged task', async () => {
  const ui = await dispatch([room(ana), room(null, 1, 'task-2')], [ana])
  ui.choose('task-1')
  ui.note(DRAFT)
  ui.refresh([room(null, 1, 'task-2')])
  assert.match(ui.message(), /no longer open.*not been saved/)
  await ui.press(SAVE)
  assert.deepEqual(ui.stored(), [])
  ui.refresh([room(ana), room(null, 1, 'task-2')])
  assert.equal(ui.notes(), DRAFT)
  ui.refresh([{ ...room(ana, 2), status: 'completed' }, room(null, 1, 'task-2')])
  assert.match(ui.message(), /no longer open.*not been saved/)
  ui.choose('task-2')
  assert.equal(ui.notes(), '')
})

test('a newer revision still clears the checklist confirmation while the note stays', async () => {
  const inspection = (revision: number) => ({ ...room(ana, revision), taskType: 'inspection', status: 'inspection_needed' })
  const ui = await dispatch([inspection(1)], [ana])
  ui.choose('task-1')
  ui.inspect()
  ui.note(DRAFT)
  assert.equal(ui.inspected(), true)
  ui.refresh([inspection(2)])
  assert.deepEqual([ui.inspected(), ui.notes()], [false, DRAFT])
  await ui.press(COMPLETE)
  assert.deepEqual(ui.stored(), [])
})

test('a note this device could not store stays through a refresh, and a blank one brings no message', async () => {
  const ui = await dispatch([room(ana)], [ana])
  ui.choose('task-1')
  ui.note(DRAFT)
  ui.device.full = true
  await ui.press(SAVE)
  ui.refresh([room(ana, 2)])
  assert.equal(ui.notes(), DRAFT)
  ui.note('  ')
  ui.refresh([room(ana, 3)])
  assert.deepEqual([ui.notes(), ui.message()], ['', ''])
})
