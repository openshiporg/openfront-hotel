import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: pressing Save assignment or Mark complete again without changing anything must not save a second copy, which
// would be refused and block the rooms after it. Anything the operator did change is still saved.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-duplicate-save.test.ts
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
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: id === 'task-1' ? '101' : '102' }, assignedTo,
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
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); const answer = await answers.shift(); if (answer instanceof Error) throw answer; return answer ?? { ok: true, data: {} } } },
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
  const inspect = () => { all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.onChange(true); view() }
  const save = async (id: string, person: string) => { change('dispatch-task', id); change('dispatch-staff', person); await button(SAVE).props.onClick(); view() }
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    sent, save, inspect, device, stored: () => JSON.parse(stored.get(KEY)!),
    choose: (id: string) => change('dispatch-task', id), assign: (id: string) => change('dispatch-staff', id), note: (value: string) => change('dispatch-notes', value),
    refresh: (next: any[]) => { tasks = next; view() },
    /** What the task picker shows: a browser select whose value has no option shows its first one. */
    task: () => {
      const picker = field('dispatch-task'), options = all(picker).filter(node => node.type === 'option')
      return text(options.find(option => option.props.value === picker.props.value) ?? options[0])
    },
    assignee: () => field('dispatch-staff').props.value, notes: () => field('dispatch-notes').props.value,
    /** Each saved update: its room and assignee, its marks, and what its row says about a refusal. */
    rows: () => all(view()).filter(node => node.type === 'li').map(row => {
      const nodes = all(row), marks = nodes.map(node => node.props.label).filter(Boolean)
      const name = nodes.find(node => node.type === 'button').props['aria-label']
      for (const mark of marks) assert.ok(name.toLowerCase().includes(` · ${mark.toLowerCase()}`), `${name} says ${mark}`)
      return { is: `${name.match(/Room (\d+|[^·(]*)/)![1]} ${name.match(/Assign to (\w+)/)?.[1]}`, marks, says: text(nodes.filter(node => /basis-full/.test(node.props.className ?? ''))) }
    }),
    discard: async (index: number) => { await all(all(view()).filter(node => node.type === 'li')[index]).find(node => node.type === 'button').props.onClick(); view() },
    callout: () => { const node = all(view()).find(item => /saved on this device/.test(item.props.title ?? '')); return node && `${node.props.title}. ${text(node.props.children)}` },
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const lost = new TypeError('Failed to fetch')
const ALREADY = 'This update is already saved on this device. It was not saved again.'
const SAVED = 'Command saved on this device. Sync to persist it to the property.'
const conflict = 'Task assignment or notes changed; refresh and resolve the offline update conflict.'
const no = (message: string) => ({ ok: false, message })
const both = (revision = 1) => [room(null, revision), room(null, 1, 'task-2')]
/** What is saved, in order: task, assignee, note, and whether it completes the task. */
const kept = (ui: any) => ui.stored().map((item: any) => [item.taskId, item.options.assignedToId, item.options.notes, item.status].filter(Boolean).join(' '))

for (const [name, button, status] of [['Save assignment', SAVE, 'pending'], ['Mark complete', COMPLETE, 'completed']] as const) {
  test(`${name} pressed twice saves one update, and the room after it is sent`, async () => {
    const ui = await dispatch(both(), [ana, ben])
    ui.choose('task-1'); ui.assign('ana'); ui.note('Towels')
    await ui.press(button)
    assert.equal(ui.message(), SAVED)
    const [first] = ui.stored()
    await ui.press(button); await ui.press(button)
    assert.equal(ui.message(), ALREADY)
    assert.deepEqual(ui.stored(), [first])
    await ui.save('task-2', 'ben')
    assert.equal(ui.message(), SAVED)
    await ui.press(SEND)
    assert.deepEqual(ui.sent.map(([id, to, options]) => [id, to, options.assignedToId]), [['task-1', status, 'ana'], ['task-2', 'pending', 'ben']])
    assert.deepEqual(ui.sent[0][2], first.options)
    assert.deepEqual([ui.stored(), ui.message()], [[], 'All saved updates were sent.'])
  })
}

test('going back to an earlier choice is saved, and only a repeat of the latest is not', async () => {
  const ui = await dispatch(both(), [ana, ben])
  for (const person of ['ana', 'ben', 'ana', 'ana', '']) await ui.save('task-1', person)
  assert.deepEqual(kept(ui), ['task-1 ana pending', 'task-1 ben pending', 'task-1 ana pending', 'task-1 pending'])
  assert.equal(new Set(ui.stored().map((item: any) => item.options.idempotencyKey)).size, 4)
})

