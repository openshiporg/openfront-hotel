import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Maintenance: a failed read is never shown as another view's requests or as zero; each request stays locked until its own answer;
// messages name the issue and room; a saved status stays when the refresh fails; the view survives a visit to a request record;
// and a work order can be read again without losing what was typed.
// The real page, list hook and work-order panel. Hooks (with effects), the UI kit and the server actions are in memory.
// Run: node --import tsx --test tests/maintenance-queue.test.ts
const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const P = 'features/platform/'
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const offline = () => Promise.reject(new Error('offline'))

function mount(file: string, name: string, props: object, actions: object, address = '') {
  const slots: any[] = [], toasts: string[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  React.default = React; React.__esModule = true
  const location = { pathname: '/m', search: address }
  const window = { location, setTimeout: (run: () => void) => setTimeout(run, 0), clearTimeout, history: { replaceState: (_state: unknown, _title: string, url: string) => { location.search = url.slice('/m'.length) } } }
  const toast = (title: string, more: { description: string }) => { toasts.push(`${title} | ${more.description}`) }
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const ports: Record<string, any> = { react: React, '../actions': actions, './commercialActions': actions, sonner: { toast: { success: toast, error: toast } }, '@/lib/utils': { cn: () => '' }, 'next/navigation': { useSearchParams: () => new URLSearchParams(address) } }
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(root, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), window)
    return exports
  }
  for (const [id, source] of [['pagedList', 'ts'], ['actionOutcome', 'ts']]) ports[`@/features/platform/lib/${id}`] = load(`${P}lib/${id}.${source}`)
  ports['@/features/platform/lib/format'] = new Proxy({}, { get: () => String })
  ports['@/features/platform/lib/status'] = { statusMeta: (_kind: string, value: string) => ({ label: value }), TONE_EDGE: {} }
  ports['@/features/platform/lib/workspace'] = { workspaceResultLabel: (shown: number, total: number) => `${shown} of ${total}` }
  const module = load(file)
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module[name](props)
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  view()
  const parts = (type: string) => all(view()).filter(node => node.type === type)
  return { toasts, location, view, parts, part: (type: string) => parts(type)[0]?.props, settle: async () => { view(); await settle(); view(); await settle() } }
}

const issue = (id: string, title: string, roomNumber: string, status = 'reported') => ({ id, title, status, category: 'plumbing', priority: 'high', room: { id: `r${roomNumber}`, roomNumber, status: 'maintenance' } })
const tap = issue('m1', 'Leaking tap', '101'), lock = issue('m2', 'Broken lock', '102'), heat = issue('m3', 'No heat', '103', 'completed')
const page = (...rows: any[]) => async () => ({ requests: rows.map(row => ({ ...row })), total: rows.length, statusCounts: { reported: rows.filter(row => row.status === 'reported').length, completed: rows.filter(row => row.status === 'completed').length } })

async function queue(reads: Array<() => Promise<any>>, update: (id: string, status: string) => Promise<any> = async () => { throw new Error('unexpected update') }, address = '') {
  const asked: any[] = [], sent: string[] = []
  const desk = mount(`${P}maintenance/screens/MaintenancePage.tsx`, 'MaintenancePage', {}, {
    getMaintenanceWorkspace: (view: any) => { asked.push(view); const read = reads.shift(); assert.ok(read, 'unexpected read'); return read() },
    updateMaintenanceStatusAction: (id: string, status: string) => { sent.push(`${id} ${status}`); return update(id, status) },
  }, address)
  await desk.settle()
  const row = (title: string) => desk.parts('li').find(node => words(node).includes(title))
  const button = (title: string, label: string) => all(row(title)).find(node => ['Button', 'DropdownMenuItem'].includes(node.type) && words(node) === label)?.props
  return {
    ...desk, asked, sent, button, titles: () => desk.parts('li').map(node => words(node).match(/Leaking tap|Broken lock|No heat/)![0]),
    state: () => ({ error: desk.part('WorkspaceError')?.title, empty: Boolean(desk.part('WorkspaceEmpty')), open: desk.part('StatStrip').items[0].value }),
    async filter(value: string) { desk.part('FilterTabs').onChange(value); await desk.settle() }, async search(value: string) { desk.part('WorkspaceControls').onSearchChange(value); await desk.settle(); await desk.settle() },
    async retry() { desk.part('WorkspaceError').onRetry(); await desk.settle() }, async refresh() { desk.part('FilterTabs'); desk.view().props.actions.props.children[0].props.onClick(); await desk.settle() },
    press(title: string, label: string) { const { disabled, onClick, onSelect } = button(title, label); assert.ok(!disabled, `${label} is disabled`); (onClick ?? onSelect)() },
  }
}

