import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: when sending stops partway, the updates already accepted must show in the form, and the reason it stopped must
// survive that refresh. Nothing more is sent, and what is left on the device does not change.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-partial-send.test.ts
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
  let tasks = first, latest: any[] | null = null, refreshes = 0, index = 0, changed = false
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
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); if (device.fullOnceSending) device.full = true; const answer = await answers.shift(); if (answer instanceof Error) throw answer; return answer ?? { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { if (device.full) throw new Error('QuotaExceededError'); stored.set(key, value) } } })
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff: [], onRefresh() { refreshes++; if (latest) tasks = latest } })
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
    refreshes: () => refreshes, /** What the next refresh will bring. */ next: (tasks: any[]) => { latest = tasks },
    inspect: () => { all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.onChange(true); view() },
    inspected: () => all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.checked,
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
const conflict = 'Task assignment or notes changed; refresh and resolve the offline update conflict.'
const no = (message: string) => ({ ok: false, message }), yes = { ok: true, data: {} }
const both = (person: Person | null = null, revision = 1) => [room(person, revision), room(null, 1, 'task-2')]
const marks = (ui: any) => ui.rows().map((row: any) => `${row.is}: ${row.marks.join(', ')}`)
/** Ana saved for 101 and Ben for 102, with 101 open; the hotel will show Ana on 101 once asked. */
async function sending(...answers: any[]) {
  const ui = await dispatch(both(), [ana, ben, cy], { answers })
  await ui.save('task-2', 'ben'); await ui.save('task-1', 'ana')
  const [second, first] = ui.stored()
  const again = await dispatch(both(), [ana, ben, cy], { answers, queued: [first, second] })
  again.next(both(ana, 2))
  return again
}

test('when the second update is refused, the first shows as applied and the reason, mark and advice stay', async () => {
  const ui = await sending(yes, no(conflict))
  ui.choose('task-1')
  const [, left] = ui.stored()
  await ui.press(SEND)
  assert.deepEqual([ui.refreshes(), ui.assignee(), ui.sent.length], [1, 'ana', 2])
  assert.match(ui.message(), /^Task assignment or notes changed.* 1 earlier update was sent\. The remaining updates stay on this device\. Sending stopped at Room 102 · deep_clean\./)
  assert.deepEqual([marks(ui), ui.stored()], [['102 Ben: Refused when last sent'], [left]])
  await ui.save('task-1', 'cy')
  assert.equal(ui.stored()[1].options.expectedUpdatedAt, room(ana, 2).updatedAt)
})

test('when the second update gets no answer, the first shows as applied and the uncertainty stays', async () => {
  const ui = await sending(yes, lost)
  ui.choose('task-1')
  await ui.press(SEND)
  assert.deepEqual([ui.refreshes(), ui.assignee(), ui.sent.length], [1, 'ana', 2])
  assert.match(ui.message(), /^No answer came back for Room 102 · deep_clean, .* 1 earlier update was sent\.,This task was reassigned/)
  assert.deepEqual([marks(ui), ui.stored().length], [['102 Ben: May already be applied'], 1])
  assert.match(ui.callout()!, /1 may already have been applied/)
})

test('an accepted update whose saved copy is stuck also brings the refresh, and is not counted as an earlier one', async () => {
  const ui = await sending(yes)
  ui.choose('task-1')
  ui.device.fullOnceSending = true
  await ui.press(SEND)
  assert.deepEqual([ui.refreshes(), ui.assignee(), ui.sent.length], [1, 'ana', 1])
  assert.match(ui.message(), /^The update for Room 101 · deep_clean was sent, but/)
  assert.doesNotMatch(ui.message(), /earlier/)
})

test('when nothing was accepted there is no refresh and no claim that anything was sent', async () => {
  for (const answer of [no(conflict), lost]) {
    const ui = await sending(answer)
    await ui.press(SEND)
    assert.deepEqual([ui.refreshes(), ui.stored().length], [0, 2])
    assert.doesNotMatch(ui.message(), /earlier/)
  }
})

test('a note being typed is kept and still flagged for review beside the reason sending stopped', async () => {
  const ui = await sending(yes, no(conflict))
  ui.choose('task-1'); ui.assign('ana'); ui.note('Lamp broken')
  await ui.press(SEND)
  assert.equal(ui.notes(), 'Lamp broken')
  assert.match(ui.message(), /Sending stopped at Room 102.*This task was refreshed\. Check your unsaved note/)
})

test('work on a task the send did not change is left alone', async () => {
  const ui = await sending(yes, no(conflict))
  ui.choose('task-2'); ui.assign('cy'); ui.note('Lamp broken'); ui.inspect()
  await ui.press(SEND)
  assert.deepEqual([ui.refreshes(), ui.assignee(), ui.notes(), ui.inspected()], [1, 'cy', 'Lamp broken', true])
  assert.match(ui.message(), /Sending stopped at Room 102/)
})

test('if the refresh brings nothing new, the message still says the earlier update was sent', async () => {
  const ui = await sending(yes, no(conflict))
  ui.next(both())
  ui.choose('task-1')
  await ui.press(SEND)
  assert.equal(ui.assignee(), '')
  assert.match(ui.message(), /1 earlier update was sent/)
})

test('the reason goes away when it is dealt with: another task, a new save, or the next send', async () => {
  const stopped = async (...answers: any[]) => { const ui = await sending(yes, no(conflict), ...answers); ui.choose('task-1'); await ui.press(SEND); assert.match(ui.message(), /Sending stopped/); return ui }
  const chosen = await stopped()
  chosen.choose('task-2')
  assert.deepEqual([chosen.message(), marks(chosen)], ['', ['102 Ben: Refused when last sent']])
  const saved = await stopped()
  saved.assign('cy'); await saved.press(SAVE)
  assert.equal(saved.message(), 'Command saved on this device. Sync to persist it to the property.')
  const sent = await stopped(yes)
  await sent.press(SEND)
  assert.deepEqual([sent.message(), sent.stored(), sent.refreshes()], ['All saved updates were sent.', [], 2])
})
