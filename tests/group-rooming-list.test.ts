import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Group Blocks: each group keeps its own rooming list; a saved list is cleared and a refused one kept; messages name the group; a failed
// read is not "none" or "turned off"; a late answer does not bring back another page; and the last file chosen wins.
// The real page and rooming-list panel. Hooks (with effects), the UI kit and the server actions are in memory; nothing is booked.
// Run: node --import tsx --test tests/group-rooming-list.test.ts
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const offline = () => Promise.reject(new Error('offline'))
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

/** Mounts the page; the panel is a component of its own, with state that goes when it is closed. */
async function open(actions: Record<string, (...args: any[]) => any>) {
  let slots: any[] = [], index = 0, changed = false, effects: Array<() => unknown> = [], used = new Set<string>()
  const panels = new Map<string, any[]>()
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  React.default = React; React.__esModule = true
  const kit = (id: string) => new Proxy({}, { get: (_, name) => name === '__esModule' ? true : name === 'default' ? id : String(name) })
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), { confirm: () => true })
    return exports
  }
  const keys: string[] = []
  const ports: Record<string, any> = {
    react: React, '../actions': actions, '@/features/platform/lib/format': new Proxy({}, { get: () => (...values: unknown[]) => values.join(' ') }), '@/features/platform/lib/status': { statusMeta: (_kind: string, label: string) => ({ label }) },
    '@/lib/operationAttempt': { operationAttempt: async (_scope: string, intent: string) => ({ key: intent, complete: () => keys.push(intent) }) },
  }
  ports['@/features/platform/lib/actionOutcome'] = load('lib/actionOutcome.ts'); ports['../lib/roomingCsv'] = load('groups/lib/roomingCsv.ts')
  const { RoomingListImport } = ports['../components/RoomingListImport'] = load('groups/components/RoomingListImport.tsx')
  const Page = load('groups/screens/GroupsPage.tsx').default
  const all = (node: any): any[] => {
    if (Array.isArray(node)) return node.flatMap(all)
    if (node?.type === RoomingListImport) {
      const outer = [slots, index] as const, id = node.props.groupId
      used.add(id); if (!panels.has(id)) panels.set(id, [])
      slots = panels.get(id)!; index = 0
      const tree = RoomingListImport(node.props);
      [slots, index] = outer
      return [node, ...all(tree)]
    }
    return node?.props ? [node, ...all(node.props.children)] : []
  }
  const pageSlots = slots
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      slots = pageSlots; index = 0; changed = false; effects = []; used = new Set()
      const nodes = all(Page())
      for (const id of panels.keys()) if (!used.has(id)) panels.delete(id)
      effects.forEach(run => run())
      if (!changed) return nodes
    }
    throw new Error('Render did not settle')
  }
  view(); await settle()
  const find = (type: string) => view().find(node => node.type === type)?.props
  const card = (name: string) => { const node = view().find(item => item.type === 'Panel' && words(item).includes(name)); assert.ok(node, `${name} is not shown`); return all(node) }
  const button = (name: string, label: RegExp) => card(name).find(node => node.type === 'Button' && label.test(words(node)))?.props
  return {
    find, keys, names: () => view().filter(node => node.type === 'h2').map(words), stats: () => find('StatStrip').items.map((item: any) => item.value), message: () => find('ActionMessage').feedback?.text, titles: () => view().map(node => node.props.title).filter(Boolean),
    button, list: () => find('FieldTextarea')?.value, type: (value: string) => find('FieldTextarea').onChange({ target: { value } }), choose: (id: string) => find('NativeSelect') && view().find(node => node.props.id?.startsWith('rooming-allocation'))!.props.onChange({ target: { value: id } }),
    chosen: () => view().find(node => node.props.id?.startsWith('rooming-allocation'))!.props.value, file: (text: () => Promise<string>) => view().find(node => node.props.type === 'file')!.props.onChange({ target: { files: [{ text }] } }),
    async press(name: string, label: RegExp) { const props = button(name, label); assert.ok(props && !props.disabled, `${label} cannot be pressed`); props.onClick(); await this.settle() },
    async page(label: string) { const props = view().find(node => node.type === 'Button' && words(node) === label)!.props; assert.ok(!props.disabled); props.onClick(); await this.settle() },
    settle: async () => { view(); await settle(); view(); await settle() },
  }
}