test('a failed read of a new filter or search shows neither the previous requests nor zero, and can be tried again', async () => {
  const desk = await queue([page(tap, lock, heat), offline, page(heat), offline, page(lock)])
  await desk.filter('completed')
  assert.deepEqual([desk.titles(), desk.state()], [[], { error: 'Maintenance requests could not be loaded', empty: false, open: '—' }])
  assert.deepEqual(desk.part('FilterTabs').tabs.map((tab: any) => tab.count), Array(7).fill(undefined))
  await desk.retry()
  assert.deepEqual([desk.titles(), desk.state()], [['No heat'], { error: undefined, empty: false, open: 0 }])
  await desk.search('102')
  assert.deepEqual([desk.titles(), desk.part('WorkspaceControls').resultLabel], [[], undefined])
  await desk.retry()
  assert.deepEqual([desk.titles(), desk.asked.at(-1).search, desk.asked.at(-1).status], [['Broken lock'], '102', 'completed'])
})

test('a failed refresh of the same view keeps its requests; an empty queue and a failed first read are told apart', async () => {
  const kept = await queue([page(tap, lock), offline])
  await kept.refresh()
  assert.deepEqual([kept.titles(), kept.state()], [['Leaking tap', 'Broken lock'], { error: 'Maintenance could not be refreshed', empty: false, open: 2 }])
  const none = await queue([page(), offline])
  assert.deepEqual(none.state(), { error: undefined, empty: true, open: 0 })
  await none.refresh()
  assert.deepEqual(none.state(), { error: 'Maintenance requests could not be loaded', empty: false, open: 0 })
  const first = await queue([offline, page(tap)])
  assert.deepEqual(first.state(), { error: 'Maintenance workspace unavailable', empty: false, open: '—' })
  await first.retry()
  assert.deepEqual(first.titles(), ['Leaking tap'])
})

test('the search box stays while a search with no match is loading again', async () => {
  const wait = later<any>(), desk = await queue([page(tap), page(), () => wait.promise])
  await desk.search('zzz')
  assert.equal(desk.state().empty, true)
  await desk.search('zz')
  assert.deepEqual([Boolean(desk.part('WorkspaceControls')), desk.state().empty, Boolean(desk.part('WorkspaceLoading'))], [true, false, true])
})

test('two rooms: every action for a request stays locked until its own answer, and messages name the issue and room', async () => {
  const waits: Record<string, ReturnType<typeof later<any>>> = { m1: later(), m2: later() }
  const desk = await queue([page(tap, lock), page(tap, lock), page(tap, lock)], id => waits[id].promise)
  desk.press('Leaking tap', 'Accept'); desk.press('Broken lock', 'Accept')
  const locked = () => ['Leaking tap', 'Broken lock'].map(title => ['Accept', 'Start work now', 'Cancel request'].map(label => desk.button(title, label).disabled))
  assert.deepEqual(locked(), [[true, true, true], [true, true, true]])
  waits.m1.resolve({ ok: false, message: 'Already assigned.' }); await desk.settle()
  assert.deepEqual(locked(), [[false, false, false], [true, true, true]])
  waits.m2.resolve({ ok: true, data: { id: 'm2', status: 'assigned' } }); await desk.settle()
  assert.deepEqual(desk.sent, ['m1 assigned', 'm2 assigned'])
  assert.deepEqual(desk.toasts, ['Unable to update request | Leaking tap · Room 101: Already assigned.', 'Maintenance updated | Broken lock · Room 102: marked assigned.'])
})

