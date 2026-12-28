import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Housekeeping read and display paths only, using the calendar suite's hook pattern.
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : typeof node?.type === 'function' ? words(node.type(node.props)) : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
function mount(file: string, name: string, props: any, actions: object = {}) {
  const slots: any[] = [], toasts: string[] = []
  // No browser events or operational commands are invoked.
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps: unknown[]) => !slot || !deps || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  React.default = React; React.__esModule = true
  const toast = (title: string, more: { description: string }) => { toasts.push(`${title} | ${more.description}`) }
  // Icons and UI kit parts not named in `ports` render as an element with their own name.
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    const window = { addEventListener() {}, removeEventListener() {} }
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), window)
    return exports
  }
  const ports: Record<string, any> = {
    react: React, '../actions': actions, sonner: { toast: { success: toast, error: toast } }, '@/lib/utils': { cn: () => '' },
    '@/features/dashboard/lib/useViewerTime': { useIsMounted: () => false },
    '@/features/keystone/workforce/inspectionChecklist': { requiresInspectionChecklist: () => false },
    '@/lib/operationAttempt': {}, 'next/navigation': { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }, '@/features/platform/lib/status': { statusMeta: () => ({ label: '' }), TONE_DOT: {}, TONE_EDGE: {}, TONE_SURFACE: {} },
  }
  ports['@/features/platform/lib/format'] = { ...load('lib/format.ts'), formatMoney: String }
  ports['@/features/platform/lib/actionOutcome'] = load('lib/actionOutcome.ts')
  const module = load(file)
  const render = () => {
    index = 0; changed = false; effects = []
    const tree = module[name](props)
    effects.forEach(run => run())
    return tree
  }
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      const tree = render()
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view()
  const find = (match: (node: any) => boolean) => view().find(match)?.props
  return { props, render, view, find, part: (type: string) => find(node => node.type === type),
    button: (label: string) => find(node => node.type === 'Button' && words(node).trim() === label) }
}


const staff = ['one', 'two'].map(id => ({ id, name: 'Sam Lee', assignedRooms: 0, completedToday: 0, status: 'available' }))
const data = { canConfigure: true, rooms: [], taskTypes: ['deep_clean'], staff: staff.map((s, i) => ({ ...s, capability: {
  allowedFloors: [i + 1], allowedRoomIds: null, taskTypes: [], configured: true,
} })).reverse() }
function workspace(page = false) {
  const reads: Array<{ resolve: (data: any) => void; reject: (e: Error) => void }> = []
  const read = () => new Promise((resolve, reject) => reads.push({ resolve, reject }))
  const ui = page ? mount('housekeeping/screens/HousekeepingPage.tsx', 'HousekeepingPage', {}, { getHousekeepingWorkspace: read })
    : mount('housekeeping/components/StaffCapabilityEditor.tsx', 'default', {}, { getHousekeepingStaffCapabilities: read })
  return { ...ui, says: () => words(ui.view()[0]), async reply(index: number, value: unknown) {
    if (value instanceof Error) reads[index].reject(value)
    else reads[index].resolve(value)
    await new Promise(resolve => setImmediate(resolve))
  } }
}
function board(props = {}) {
  const ui = mount('housekeeping/components/HousekeepingDashboard.tsx', 'HousekeepingDashboard', {
    staff, rooms: [], tasks: [], metrics: { totalRooms: 0 }, ...props,
  })
  return { ...ui, says: () => words(ui.view()[0]), header: () => ui.find(n => n.props.title === 'Team').description,
    titles: () => ui.view().map(n => n.props.title).filter(Boolean),
    members: () => ui.view().filter(n => n.type === 'button' && n.props['aria-pressed'] !== undefined),
    available: () => ui.view().some(n => n.props.label === 'Available') }
}

test('skills identifies both profiles by stable ID even when the roster order differs', async () => {
  const p = workspace(); await p.reply(0, data)
  const select = () => p.find(n => n.props.id === 'capability-staff')
  assert.deepEqual(p.view().filter(n => n.type === 'option').map(words), ['Select staff member', 'Sam Lee · two', 'Sam Lee · one'])
  for (const [i, person] of staff.entries()) {
    select().onChange({ target: { value: person.id } })
    assert.equal(select().value, person.id); assert.equal(p.find(n => n.props.id === 'capability-floors').value, String(i + 1))
    assert.equal(words(p.view().find(n => n.props.role === 'status')), 'Sam Lee · ' + person.id)
  }
})