const group = (id: string, name: string, over = {}) => ({ id, name, blockCode: id, status: 'definite', arrivalDate: '2036-01-10', departureDate: '2036-01-12', billingType: 'guest_pays', bookings: [], allocations: [{ id: `king-${id}`, roomsHeld: 5, roomsPickedUp: 0, rateMinor: 1, roomType: { name: 'King' } }, { id: `twin-${id}`, roomsHeld: 5, roomsPickedUp: 0, rateMinor: 1, roomType: { name: 'Twin' } }], ...over })
const gives = (groups: any[], over = {}) => async () => ({ groupsEnabled: true, roomTypes: [], groups, ...over })
const both = gives([group('s', 'Smith'), group('a', 'Acme')])
const csv = (...ids: string[]) => `rowId,guestName,guestEmail,numberOfGuests\n${ids.map(id => `${id},Guest ${id},${id}@guest.com,1`).join('\n')}`
const OPEN = /Import rooming list/, CREATE = /^Create .*from held rooms$/, saved = async () => ({ ok: true, data: {} })

test('two groups: each keeps its own list and room type while the other is open', async () => {
  const page = await open({ getGroupWorkspace: both })
  await page.press('Smith', OPEN); page.type(csv('s1')); page.choose('twin-s')
  await page.press('Acme', OPEN); assert.deepEqual([page.list(), page.chosen()], ['', 'king-a'])
  page.type(csv('a1', 'a2')); await page.press('Smith', OPEN)
  assert.deepEqual([page.list(), page.chosen()], [csv('s1'), 'twin-s'])
  await page.press('Smith', /Hide rooming list/); assert.equal(page.list(), undefined)
  await page.press('Acme', OPEN); assert.equal(page.list(), csv('a1', 'a2'))
})

test('an answer for one group names it, clears only its list, and does not send the other', async () => {
  const wait = later<any>(), sent: any[] = []
  const page = await open({ getGroupWorkspace: both, createGroupRoomingList: (...args: any[]) => { sent.push(args.slice(0, 2)); return wait.promise } })
  await page.press('Smith', OPEN); page.type(csv('s1')); await page.press('Smith', CREATE)
  await page.press('Acme', OPEN); page.type(csv('a1')); assert.equal(page.button('Acme', CREATE).disabled, true)
  wait.resolve({ ok: true, data: {} }); await page.settle()
  assert.deepEqual([page.message(), page.list(), page.button('Acme', CREATE).disabled], ['Smith rooming list: saved.', csv('a1'), false])
  await page.press('Smith', OPEN)
  assert.deepEqual([page.list(), page.button('Smith', CREATE).disabled, sent], ['', true, [['s', 'king-s']]])
})

test('text entered while a list is being saved is a new list and stays', async () => {
  const wait = later<any>(), page = await open({ getGroupWorkspace: both, createGroupRoomingList: () => wait.promise })
  await page.press('Smith', OPEN); page.type(csv('s1')); await page.press('Smith', CREATE); page.type(csv('s2'))
  wait.resolve({ ok: true, data: {} }); await page.settle()
  assert.equal(page.list(), csv('s2'))
})

test('a refused or unanswered list is kept, and the group is read again', async () => {
  for (const [answer, message, completed] of [[async () => ({ ok: false, message: 'Exceeds the allotment.' }), 'Smith rooming list: Exceeds the allotment.', 0], [offline, 'Smith rooming list: no answer came back, so it may have been saved. Check it before trying again.', 0]] as const) {
    const reads = [both, gives([group('s', 'Smith Wedding'), group('a', 'Acme')])]
    const page = await open({ getGroupWorkspace: () => reads.shift()!(), createGroupRoomingList: answer })
    await page.press('Smith', OPEN); page.type(csv('s1')); await page.press('Smith', CREATE)
    assert.deepEqual([page.message(), page.list(), page.names()[0], page.keys.length], [message, csv('s1'), 'Smith Wedding', completed])
  }
})

test('a first read that fails is not "none" or "turned off", and can be tried again; the real ones still show', async () => {
  const reads = [offline, both], page = await open({ getGroupWorkspace: () => reads.shift()!() })
  assert.deepEqual([page.find('WorkspaceError').title, page.stats(), page.find('WorkspaceEmpty'), page.find('WorkspaceLoading'), page.find('StatStrip').loading], ['Group blocks could not be loaded', ['—', '—', '—', '—'], undefined, undefined, false])
  assert.ok(!page.titles().includes('Group operations are turned off'))
  page.find('WorkspaceError').onRetry(); await page.settle()
  assert.deepEqual([page.names(), page.find('WorkspaceError'), page.stats()[0]], [['Smith', 'Acme'], undefined, 2])
  const none = await open({ getGroupWorkspace: gives([], { groupsEnabled: false }) })
  assert.equal(none.find('WorkspaceEmpty').title, 'No group blocks'); assert.ok(none.titles().includes('Group operations are turned off'))
})

