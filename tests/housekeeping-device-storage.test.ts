import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: when this device cannot read or store saved updates (storage full or blocked), it must say so, never leave an
// earlier success on screen, and never lose, repeat or hide an update.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-device-storage.test.ts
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
  /** `fullOnceSending`: storage fills up while an update is on its way, after it was recorded as being sent. */
  const device = { full: false, fullOnceSending: false }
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
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); if (device.fullOnceSending) device.full = true; return answers.shift() ?? { ok: true, data: {} } } },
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
    rows: () => all(view()).filter(node => node.type === 'li').length,
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const DISCARD = /^Discard$/
const people = (items: any[]) => items.map(item => item.options.assignedToId)

test('an update this device cannot store is reported as not saved, not left under the last success, and can be retried', async () => {
  const ui = await dispatch([room(null)], [ana, ben])
  ui.choose('task-1')
  ui.assign('ana')
  await ui.press(SAVE)
  assert.match(ui.message(), /^Command saved/)
  ui.assign('ben')
  ui.note('Bring towels')
  ui.device.full = true
  for (const button of [SAVE, COMPLETE]) {
    await ui.press(button)
    assert.match(ui.message(), /^Not saved\./)
    assert.deepEqual([people(ui.stored()), ui.rows()], [['ana'], 1])
  }
  assert.deepEqual([ui.assignee(), ui.notes()], ['ben', 'Bring towels'])
  ui.device.full = false
  await ui.press(SAVE)
  assert.match(ui.message(), /^Command saved/)
  assert.deepEqual(people(ui.stored()), ['ana', 'ben'])
})

test('a sent update whose saved copy cannot be removed is reported as sent, stays listed, and nothing more is sent', async () => {
  const ui = await dispatch([room(null), room(null, 1, 'task-2')], [ana, ben])
  for (const [task, person] of [['task-1', 'ana'], ['task-2', 'ben']]) { ui.choose(task); ui.assign(person); await ui.press(SAVE) }
  const saved = ui.stored()
  ui.device.fullOnceSending = true
  await ui.press(SEND)
  assert.match(ui.message(), /Room 101 · deep_clean was sent, but .* still listed/)
  assert.deepEqual([ui.sent.length, ui.stored(), ui.rows()], [1, [{ ...saved[0], unconfirmed: true }, saved[1]], 2])
  ui.device.full = ui.device.fullOnceSending = false
  await ui.press(SEND)
  assert.match(ui.message(), /^All saved updates were sent/)
  assert.deepEqual(ui.sent.slice(1), saved.map((item: any) => [item.taskId, item.status, item.options]))
  assert.equal(ui.sent[1][2].idempotencyKey, ui.sent[0][2].idempotencyKey)
  assert.deepEqual([ui.stored(), ui.rows()], [[], 0])
})

test('with storage already full, a saved update is not sent, because it could not be recorded as being sent', async () => {
  const ui = await dispatch([room(null)], [ana])
  ui.choose('task-1'); ui.assign('ana')
  await ui.press(SAVE)
  const saved = ui.stored()
  ui.device.full = true
  await ui.press(SEND)
  assert.match(ui.message(), /^Room 101 · deep_clean was not sent\. This device could not record/)
  assert.deepEqual([ui.sent.length, ui.stored(), ui.rows()], [0, saved, 1])
})

test('a discard this device cannot store says so and keeps the update listed', async () => {
  const ui = await dispatch([room(null)], [ana])
  ui.choose('task-1')
  ui.assign('ana')
  await ui.press(SAVE)
  ui.device.full = true
  await ui.press(DISCARD)
  assert.match(ui.message(), /^Not discarded\./)
  assert.deepEqual([people(ui.stored()), ui.rows()], [['ana'], 1])
  ui.device.full = false
  await ui.press(DISCARD)
  assert.deepEqual([ui.stored(), ui.rows()], [[], 0])
})

test('saved updates that cannot be read are reported when Dispatch opens', async () => {
  const ui = await dispatch([room(null)], [ana], { queued: '{broken' })
  assert.match(ui.message(), /could not be read/)
})

test('with working storage, opening, saving, a refusal and sending read as before', async () => {
  const ui = await dispatch([room(null)], [ana], { answers: [{ ok: false, message: 'Task changed.' }] })
  assert.equal(ui.message(), '')
  ui.choose('task-1')
  ui.assign('ana')
  await ui.press(SAVE)
  assert.equal(ui.message(), 'Command saved on this device. Sync to persist it to the property.')
  await ui.press(SEND)
  assert.equal(ui.message(), 'Task changed. The remaining updates stay on this device. Sending stopped at Room 101 · deep_clean. What to do is shown on its row below.')
  assert.equal(ui.rows(), 1)
  await ui.press(SEND)
  assert.equal(ui.message(), 'All saved updates were sent.')
  assert.deepEqual(ui.stored(), [])
})