for (const old of [new Error('Late'), data]) {
  test('failed skills read offers retry; older ' + (old instanceof Error ? 'error' : 'data') + ' cannot replace empty', async () => {
    const p = workspace(); assert.ok(p.find(n => n.props['aria-label'] === 'Loading staff capabilities'))
    await p.reply(0, new Error('')); assert.ok(p.part('WorkspaceError')?.message)
    const retry = p.part('WorkspaceError').onRetry; assert.equal(typeof retry, 'function')
    void retry(); void retry(); void retry()
    await p.reply(1, new Error('Older failure during retry'))
    assert.equal(p.part('WorkspaceError'), undefined); assert.equal(p.part('WorkspaceEmpty'), undefined)
    await p.reply(3, { ...data, staff: [] }); await p.reply(2, old)
    assert.equal(p.part('WorkspaceEmpty')?.title, 'No staff profiles'); assert.equal(p.part('WorkspaceError'), undefined)
    assert.equal(p.part('NativeSelect'), undefined)
  })
}

test('view-only access stays view-only even for empty staff', async () => {
  const p = workspace(); await p.reply(0, { ...data, staff: [], canConfigure: false })
  assert.equal(p.part('Callout').title, 'View only'); assert.equal(p.part('NativeSelect'), undefined)
})

test('staff and room limits independently disclose potentially incomplete options', async () => {
  for (const [size, count] of [[499, 999], [500, 999], [499, 1000]]) {
    const p = workspace(); await p.reply(0, { ...data, rooms: Array(count), staff: Array.from({ length: size }, (_, i) => ({ id: String(i), name: 'Alex' })) })
    assert.equal(p.says().includes('display limit'), size === 500 || count === 1000)
  }
})

test('task filters retain identity across roster order changes and an unlisted same-name assignee', () => {
  const room = { id: 'r', roomNumber: '101', floor: 1, status: 'vacant' }
  const tasks = staff.map((assignedTo, i) => ({ id: String(i), assignedTo, taskType: 'deep_clean', room, status: 'pending', priority: i + 1 }))
  let selected = ''
  const p = board({ rooms: [room], tasks, onStaffChange: (id: string) => { selected = id } })
  assert.match(words(p.members()[0]), /Sam Lee · one/); assert.match(words(p.members()[1]), /Sam Lee · two/)
  assert.match(p.says(), /Assigned to Sam Lee · one/); assert.match(p.says(), /Assigned to Sam Lee · two/)
  for (const [i, person] of staff.entries()) {
    p.members()[i].props.onClick(); p.props.selectedStaff = selected
    assert.equal(selected, person.id); assert.equal(p.header(), 'Task queue filtered to Sam Lee · ' + person.id + '.')
    assert.ok(p.find(n => n.props.title === 'Task queue').actions.props.label === 'Assigned to Sam Lee · ' + person.id)
    assert.match(words(p.view().find(n => n.props.tabIndex === -1 && n.type === 'li')), new RegExp('Sam Lee · ' + person.id))
  }
  p.props.staff = [staff[0]]; assert.equal(p.header(), 'Task queue filtered to Sam Lee · two.')
  assert.match(words(p.members()[0]), /Sam Lee · one/)
  p.props.tasks = [tasks[0], { ...tasks[0], id: 'more' }]; assert.doesNotMatch(words(p.members()[0]), /Sam Lee ·/)
})

test('capped workload never implies a free person or a clear queue', () => {
  const tasks = Array.from({ length: 250 }, (_, i) => ({ id: String(i), status: 'completed', priority: 1 }))
  const p = board({ tasks: tasks.slice(1) }); assert.ok(p.available()); assert.doesNotMatch(p.says(), /display limit/)
  p.props.tasks = tasks; assert.equal(p.available(), false); assert.match(p.says(), /loaded tasks only/)
  assert.ok(p.titles().includes('No matching tasks in the loaded list'))
  p.props.tasks = []; p.props.staff = Array.from({ length: 500 }, (_, i) => ({ ...staff[0], name: 'Person ' + i, id: String(i) }))
  assert.match(p.says(), /display limit/); assert.match(words(p.members()[1]), /Person 1 · 1/)
})

test('failed refresh names the stale workload rather than advertising an empty roster or queue', async () => {
  const p = workspace(true); await p.reply(0, { assignees: [], rooms: [], tasks: [] })
  const props = () => p.part('HousekeepingDashboard'); assert.equal(props().workloadReadFailed, false)
  void props().onRefresh(); await p.reply(1, new Error('Offline')); assert.equal(props().workloadReadFailed, true)
  const view = board(props()); assert.match(view.says(), /last loaded data/)
  assert.ok(!view.titles().includes('No housekeeping staff')); assert.ok(view.titles().includes('Task queue could not be refreshed'))
  view.props.staff = staff; assert.equal(view.available(), false)
  void p.part('WorkspaceError').onRetry(); await p.reply(2, { assignees: staff, rooms: [], tasks: [] })
  assert.equal(props().workloadReadFailed, false); assert.ok(board(props()).available())
})