test('saved, but the read after it fails: the groups stay and are marked, and the save is not called a failure', async () => {
  const reads = [both, offline, both], page = await open({ getGroupWorkspace: () => reads.shift()!(), createGroupRoomingList: saved })
  await page.press('Smith', OPEN); page.type(csv('s1')); await page.press('Smith', CREATE)
  assert.deepEqual([page.message(), page.names(), page.find('WorkspaceError').title, page.stats()[0]], ['Smith rooming list: saved.', ['Smith', 'Acme'], 'These group blocks may be out of date', 2])
  page.find('WorkspaceError').onRetry(); await page.settle(); assert.equal(page.find('WorkspaceError'), undefined)
})

test('pages: a late answer does not bring back the page that was left; a page that fails shows nothing in its place', async () => {
  const first = gives([group('s', 'Smith')], { hasMore: true, nextCursor: 's' }), older = gives([group('o', 'Older')]), wait = later<any>(), asked: any[] = []
  const reads: Array<() => Promise<any>> = [first, () => wait.promise, older]
  const page = await open({ getGroupWorkspace: (after: any) => { asked.push(after); return reads.shift()!() }, updateGroupStatus: saved })
  await page.press('Smith', /Release unused/); await page.page('Older groups'); assert.deepEqual(page.names(), ['Older'])
  wait.resolve(await first()); await page.settle(); assert.deepEqual([page.names(), asked], [['Older'], [undefined, undefined, 's']])
  const status = later<any>(), again: any[] = [], more = [first, older, older]
  const acting = await open({ getGroupWorkspace: (after: any) => { again.push(after); return more.shift()!() }, updateGroupStatus: () => status.promise })
  await acting.press('Smith', /Release unused/); await acting.page('Older groups'); status.resolve({ ok: true, data: {} }); await acting.settle()
  assert.deepEqual([again, acting.names(), acting.message()], [[undefined, 's', 's'], ['Older'], 'Smith: saved.'])
  const failing = [first, offline, older], broken = await open({ getGroupWorkspace: () => failing.shift()!() })
  await broken.page('Older groups'); assert.deepEqual([broken.names(), broken.find('WorkspaceError').title, broken.stats()[0]], [[], 'Group blocks could not be loaded', '—'])
  broken.find('WorkspaceError').onRetry(); await broken.settle(); assert.deepEqual(broken.names(), ['Older'])
})

test('a group that stops taking pickups closes its list', async () => {
  const reads = [both, gives([group('s', 'Smith', { status: 'released' }), group('a', 'Acme')])], page = await open({ getGroupWorkspace: () => reads.shift()!(), updateGroupStatus: saved })
  await page.press('Smith', OPEN); page.type(csv('s1')); await page.press('Smith', /Release unused/)
  assert.deepEqual([page.list(), page.button('Smith', CREATE)], [undefined, undefined])
})

test('files: nothing is sent while one is read; the last chosen or typed wins; an unreadable one says so and changes nothing', async () => {
  const slow = later<string>(), page = await open({ getGroupWorkspace: both }), create = () => page.button('Smith', CREATE).disabled
  await page.press('Smith', OPEN); page.type(csv('old')); assert.equal(create(), false)
  page.file(() => slow.promise); assert.equal(create(), true)
  page.file(async () => csv('second')); await page.settle(); assert.deepEqual([page.list(), create()], [csv('second'), false])
  slow.resolve(csv('first')); await page.settle(); assert.equal(page.list(), csv('second'))
  const stuck = later<string>(); page.file(() => stuck.promise); page.type(csv('typed')); assert.equal(create(), false)
  stuck.reject(new Error('x')); await page.settle(); assert.ok(!page.titles().includes('The file could not be read'))
  page.file(offline as any); await page.settle()
  assert.deepEqual([page.list(), create(), page.titles().includes('The file could not be read')], [csv('typed'), false, true])
  page.type(csv('next')); assert.ok(!page.titles().includes('The file could not be read'))
})
