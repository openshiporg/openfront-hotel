// Task queue: starting, holding or finishing a task removes its row and the focused button with it. Keyboard focus must
// stay in the queue, on the row that takes its place, and must never be taken from somewhere else.
// The real HousekeepingDashboard and its task rows. React's hooks, the page's focus and the layout components are in memory.
// Run: node --import tsx --test tests/housekeeping-queue-focus.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const nodeRequire = createRequire(__filename)
const file = path.resolve(__dirname, '../features/platform/housekeeping/components/HousekeepingDashboard.tsx')
/** Any named component stands in as a plain tag. */
const tags: any = new Proxy({}, { get: (_, name) => (name === '__esModule' ? undefined : name) })
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

const BODY = 'page body'
type Task = { id: string; status: string; taskType?: string }

function queue(tasks: Task[]) {
  const page = { body: BODY, activeElement: BODY as any }
  const focusable = (name: string) => ({ name, focus: () => { page.activeElement = name } })
  let slots: any[] = [], index = 0, changed = false, effects: Array<() => unknown> = []
  const React = {
    useState: (initial: unknown) => { const slot = slots[index++] ??= { value: initial }; return [slot.value, (next: unknown) => { if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }] },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => make(),
    useEffect: (run: () => unknown) => { index++; effects.push(run) },
  }
  const ports: Record<string, unknown> = {
    react: { __esModule: true, default: React }, 'react/jsx-runtime': nodeRequire('react/jsx-runtime'), 'date-fns': {},
    '@/features/dashboard/lib/useViewerTime': { useIsMounted: () => false }, '@/lib/utils': { cn: () => '' },
    '@/features/platform/lib/format': { humanize: String }, '@/features/platform/lib/status': { statusMeta: () => ({ label: '', tone: '' }), TONE_DOT: {}, TONE_SURFACE: {} },
    '@/features/keystone/workforce/inspectionChecklist': { INSPECTION_CHECKLIST_NOTE: 'Checked.', requiresInspectionChecklist: (task: Task) => task.taskType === 'inspection' },
  }
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports: any = {}
  Function('exports', 'require', 'document', outputText)(exports, (id: string) => ports[id] ?? tags, page)
  const updates: string[][] = [], metrics: any = new Proxy({}, { get: () => 0 })
  let tree: any[] = []
  const rows = () => tree.filter(node => typeof node.type === 'function' && node.props.task)
  const render = () => {
    do {
      index = 0; changed = false; effects = []
      tree = all(exports.HousekeepingDashboard({ rooms: [], staff: [], metrics, tasks: tasks.map(task => ({ taskType: 'deep_clean', priority: 1, room: { id: 'r', roomNumber: task.id }, ...task })), onUpdateTaskStatus: (...update: string[]) => updates.push(update) }))
      // As the browser and React do: a removed row takes focus with it, then refs point at what is on the page.
      if (/^button in /.test(page.activeElement) && !rows().some(row => page.activeElement === `button in ${row.props.task.id}`)) page.activeElement = BODY
      const list = tree.find(node => node.type === 'ul' && all(node).some(child => child.props.task))
      const tabs = tree.find(node => node.type === 'div' && node.props.children?.props?.label === 'Filter tasks by status')
      for (const slot of slots) if (slot && 'current' in slot && slot.current?.element) slot.current = null
      if (list?.props.ref) list.props.ref.current = { element: true, children: rows().map(row => focusable(`row ${row.props.task.id}`)) }
      if (tabs?.props.ref) tabs.props.ref.current = { element: true, querySelector: (selector: string) => selector === '[aria-pressed="true"]' ? focusable(`tab ${tabs.props.children.props.value}`) : null }
      effects.forEach(run => run())
    } while (changed)
  }
  render()
  const row = (id: string) => rows().find(node => node.props.task.id === id)!
  return {
    updates, focus: () => page.activeElement,
    tab: (value: string) => { tree.find(node => node.props.label === 'Filter tasks by status').props.onChange(value); render() },
    /** Focus reaching a button in a task's row. */
    enter: (id: string) => { page.activeElement = `button in ${id}`; row(id).props.onFocus?.() },
    leave: (id: string, to: string) => { row(id).props.onBlur?.(); page.activeElement = to },
    /** Focus moving while the page updates, when React reports no blur. */
    moved: (to: string) => { page.activeElement = to },
    act: (id: string, action: 'onStart' | 'onPause' | 'onComplete') => row(id).props[action](),
    refresh: (next: Task[]) => { tasks = next; render() },
    /** One row rendered on its own, with its own state. */
    row: (id: string) => { const kept = [slots, index] as const; slots = []; index = 0; const { type, props } = row(id); const nodes = all(type(props)); [slots, index] = kept; return { nodes, props } },
  }
}
const waiting = (...ids: string[]) => ids.map(id => ({ id, status: 'pending' }))