test('a changed note, a completion or another room is a different update; another room in between does not hide a repeat', async () => {
  const ui = await dispatch(both(), [ana, ben])
  await ui.save('task-1', 'ana')
  ui.note('Towels'); await ui.press(SAVE); await ui.press(COMPLETE)
  await ui.save('task-2', 'ana')
  ui.choose('task-1'); ui.assign('ana'); ui.note('  Towels ')
  await ui.press(COMPLETE)
  assert.equal(ui.message(), ALREADY)
  assert.deepEqual(kept(ui), ['task-1 ana pending', 'task-1 ana Towels pending', 'task-1 ana Towels completed', 'task-2 ana pending'])
})

test('a newer version of the task, or a changed status at the same version, is a different update', async () => {
  const ui = await dispatch(both(), [ana])
  await ui.save('task-1', 'ana')
  ui.refresh(both(2)); ui.assign('ana')
  await ui.press(SAVE)
  assert.deepEqual(ui.stored().map((item: any) => item.options.expectedUpdatedAt), [room(null, 1).updatedAt, room(null, 2).updatedAt])
  await ui.press(COMPLETE)
  ui.refresh([{ ...room(null, 2), status: 'in_progress' }, room(null, 1, 'task-2')])
  await ui.press(COMPLETE)
  assert.deepEqual(ui.stored().slice(2).map((item: any) => [item.status, item.options.expectedStatus]), [['completed', 'pending'], ['completed', 'in_progress']])
})

test('an inspection passed with the same note is a different update from one saved before the checklist', async () => {
  const ui = await dispatch([{ ...room(null), taskType: 'inspection', status: 'inspection_needed' }], [ana])
  await ui.save('task-1', 'ana')
  ui.inspect()
  await ui.press(SAVE); await ui.press(SAVE)
  assert.equal(ui.stored().length, 2)
  assert.notEqual(ui.stored()[1].options.notes, '')
})

test('after a reload the same update is not saved again', async () => {
  const ui = await dispatch(both(), [ana])
  await ui.save('task-1', 'ana')
  const reopened = await dispatch(both(), [ana], { queued: ui.stored() })
  await reopened.save('task-1', 'ana')
  assert.deepEqual([reopened.stored(), reopened.message()], [ui.stored(), ALREADY])
})

test('a refused or unconfirmed update is kept with its key and mark, and is only sent again by pressing Send', async () => {
  for (const [answer, mark] of [[no('Selected staff member is not assigned to this floor.'), 'Refused when last sent'], [lost, 'May already be applied']] as const) {
    const ui = await dispatch(both(), [ana, ben], { answers: [answer] })
    await ui.save('task-1', 'ana'); await ui.save('task-2', 'ben')
    await ui.press(SEND)
    const before = ui.stored()
    await ui.save('task-1', 'ana')
    assert.deepEqual([ui.message(), ui.stored(), ui.sent.length], [ALREADY, before, 1])
    assert.deepEqual(ui.rows().map((row: any) => row.marks), [[mark], []])
    await ui.press(SEND)
    assert.equal(ui.sent[1][2].idempotencyKey, ui.sent[0][2].idempotencyKey)
    assert.deepEqual([ui.stored(), ui.sent.length], [[], 3])
  }
})

test('after a conflict, the update entered again for the refreshed task is saved', async () => {
  const ui = await dispatch(both(), [ana], { answers: [no(conflict)] })
  await ui.save('task-1', 'ana')
  await ui.press(SEND)
  ui.refresh(both(2))
  await ui.save('task-1', 'ana')
  assert.equal(ui.message(), SAVED)
  await ui.discard(0)
  await ui.press(SEND)
  assert.deepEqual([ui.stored(), ui.sent.at(-1)[2].expectedUpdatedAt], [[], room(null, 2).updatedAt])
})

test('an update the device could not store, or one that was discarded, can be saved', async () => {
  const ui = await dispatch(both(), [ana])
  ui.device.full = true
  await ui.save('task-1', 'ana')
  assert.match(ui.message(), /^Not saved\./)
  ui.device.full = false
  await ui.press(SAVE)
  assert.deepEqual([ui.message(), kept(ui)], [SAVED, ['task-1 ana pending']])
  await ui.discard(0)
  await ui.press(SAVE)
  assert.deepEqual([ui.message(), kept(ui)], [SAVED, ['task-1 ana pending']])
})

test('a note that is already saved is cleared by the next version of the task, as after any save', async () => {
  const ui = await dispatch(both(), [ana])
  ui.choose('task-1'); ui.assign('ana'); ui.note('Towels')
  await ui.press(SAVE)
  ui.note('Towels')
  await ui.press(SAVE)
  assert.equal(ui.message(), ALREADY)
  await ui.press(SEND)
  ui.refresh([room(ana, 2), room(null, 1, 'task-2')])
  assert.equal(ui.notes(), '')
})