test('a saved status is shown for that request only when the refresh fails; the next read replaces it', async () => {
  const desk = await queue([page(tap, lock), offline, page({ ...tap, status: 'in_progress' }, lock)], async id => ({ ok: true, data: { id, status: 'assigned' } }))
  desk.press('Leaking tap', 'Accept'); await desk.settle()
  assert.ok(desk.button('Leaking tap', 'Start work')); assert.ok(desk.button('Broken lock', 'Accept'))
  await desk.retry()
  assert.ok(desk.button('Leaking tap', 'Complete'))
})

test('no answer: the queue is read again and the change is not called a failure', async () => {
  const desk = await queue([page(tap), page({ ...tap, status: 'assigned' })], offline), error = console.error
  console.error = () => {}
  try { desk.press('Leaking tap', 'Accept'); await desk.settle() } finally { console.error = error }
  assert.ok(desk.button('Leaking tap', 'Start work'))
  assert.deepEqual(desk.toasts, ['No answer about this request | Leaking tap · Room 101: the change may have been saved. Check its status before trying again.'])
})

test('the view is kept in the address and opened from it; unknown values are ignored', async () => {
  const desk = await queue([page(tap), page(heat), page(heat)])
  assert.equal(desk.location.search, '')
  await desk.filter('completed'); desk.parts('WorkspaceSelect')[1].props.onChange('recent'); await desk.settle()
  assert.equal(desk.location.search, '?status=completed&sort=recent')
  const back = await queue([page(heat)], undefined, '?search=heat&status=completed&priority=high&sort=recent')
  assert.deepEqual(back.asked, [{ search: 'heat', status: 'completed', priority: 'high', sort: 'recent', skip: 0 }])
  assert.equal(back.part('WorkspaceControls').search, 'heat')
  assert.deepEqual((await queue([page()], undefined, '?status=gone&priority=x&sort=y')).asked, [{ search: '', status: 'all', priority: 'all', sort: 'priority', skip: 0 }])
})

test('work order: a failed read can be tried again, and after a refusal it can be reloaded without losing what was typed', async () => {
  const order = (revision: number) => ({ commercial: { revision, parts: [] }, history: [], actualCostMinor: 0 })
  const reads = [offline, async () => order(0), async () => order(1)], sent: any[] = []
  const panel = mount(`${P}maintenance/MaintenanceCommercialPanel.tsx`, 'default', { requestId: 'm1' }, {
    loadMaintenanceCommercial: () => reads.shift()!(),
    saveMaintenanceCommercial: async (_id: string, _command: string, payload: any) => { sent.push(payload); return payload.expectedRevision === 1 ? { ok: true, data: order(2) } : { ok: false, message: 'Changed. Refresh before retrying.' } },
  })
  const reload = () => panel.parts('Button').find(node => words(node) === 'Reload work order')?.props
  panel.part('Disclosure').onOpen(); await panel.settle()
  assert.deepEqual([panel.part('WorkspaceError').title, panel.part('WorkspaceError').message], ['Work order could not be loaded', 'offline'])
  panel.part('WorkspaceError').onRetry(); await panel.settle()
  assert.equal(reload(), undefined)
  const vendor = () => panel.parts('FieldInput').find(node => node.props.id === 'm1-vendorName')!.props
  const submit = async () => { panel.part('form').onSubmit({ preventDefault() {} }); await panel.settle() }
  vendor().onChange({ target: { value: 'Ace' } }); await submit()
  assert.equal(panel.part('ActionMessage').feedback.text, 'Changed. Refresh before retrying.')
  reload().onClick(); await panel.settle()
  assert.deepEqual([vendor().value, sent.length, reload(), panel.part('ActionMessage').feedback.tone], ['Ace', 1, undefined, 'info'])
  await submit()
  assert.deepEqual([sent.map(payload => payload.expectedRevision), panel.part('ActionMessage').feedback.tone], [[0, 1], 'success'])
})

