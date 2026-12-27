import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: when a saved update is refused, sending stops there. Its own row must be marked, with the reason and what to
// do, and the operator told how many later updates were not tried. What is stored, sent and discarded must not change.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-refused-update.test.ts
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
  const save = async (id: string, person: string) => { change('dispatch-task', id); change('dispatch-staff', person); await button(SAVE).props.onClick(); view() }
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    sent, save, device, stored: () => JSON.parse(stored.get(KEY)!),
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
const REFUSED = 'Refused when last sent', UNSURE = 'May already be applied'
const conflict = 'Task assignment or notes changed; refresh and resolve the offline update conflict.'
const CONFLICT_ADVICE = `Reason: ${conflict} Sending this saved copy again cannot succeed. Refresh tasks and review the task first. Then discard this copy, and enter the update again if it is still needed.`
const no = (message: string) => ({ ok: false, message }), yes = { ok: true, data: {} }
const marks = (ui: any) => ui.rows().map((row: any) => `${row.is}: ${row.marks.join(', ')}`)
const both = (revision = 1) => [room(null, revision), room(null, 1, 'task-2')]

test('a refusal of the first update marks its row, names its room, counts the untried ones and says how to recover', async () => {
  const ui = await dispatch(both(), [ana, ben], { answers: [no(conflict)] })
  await ui.save('task-1', 'ana'); await ui.save('task-2', 'ben'); await ui.save('task-2', 'ana')
  const before = ui.stored()
  await ui.press(SEND)
  assert.equal(ui.message(), `${conflict} The remaining updates stay on this device. Sending stopped at Room 101 · deep_clean. 2 later updates have not been tried. What to do is shown on its row below.`)
  assert.deepEqual(marks(ui), [`101 Ana: ${REFUSED}`, '102 Ben: ', '102 Ana: '])
  assert.deepEqual(ui.rows().map((row: any) => row.says), [`${CONFLICT_ADVICE} 2 later updates have not been tried.`, '', ''])
  assert.deepEqual([ui.stored(), ui.sent.length], [before, 1])
})

test('after some are accepted, only the refused one of two updates for the same room is marked', async () => {
  const ui = await dispatch(both(), [ana, ben], { answers: [yes, no(conflict)] })
  await ui.save('task-1', 'ana'); await ui.save('task-1', 'ben'); await ui.save('task-1', 'ana'); await ui.save('task-2', 'ana')
  const [, ...left] = ui.stored()
  await ui.press(SEND)
  assert.deepEqual(marks(ui), [`101 Ben: ${REFUSED}`, '101 Ana: ', '102 Ana: '])
  assert.match(ui.message(), /Sending stopped at Room 101 · deep_clean\. 2 later updates have not been tried/)
  assert.deepEqual([ui.stored(), ui.sent.map(([id, , options]) => [id, options.assignedToId])], [left, [['task-1', 'ana'], ['task-1', 'ben']]])
})

test('the mark and advice survive a refresh of that task, and discarding then entering it again recovers', async () => {
  const ui = await dispatch(both(), [ana, ben], { answers: [no(conflict)] })
  await ui.save('task-2', 'ben'); await ui.save('task-1', 'ana')
  ui.choose('task-2')
  await ui.press(SEND)
  ui.refresh([room(null), room(cy, 2, 'task-2')])
  assert.deepEqual(marks(ui), [`102 Ben: ${REFUSED}`, '101 Ana: '])
  assert.match(ui.rows()[0].says, /1 later update has not been tried\.$/)
  await ui.save('task-2', 'ben')
  assert.deepEqual(marks(ui), [`102 Ben: ${REFUSED}`, '101 Ana: ', '102 Ben: '])
  assert.match(ui.rows()[0].says, /2 later updates have not been tried\.$/)
  await ui.discard(0)
  assert.deepEqual(marks(ui), ['101 Ana: ', '102 Ben: '])
  await ui.press(SEND)
  assert.deepEqual([ui.stored(), ui.message()], [[], 'All saved updates were sent.'])
  assert.equal(ui.sent.at(-1)[2].expectedUpdatedAt, room(cy, 2).updatedAt)
})

