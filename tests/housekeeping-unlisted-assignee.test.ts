import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: an assigned task must never read "Unassigned" because its assignee is missing from the staff list.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-unlisted-assignee.test.ts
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

type Person = { id: string; name?: string }
const ana = { id: 'ana', name: 'Ana' }, ben = { id: 'ben', name: 'Ben' }, cy = { id: 'cy', name: 'Cy' }
const room = (assignedTo: Person | null, revision = 1, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: '101' }, assignedTo,
})

/** Opens Dispatch as the page does, before any staff have loaded; `loadStaff` settles the staff request. */
function dispatch(first: any[], loadStaff: () => Promise<{ staff: Person[] }>) {
  let tasks = first, index = 0, changed = false
  const slots: any[] = [], stored = new Map<string, string>(), sent: any[] = []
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
    '../actions': { getHousekeepingStaffCapabilities: loadStaff, updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); return { ok: true, data: {} } } },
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
  const options = () => all(field('dispatch-staff')).filter(node => node.type === 'option').map(node => ({ value: node.props.value, label: text(node) }))
  view()
  return {
    sent,
    options: () => options().map(option => option.label),
    // A browser select whose value has no option shows its first one.
    shown: () => (options().find(option => option.value === field('dispatch-staff').props.value) ?? options()[0]).label,
    choose: (id: string) => change('dispatch-task', id),
    assign: (id: string) => { assert.ok(options().some(option => option.value === id)); change('dispatch-staff', id) },
    refresh: (next: any[]) => { tasks = next; view() },
    settle: () => new Promise(resolve => setImmediate(resolve)),
    save: async () => {
      for (const label of [/Save assignment/, /^Send 1 saved/]) await all(view()).find(node => node.type === 'button' && label.test(text(node))).props.onClick()
      return sent.at(-1)[2].assignedToId
    },
  }
}
const lists = (...staff: Person[]) => async () => ({ staff })

test('an assignee who is no longer on the staff list is shown, and is what gets saved', async () => {
  const ui = dispatch([room(ana)], lists(ben))
  await ui.settle()
  ui.choose('task-1')
  assert.equal(ui.shown(), 'Ana (current assignee)')
  assert.equal(await ui.save(), 'ana')
})

test('choosing Unassigned over an unlisted assignee clears them, and they can still be chosen back', async () => {
  const ui = dispatch([room(ana)], lists(ben))
  await ui.settle()
  ui.choose('task-1')
  ui.assign('')
  assert.equal(ui.shown(), 'Unassigned')
  ui.assign('ana')
  ui.assign('')
  assert.equal(await ui.save(), null)
})

test('while staff are loading, or cannot be loaded, an assigned task still names its assignee', async () => {
  const failed = dispatch([room(ana)], async () => { throw new Error('offline') })
  await failed.settle()
  failed.choose('task-1')
  assert.equal(failed.shown(), 'Ana (current assignee)')

  let arrive = (_: { staff: Person[] }) => {}
  const slow = dispatch([room(ana)], () => new Promise(resolve => { arrive = resolve }))
  slow.choose('task-1')
  assert.equal(slow.shown(), 'Ana (current assignee)')
  arrive({ staff: [ana, ben] })
  await slow.settle()
  assert.equal(slow.shown(), 'Ana')
  assert.deepEqual(slow.options(), ['Unassigned', 'Ana', 'Ben'])
})

test('a refresh that reassigns the task to someone unlisted shows them; one that does not keeps the choice', async () => {
  const ui = dispatch([room(ana)], lists(ana, ben))
  await ui.settle()
  ui.choose('task-1')
  ui.assign('ben')
  ui.refresh([room(ana, 2)])
  assert.equal(ui.shown(), 'Ben')
  ui.refresh([room(cy, 3)])
  assert.equal(ui.shown(), 'Cy (current assignee)')
  assert.equal(await ui.save(), 'cy')
})

test('listed assignees and unassigned tasks get no extra option', async () => {
  const ui = dispatch([room(ana), room(null, 1, 'task-2'), room({ id: 'gone' }, 1, 'task-3')], lists(ana, ben))
  await ui.settle()
  assert.deepEqual(ui.options(), ['Unassigned', 'Ana', 'Ben'])
  ui.choose('task-1')
  assert.deepEqual([ui.shown(), ui.options()], ['Ana', ['Unassigned', 'Ana', 'Ben']])
  ui.choose('task-3')
  assert.equal(ui.shown(), 'Name unavailable (current assignee)')
  ui.choose('task-2')
  assert.deepEqual([ui.shown(), ui.options()], ['Unassigned', ['Unassigned', 'Ana', 'Ben']])
})
