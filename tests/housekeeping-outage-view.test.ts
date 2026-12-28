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


const rooms = [{ id: 'b', roomNumber: '101', floor: 1, status: 'vacant' }, { id: 'a', roomNumber: '101A', floor: 2, status: 'maintenance' }]
const rows = ['a', 'b'].map((roomId, index) => ({ id: String(index), roomId, status: 'scheduled', reason: 'Repair ' + index, startDate: '2027-01-01', endDate: '2027-01-03' }))
function workspace(page = false) {
  const reads: Array<{ resolve: (data: any) => void; reject: (e: Error) => void }> = []
  const read = () => new Promise((resolve, reject) => reads.push({ resolve, reject }))
  const ui = page ? mount('housekeeping/screens/HousekeepingPage.tsx', 'HousekeepingPage', {}, { getHousekeepingWorkspace: read })
    : mount('housekeeping/components/RoomOutageControls.tsx', 'RoomOutageControls', { rooms, roomsRead: 'done' }, { getRoomOutagesAction: read })
  return {
    ...ui, reads,
    says: () => words(ui.view()[0]),
    async reply(index: number, value: unknown) {
      if (value instanceof Error) reads[index].reject(value)
      else reads[index].resolve(value)
      await new Promise(resolve => setImmediate(resolve))
    },
  }
}

test('pending and rejected outage reads are not a count; retry can confirm zero', async () => {
  const p = workspace()
  assert.ok(p.part('WorkspaceLoading')); assert.doesNotMatch(p.says(), /Scheduled outages.*\(0\)/)
  await p.reply(0, new Error('Offline')); assert.equal(p.part('WorkspaceError').message, 'Offline')
  assert.doesNotMatch(p.says(), /Scheduled outages.*\(0\)/); assert.equal(p.part('WorkspaceEmpty'), undefined)
  p.part('WorkspaceError').onRetry(); assert.ok(p.part('WorkspaceLoading')); assert.equal(p.part('WorkspaceError'), undefined)
  await p.reply(1, [{ ...rows[0], status: 'cancelled' }]); assert.match(p.says(), /Scheduled outages \(0\)/)
  assert.equal(p.part('WorkspaceEmpty').title, 'No scheduled outages')
  assert.equal(p.part('WorkspaceError'), undefined)
})

test('empty error message still shows a recoverable outage failure', async () => {
  const p = workspace(); await p.reply(0, new Error(''))
  assert.ok(p.part('WorkspaceError')?.message); assert.equal(p.part('WorkspaceLoading'), undefined)
})

for (const old of [rows, new Error('late')]) {
  test('older ' + (old instanceof Error ? 'error' : 'outages') + ' cannot obscure latest retry', async () => {
    const p = workspace(); await p.reply(0, new Error('offline')); const retry = p.part('WorkspaceError').onRetry
    retry(); retry(); await p.reply(2, []); await p.reply(1, old)
    assert.equal(p.part('WorkspaceEmpty')?.title, 'No scheduled outages'); assert.equal(p.part('WorkspaceError'), undefined)
  })
}

test('older successful retry cannot publish before latest resolves or mask its failure', async () => {
  const p = workspace(); await p.reply(0, new Error('offline')); const retry = p.part('WorkspaceError').onRetry
  retry(); retry(); await p.reply(1, rows); assert.ok(p.part('WorkspaceLoading'))
  await p.reply(2, new Error('Newest')); assert.equal(p.part('WorkspaceError').message, 'Newest')
})

test('a stale failure cannot interrupt a pending retry', async () => {
  const p = workspace(); await p.reply(0, new Error('offline')); const retry = p.part('WorkspaceError').onRetry
  retry(); retry(); await p.reply(1, new Error('late')); assert.ok(p.part('WorkspaceLoading'))
  await p.reply(2, rows); assert.match(p.says(), /Scheduled outages \(2\)/)
})

test('room names follow IDs, not array order; a retained selection never masquerades as the placeholder', async () => {
  const p = workspace(); p.props.rooms = []; p.props.roomsRead = 'loading'; await p.reply(0, rows)
  assert.match(p.says(), /Loading room numbers/); assert.doesNotMatch(p.says(), /Room a ·/)
  assert.match(p.says(), /Room number unavailable \(ID: a\)/)
  p.props.roomsRead = 'failed'; assert.match(p.says(), /Room numbers could not be refreshed/)
  p.props.roomsRead = 'done'; assert.match(p.says(), /No rooms configured/)
  p.props.rooms = rooms; p.props.roomsRead = 'failed'; assert.match(p.says(), /Room numbers could not be refreshed/)
  p.props.roomsRead = 'done'; assert.doesNotMatch(p.says(), /No rooms configured/)
  assert.match(p.says(), /Scheduled outages \(2\)/)
  const listed = p.view().filter(n => n.type === 'li').map(words)
  assert.match(listed[0], /^Room 101A · .*Repair 0/); assert.match(listed[1], /^Room 101 · .*Repair 1/)
  const labels = () => p.view().filter(n => n.type === 'Button' && words(n) === 'Return capacity').map(n => n.props['aria-label'])
  assert.deepEqual(labels(), ['Return capacity: Room 101A, Jan 1–3, 2027', 'Return capacity: Room 101, Jan 1–3, 2027'])
  const select = () => p.part('NativeSelect')
  select().onChange({ target: { value: 'a' } }); p.props.rooms = rooms.slice().reverse()
  assert.equal(p.view().filter(n => n.type === 'option').length, 3)
  assert.equal(select().value, 'a'); assert.match(labels()[0], /101A,/)
  p.props.rooms = rooms.slice(0, 1)
  const missing = p.view().find(n => n.type === 'option' && n.props.value === 'a')
  assert.equal(missing?.props.disabled, true); assert.match(words(missing), /unavailable \(ID: a\)/)
  select().onChange({ target: { value: 'b' } }); assert.equal(select().value, 'b')
  assert.equal(p.view().some(n => n.type === 'option' && n.props.value === 'a'), false)
})

test('room read status comes from housekeeping, not from the independent outage list', async () => {
  const p = workspace(true); const panel = () => p.part('RoomOutageControls')
  assert.equal(panel().roomsRead, 'loading'); await p.reply(0, new Error(''))
  assert.equal(panel().roomsRead, 'failed'); assert.ok(p.part('WorkspaceError').message)
  void p.part('WorkspaceError').onRetry(); assert.equal(panel().roomsRead, 'loading')
  await p.reply(1, { rooms }); assert.equal(panel().roomsRead, 'done'); assert.deepEqual(panel().rooms.map((r: any) => r.id), ['b', 'a'])
})

test('maintenance handoff identifies its room before and after filtering', () => {
  const p = mount('housekeeping/components/HousekeepingDashboard.tsx', 'HousekeepingDashboard', {
    rooms, tasks: [], staff: [], metrics: { totalRooms: 2, cleanRooms: 1 }, onReportIssue: () => assert.fail('No reporting'),
  })
  const labels = () => p.view().filter(n => n.type === 'DropdownMenuItem' && words(n).includes('Report maintenance issue')).map(n => n.props['aria-label'])
  assert.deepEqual(labels(), ['Report maintenance issue for room 101', 'Report maintenance issue for room 101A'])
  p.props.selectedFloor = '2'; assert.deepEqual(labels(), ['Report maintenance issue for room 101A'])
})