test('a mark never outlives the send it came from', async () => {
  const ui = await dispatch(both(), [ana], { answers: [no('Selected staff member is not assigned to this floor.'), yes, no(conflict), lost] })
  await ui.save('task-1', 'ana'); await ui.save('task-2', 'ana')
  await ui.press(SEND)
  assert.deepEqual(marks(ui), [`101 Ana: ${REFUSED}`, '102 Ana: '])
  await ui.press(SEND)
  assert.deepEqual(marks(ui), [`102 Ana: ${REFUSED}`])
  assert.doesNotMatch(ui.rows()[0].says + ui.message(), /later update/)
  await ui.press(SEND)
  assert.deepEqual(marks(ui), [`102 Ana: ${UNSURE}`])
  assert.match(ui.message(), /^No answer came back/)
  const reopened = await dispatch(both(), [ana], { queued: ui.stored() })
  assert.deepEqual(marks(reopened), [`102 Ana: ${UNSURE}`])
})

test('an update whose earlier outcome is unknown stays marked as unknown when a later try is refused', async () => {
  const ui = await dispatch(both(), [ana], { answers: [lost, no(conflict)] })
  await ui.save('task-1', 'ana'); await ui.save('task-2', 'ana')
  await ui.press(SEND)
  assert.deepEqual(marks(ui), [`101 Ana: ${UNSURE}`, '102 Ana: '])
  await ui.press(SEND)
  assert.deepEqual(marks(ui).map((mark: string) => mark.split(': ')[1].split(', ').sort()), [[UNSURE, REFUSED], ['']])
  assert.match(ui.callout()!, /1 may already have been applied.*does not undo it/)
})

test('only a changed task is said to be beyond sending again, using the wording the server really has', async () => {
  const server = readFileSync(path.join(root, 'features/keystone/workforce/housekeepingTasks.ts'), 'utf8')
  assert.ok(server.includes(`'${conflict}'`))
  assert.match(server, /`Task changed from \$\{expectedStatus\} to \$\{task\.status\}; refresh and resolve the offline update conflict\.`/)
  for (const [reason, final] of [[conflict, true], ['Task changed from pending to in_progress; refresh and resolve the offline update conflict.', true], ['Selected staff member is not assigned to this floor.', false]] as const) {
    const ui = await dispatch(both(), [ana], { answers: [no(reason)] })
    await ui.save('task-1', 'ana')
    await ui.press(SEND)
    assert.equal(/cannot succeed/.test(ui.rows()[0].says), final, reason)
    assert.equal(/Discard this copy only if it is no longer needed/.test(ui.rows()[0].says), !final, reason)
  }
})

test('an update too old to send is marked as that, not as refused, and a room that is not loaded is not guessed', async () => {
  const old = { taskId: 'gone', status: 'pending', options: { assignedToId: 'ana', notes: '', idempotencyKey: 'old', expectedStatus: 'pending' } }
  const ui = await dispatch([room(null)], [ana], { queued: [old] })
  await ui.press(SEND)
  assert.deepEqual([ui.rows()[0].marks, ui.sent.length, ui.stored()], [['Too old to send'], 0, [old]])
  assert.match(ui.message(), /Sending stopped at Room unknown, task not in the current list \(task reference gone\)/)
  assert.match(ui.rows()[0].says, /^Sending this saved copy again cannot succeed/)
})

test('the message follows the list: the count drops as later updates are discarded, and it goes with the refused row', async () => {
  const ui = await dispatch(both(), [ana, ben], { answers: [no(conflict)] })
  await ui.save('task-1', 'ana'); await ui.save('task-2', 'ana'); await ui.save('task-2', 'ben')
  await ui.press(SEND)
  await ui.discard(1)
  assert.match(ui.message(), /Sending stopped at Room 101 · deep_clean\. 1 later update has not been tried/)
  assert.match(ui.rows()[0].says, /1 later update has not been tried\.$/)
  await ui.discard(0)
  assert.deepEqual([ui.message(), marks(ui), ui.sent.length], ['', ['102 Ben: '], 1])
})