const planPanel = (props: object, read: (id: string) => Promise<unknown>) =>
  mount(`${P}maintenance/MaintenanceCommercialPanel.tsx`, 'default', props, { loadMaintenanceCommercial: read })
const planRecord = (id: string, vendorName = '') => ({ request: { id }, commercial: { revision: vendorName ? 1 : 0, vendorName, parts: [] }, history: [] })

test('vendor plan: matching issues and similar room numbers retain their own request identity', async () => {
  const issues = [tap, issue('m2', tap.title, '101A'), issue('m3', tap.title, '101')]
  const desk = mount(`${P}maintenance/screens/MaintenancePage.tsx`, 'MaintenancePage', {}, { getMaintenanceWorkspace: page(...issues) })
  await desk.settle()
  const panels = desk.parts('../MaintenanceCommercialPanel')
  assert.equal(panels.length, 3)
  for (const [i, row] of issues.entries()) {
    const calls: string[] = [], result = later<any>()
    const panel = planPanel(panels[i].props, async id => { calls.push(id); return result.promise })
    const context = `Leaking tap · Room ${row.room.roomNumber} · Request ${row.id}`
    const summary = panel.part('Disclosure')
    assert.equal(summary.title, 'Work order · ' + context)
    summary.onOpen(); assert.deepEqual(calls, [row.id])
    assert.equal(panel.part('div')['aria-label'], 'Loading work order · ' + context)
    assert.equal(panel.part('DetailList'), undefined)
    result.resolve(planRecord(row.id)); await panel.settle()
    assert.equal(panel.part('form')['aria-label'], summary.title)
    assert.equal(panel.part('DetailList').items[0].value, 'Not assigned')
    assert.ok(panel.parts('FieldInput').some(n => n.props.id === row.id + '-vendorName'))
  }
})

test('vendor plan: two retry clicks share one read; another failure still permits a fresh retry', async () => {
  const pending = later<any>(), calls: string[] = []
  const panel = planPanel({ requestId: 'm1', issue: 'Tap' }, async id => {
    calls.push(id)
    if (calls.length < 3) return offline()
    return pending.promise
  })
  panel.part('Disclosure').onOpen(); await panel.settle()
  for (const count of [2, 3]) {
    assert.equal(panel.part('WorkspaceError')?.message, 'offline')
    assert.equal(panel.part('DetailList'), undefined)
    const retry = panel.part('WorkspaceError').onRetry
    retry(); retry()
    assert.deepEqual(calls, Array(count).fill('m1'))
    assert.equal(panel.part('WorkspaceError'), undefined)
    assert.equal(panel.part('DetailList'), undefined)
    await panel.settle()
  }
  assert.equal(panel.part('div').role, 'status')
  pending.resolve(planRecord('m1', 'North')); await panel.settle()
  panel.part('Disclosure').onOpen(); await panel.settle()
  assert.equal(calls.length, 3); assert.equal(panel.part('DetailList').items[0].value, 'North')
})

test('vendor plan: independent reads and drafts stay on their own panels when reopened', async () => {
  const reads = [later<any>(), later<any>()]
  const panels = reads.map((read, i) => planPanel({ requestId: String(i), issue: 'Tap' }, async () => read.promise))
  const field = (i: number) => panels[i].parts('FieldInput').find(n => n.props.id === i + '-vendorName')!.props
  for (const panel of panels) panel.part('Disclosure').onOpen()
  for (const i of [1, 0]) {
    reads[i].resolve(planRecord(String(i))); await panels[i].settle()
    field(i).onChange({ target: { value: 'Draft ' + i } })
  }
  for (const panel of panels) panel.part('Disclosure').onOpen()
  assert.deepEqual([field(0).value, field(1).value], ['Draft 0', 'Draft 1'])
})
