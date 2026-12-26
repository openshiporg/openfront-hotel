import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: when the staff list fails to load, it must be possible to load it again, or use the staff the page has since
// loaded, without reloading the page or losing what the operator has entered.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-staff-recovery.test.ts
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
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.action), ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

const KEY = 'hotel-housekeeping-commands-v1'
type Person = { id: string; name?: string }
const ana = { id: 'ana', name: 'Ana' }, ben = { id: 'ben', name: 'Ben' }, cy = { id: 'cy', name: 'Cy' }
const room = (assignedTo: Person | null, revision = 1, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: '101' }, assignedTo,
})

/** Dispatch as the page opens it, before any staff; `reads` answers each staff request in turn. */
async function dispatch(first: any[], reads: Array<Person[] | Error | Promise<Person[]>>) {
  let tasks = first, staff: Person[] = [], asked = 0, refreshes = 0, index = 0, changed = false
  const slots: any[] = [], stored = new Map([[KEY, '[]']]), sent: any[] = []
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
    '../actions': { getHousekeepingStaffCapabilities: async () => { const read = reads[asked++]; assert.ok(read, 'unexpected staff request'); if (read instanceof Error) throw read; return { staff: await read } }, updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); return { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } } })
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff, onRefresh() { refreshes++ } })
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  const field = (id: string) => all(view()).find(node => node.props.id === id)
  const change = (id: string, value: string) => { field(id).props.onChange({ target: { value } }); view() }
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  const settle = async () => { view(); await new Promise(resolve => setImmediate(resolve)); view() }
  const options = () => all(field('dispatch-staff')).filter(node => node.type === 'option').map(node => ({ value: node.props.value, label: text(node) }))
  await settle()
  return {
    settle, asked: () => asked, refreshes: () => refreshes, sent, stored: () => JSON.parse(stored.get(KEY)!),
    choose: (id: string) => change('dispatch-task', id), note: (value: string) => change('dispatch-notes', value),
    assign: (id: string) => { assert.ok(options().some(option => option.value === id), `${id} is offered`); change('dispatch-staff', id) },
    page: (next: { tasks?: any[]; staff?: Person[] }) => { tasks = next.tasks ?? tasks; staff = next.staff ?? staff; view() },
    offered: () => options().map(option => option.label),
    /** What the staff picker shows: a browser select whose value has no option shows its first one. */
    shown: () => (options().find(option => option.value === field('dispatch-staff').props.value) ?? options()[0]).label,
    notes: () => field('dispatch-notes').props.value,
    inspect: () => { all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.onChange(true); view() },
    inspected: () => all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.checked,
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    disabled: (label: RegExp) => button(label).props.disabled,
    failed: () => all(view()).some(node => node.props.title === 'The staff list could not be loaded'),
    press: async (label: RegExp) => { await button(label).props.onClick(); await settle() },
  }
}
const SAVE = /Save assignment/, RETRY = /Load staff again/, REFRESH = /Refresh tasks/
const down = new Error('fetch failed')

test('a failed staff list says so until it is loaded again, and the note, checklist and task stay', async () => {
  const ui = await dispatch([room(null)], [down, down, [ana, ben]])
  assert.equal(ui.failed(), true)
  ui.choose('task-1')
  ui.note('Lamp broken')
  ui.inspect()
  assert.equal(ui.failed(), true)
  await ui.press(RETRY)
  assert.equal(ui.failed(), true)
  await ui.press(RETRY)
  assert.deepEqual([ui.failed(), ui.offered()], [false, ['Unassigned', 'Ana', 'Ben']])
  assert.deepEqual([ui.notes(), ui.inspected(), ui.stored(), ui.sent], ['Lamp broken', true, [], []])
  ui.assign('ben')
  await ui.press(SAVE)
  assert.deepEqual(ui.stored().map((item: any) => [item.taskId, item.options.assignedToId, item.options.notes]), [['task-1', 'ben', 'Lamp broken']])
})

test('Refresh tasks also asks for a failed staff list again, and not once it has loaded', async () => {
  const ui = await dispatch([room(null)], [down, [ana]])
  await ui.press(REFRESH)
  assert.deepEqual([ui.offered(), ui.asked(), ui.refreshes()], [['Unassigned', 'Ana'], 2, 1])
  await ui.press(REFRESH)
  assert.deepEqual([ui.asked(), ui.refreshes()], [2, 2])
})

test('staff the page loads later are offered when the staff request has failed, keeping the choice made', async () => {
  const ui = await dispatch([room(null)], [down, [ana, ben, cy]])
  ui.choose('task-1')
  ui.page({ staff: [ana, ben] })
  assert.deepEqual([ui.failed(), ui.offered()], [false, ['Unassigned', 'Ana', 'Ben']])
  ui.assign('ben')
  await ui.press(REFRESH)
  assert.deepEqual([ui.shown(), ui.offered()], ['Ben', ['Unassigned', 'Ana', 'Ben', 'Cy']])
})

test('someone chosen who is missing from a newer list is never shown as Unassigned', async () => {
  const ui = await dispatch([room(ana)], [down, [ana]])
  ui.page({ staff: [ana, ben] })
  ui.choose('task-1')
  ui.assign('ben')
  await ui.press(REFRESH)
  assert.equal(ui.shown(), 'Selected staff member (no longer listed)')
  ui.assign('')
  assert.deepEqual([ui.shown(), ui.offered()], ['Unassigned', ['Unassigned', 'Ana']])
})

test('a staff failure does not replace the message about what was just saved', async () => {
  let fail = (_: Error) => {}
  const ui = await dispatch([room(ana)], [new Promise<Person[]>((_, reject) => { fail = reject })])
  assert.equal(ui.failed(), false)
  ui.choose('task-1')
  await ui.press(SAVE)
  await ui.press(REFRESH)
  assert.equal(ui.asked(), 1)
  fail(down)
  await ui.settle()
  assert.equal(ui.failed(), true)
  assert.match(ui.message(), /^Command saved on this device/)
})

test('a staff list that loads first time is asked for once and used as it is, even when empty', async () => {
  const ui = await dispatch([room(null)], [[ana]])
  ui.page({ staff: [ana, ben] })
  assert.deepEqual([ui.failed(), ui.offered(), ui.asked()], [false, ['Unassigned', 'Ana'], 1])
  const empty = await dispatch([room(null)], [[]])
  empty.page({ staff: [ben] })
  assert.deepEqual([empty.failed(), empty.offered()], [false, ['Unassigned']])
})

test('while the staff list is being loaded again the problem stays on screen and it is not asked for twice', async () => {
  let arrive = (_: Person[]) => {}
  const ui = await dispatch([room(null)], [down, new Promise<Person[]>(resolve => { arrive = resolve })])
  await ui.press(RETRY)
  assert.deepEqual([ui.failed(), ui.disabled(/Loading staff/)], [true, true])
  await ui.press(REFRESH)
  assert.deepEqual([ui.asked(), ui.refreshes()], [2, 1])
  arrive([ana])
  await ui.settle()
  assert.deepEqual([ui.failed(), ui.offered()], [false, ['Unassigned', 'Ana']])
})