test('starting tasks one after another keeps focus on the row that takes the place of the one started', () => {
  const ui = queue(waiting('101', '102', '103'))
  ui.enter('101')
  ui.act('101', 'onStart')
  assert.equal(ui.focus(), 'button in 101')
  ui.refresh([{ id: '101', status: 'in_progress' }, ...waiting('102', '103')])
  assert.equal(ui.focus(), 'row 102')
  ui.enter('103')
  ui.act('103', 'onStart')
  ui.refresh(waiting('102'))
  assert.equal(ui.focus(), 'row 102')
  ui.enter('102')
  ui.act('102', 'onStart')
  ui.refresh([])
  assert.equal(ui.focus(), 'tab pending')
  assert.deepEqual(ui.updates, [['101', 'in_progress'], ['103', 'in_progress'], ['102', 'in_progress']])
})

test('Hold and Done in another view do the same, and the place follows rows removed by others', () => {
  const working = (...ids: string[]) => ids.map(id => ({ id, status: 'in_progress' }))
  const ui = queue(working('101', '102', '103', '104', '105'))
  ui.tab('in_progress')
  ui.enter('103')
  ui.refresh(working('102', '103', '104', '105'))
  assert.equal(ui.focus(), 'button in 103')
  ui.act('103', 'onPause')
  ui.refresh(working('102', '104', '105'))
  assert.equal(ui.focus(), 'row 104')
  ui.enter('102')
  ui.act('102', 'onComplete')
  ui.refresh([])
  assert.equal(ui.focus(), 'tab in_progress')
})

test('focus is left alone when it has moved on, was never in the queue, or the task did not change', () => {
  const ui = queue(waiting('101', '102'))
  ui.enter('101')
  ui.act('101', 'onStart')
  ui.leave('101', 'dispatch note')
  ui.refresh(waiting('102'))
  assert.equal(ui.focus(), 'dispatch note')
  const opened = queue(waiting('101', '102'))
  opened.enter('101')
  opened.moved('dialog')
  opened.refresh(waiting('102'))
  assert.equal(opened.focus(), 'dialog')
  const clicked = queue(waiting('101', '102'))
  clicked.act('101', 'onStart')
  clicked.refresh(waiting('102'))
  assert.equal(clicked.focus(), BODY)
  const left = queue(waiting('101', '102'))
  left.enter('101')
  left.leave('101', BODY)
  left.refresh(waiting('102'))
  assert.equal(left.focus(), BODY)
  const refused = queue(waiting('101', '102'))
  refused.enter('101')
  refused.act('101', 'onStart')
  refused.refresh(waiting('101', '102'))
  assert.equal(refused.focus(), 'button in 101')
})

test('focus is restored once: a later refresh does not take it again', () => {
  const ui = queue(waiting('101', '102', '103'))
  ui.enter('101')
  ui.refresh(waiting('102', '103'))
  assert.equal(ui.focus(), 'row 102')
  ui.leave('102', BODY)
  ui.refresh(waiting('103'))
  assert.equal(ui.focus(), BODY)
  ui.enter('103')
  ui.refresh([])
  assert.equal(ui.focus(), 'tab pending')
  ui.moved(BODY)
  ui.refresh(waiting('104'))
  assert.equal(ui.focus(), BODY)
})

test('a row can hold focus without joining the Tab order, and closing the inspection checklist returns to its button', () => {
  const ui = queue([{ id: '101', status: 'inspection_needed', taskType: 'inspection' }])
  ui.tab('inspection_needed')
  const { nodes, props } = ui.row('101')
  const [item] = nodes
  assert.deepEqual([item.type, item.props.tabIndex], ['li', -1])
  assert.ok(props.onFocus && props.onBlur)
  assert.deepEqual([item.props.onFocus, item.props.onBlur], [props.onFocus, props.onBlur])
  const button = nodes.find(node => node.type === 'Button' && text(node) === 'Pass inspection')
  let focused = false
  button.props.ref.current = { focus: () => { focused = true } }
  nodes.find(node => node.type === 'AlertDialogContent').props.onCloseAutoFocus()
  assert.equal(focused, true)
})
