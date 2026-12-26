import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: a refresh that brings a newer assignment must win over the one shown before it, while an assignee the
// operator has just chosen survives refreshes that did not reassign the task.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server action are in memory.
// Run: node --import tsx --test tests/housekeeping-assignee-refresh.test.ts
const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const compile = (file: string, ports: Record<string, unknown>, globals: Record<string, unknown> = {}): any => {
  const { outputText, diagnostics } = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), { fileName: file, reportDiagnostics: true, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  assert.equal(diagnostics?.length, 0, `${file} does not parse`)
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

const staff = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }, { id: 'cy', name: 'Cy' }]
const room = (assignee: string | null, revision: number, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`,
  room: { roomNumber: id === 'task-1' ? '101' : '202' }, assignedTo: assignee ? { id: assignee } : null,
})

function dispatch(first: any[]) {
  let tasks = first, index = 0, changed = false
  const slots: any[] = [], stored = new Map<string, string>(), sent: any[] = []
  const same = (a: any[], b: any[]) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  let effects: Array<() => unknown> = []
  const React = {
    useState: (initial: unknown) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: unknown) => { if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useEffect: (run: () => unknown, deps: unknown[]) => {
      const i = index++
      if (!slots[i] || !same(slots[i].deps, deps)) { slots[i] = { deps }; effects.push(run) }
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
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); return { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) } })
  // Render, run due effects, and repeat until nothing changes, as React does before the next click.
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff, onRefresh() {} })
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  const field = (id: string) => all(view()).find(node => node.props.id === id)
  view()
  return {
    sent,
    choose: (id: string) => { field('dispatch-task').props.onChange({ target: { value: id } }); view() },
    assign: (id: string) => { field('dispatch-staff').props.onChange({ target: { value: id } }); view() },
    assignee: () => field('dispatch-staff').props.value,
    refresh: (next: any[]) => { tasks = next; view() },
    press: async (label: RegExp) => { await all(view()).find(node => node.type === 'button' && label.test(text(node))).props.onClick() },
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
  }
}

for (const [action, status] of [['Save assignment', 'pending'], ['Mark complete', 'completed']]) {
  test(`${action} after a refresh keeps the newer assignment instead of handing the room back`, async () => {
    const ui = dispatch([room('ana', 1)])
    ui.choose('task-1')
    assert.equal(ui.assignee(), 'ana')
    ui.refresh([room('ben', 2)])
    assert.equal(ui.assignee(), 'ben')
    assert.match(ui.message(), /reassigned/)
    await ui.press(new RegExp(action))
    await ui.press(/^Send 1 saved/)
    assert.deepEqual(ui.sent.map(([id, to, options]) => [id, to, options.assignedToId, options.expectedUpdatedAt]), [['task-1', status, 'ben', room('ben', 2).updatedAt]])
  })
}

test('a room unassigned elsewhere is not assigned again', () => {
  const ui = dispatch([room('ana', 1)])
  ui.choose('task-1')
  ui.refresh([room(null, 2)])
  assert.equal(ui.assignee(), '')
})

test('an assignee just chosen survives a newer revision that did not reassign the task, and is what gets sent', async () => {
  const ui = dispatch([room('ana', 1), room(null, 1, 'task-2')])
  ui.choose('task-1')
  ui.assign('ben')
  ui.refresh([room('ana', 1), room('cy', 2, 'task-2')])
  ui.refresh([room('ana', 2), room('cy', 2, 'task-2')])
  assert.equal(ui.assignee(), 'ben')
  assert.equal(ui.message(), '')
  await ui.press(/Save assignment/)
  await ui.press(/^Send 1 saved/)
  assert.equal(ui.sent[0][2].assignedToId, 'ben')
})

test('a choice made over an assignment that has since changed gives way to it, and can be made again', () => {
  const ui = dispatch([room('ana', 1)])
  ui.choose('task-1')
  ui.assign('cy')
  ui.refresh([room('ben', 2)])
  assert.equal(ui.assignee(), 'ben')
  ui.assign('cy')
  ui.refresh([room('ben', 3)])
  assert.equal(ui.assignee(), 'cy')
})

test('after an assignment is sent, a later one by someone else is still picked up', () => {
  const ui = dispatch([room('ana', 1)])
  ui.choose('task-1')
  ui.assign('ben')
  ui.refresh([room('ben', 2)])
  assert.deepEqual([ui.assignee(), ui.message()], ['ben', ''])
  ui.refresh([room('ana', 3)])
  assert.equal(ui.assignee(), 'ana')
})

test('switching tasks shows each task\'s own assignee without a reassignment message', () => {
  const ui = dispatch([room('ana', 1), room('ben', 1, 'task-2')])
  ui.choose('task-1')
  ui.assign('cy')
  ui.choose('task-2')
  assert.deepEqual([ui.assignee(), ui.message()], ['ben', ''])
  ui.choose('task-1')
  assert.deepEqual([ui.assignee(), ui.message()], ['ana', ''])
})

test('a task that drops off the list is not called reassigned, and a choice for it is still there if it returns unchanged', () => {
  const ui = dispatch([room('ana', 1)])
  ui.choose('task-1')
  ui.assign('ben')
  ui.refresh([])
  assert.deepEqual([ui.assignee(), ui.message()], ['ben', ''])
  ui.refresh([room('ana', 1)])
  assert.deepEqual([ui.assignee(), ui.message()], ['ben', ''])
})
