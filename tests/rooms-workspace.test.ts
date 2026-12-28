import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Inert UI harness adapted from guest-list-and-profile.test.ts; no room action runs.
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.actions), ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

function mount(file: string, name: string, props: any, actions: object = {}, address = '') {
  const slots: any[] = [], toasts: string[] = [], timers: Array<() => void> = []
  const router = { query: address, asked: address, refreshed: 0, reloaded: 0 }
  let index = 0, changed = false, loading = false, gone = false, effects: Array<() => void> = []
  const differ = (slot: any, deps?: unknown[]) => !slot || !deps || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { if (gone) return; const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => any, deps?: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { const end = slots[i]?.end; const slot: any = slots[i] = { deps }; effects.push(() => { end?.(); slot.end = run() }) } },
    useMemo: (fn: any) => fn(),
    useTransition: () => [loading, (run: () => void) => { loading = true; run() }],
  }
  React.useLayoutEffect = React.useEffect
  React.default = React; React.__esModule = true
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const toast = (kind: string) => (title: string, more?: { description?: string }) => { toasts.push(`${kind}: ${title} | ${more?.description}`) }
  const window = { location: { reload: () => { router.reloaded++ } }, setTimeout: (run: () => void) => timers.push(run), clearTimeout: (id: number) => { timers[id - 1] = () => {} } }
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), window)
    return exports
  }
  const navigation = { replace: (url: string) => { router.asked = url.split('?')[1] || '' }, refresh: () => { router.refreshed++ }, push() {} }
  const ports: Record<string, any> = {
    '@/lib/utils': { cn: () => '' }, react: React, '../actions': actions, sonner: { toast: { success: toast('success'), error: toast('error') } }, '@/features/platform/lib/format': new Proxy({}, { get: () => String }),
    '@/features/platform/lib/status': { statusMeta: (_kind: string, status: string) => ({ label: status, tone: 'info' }), TONE_DOT: {}, TONE_SURFACE: {} },
    'next/navigation': { useRouter: () => navigation, usePathname: () => '/rooms', useSearchParams: () => new URLSearchParams(router.query), useParams: () => ({ id: 'a' }) },
  }
  ports['@/features/platform/lib/actionOutcome'] = load('lib/actionOutcome.ts'); ports['@/features/platform/lib/listUrlState'] = load('lib/listUrlState.ts')
  const module = load(file)
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module[name](props)
      effects.forEach(run => run())
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view()
  const find = (match: (node: any) => boolean) => view().find(match)?.props
  return {
    props, router, toasts, view, find, part: (type: string) => find(node => node.type === type), says: () => words(view()[0]),
    button: (label: string) => find(node => node.type === 'Button' && words(node) === label), settle: async () => { view(); await settle(); view(); await settle() },
    /** The user stops typing. */
    pause() { view(); timers.splice(0).forEach(run => run()); view() },
    /** The page for the last address asked for has been read. */
    arrive(data?: object) { router.query = router.asked; loading = false; Object.assign(props, data); view(); view() },
    leave() { view(); gone = true; slots.forEach(slot => slot?.end?.()) },
  }
}


const room = (id: string) => ({ id: 'r' + id, roomNumber: id, status: 'vacant', floor: 1 })
const pageData = (ids: string[], total = ids.length) => ({ rooms: ids.map(room), pageSize: 2, total,
  statusCounts: { all: total, vacant: total, occupied: 0, cleaning: 0, maintenance: 0, out_of_order: 0 } })
function board(query = '', data: any = pageData(['101','102']), error: string | null = null) {
  const calls: string[][] = [], jobs: ReturnType<typeof later<any>>[] = []
  const page = mount('rooms/screens/RoomsPageClient.tsx', 'RoomsPageClient', { data, error }, {
    updateRoomStatusAction(...args: string[]) { calls.push(args); const job = later<any>(); jobs.push(job); return job.promise },
  }, query)
  const menus = () => page.view().flatMap(n => n.type?.name === 'RoomFloorBoard' ? all(n.type(n.props)) : [n]).filter(n => n.type?.name === 'RoomActions')
  const menu = (id: string) => menus().find(n => n.props.room.id === 'r'+id).props
  const mark = (id: string) => {
    const el = menus().find(n => n.props.room.id === 'r'+id)
    const parts = all(el.type(el.props))
    const b = parts.find(n => n.type === 'Button')
    assert.equal(b.props['aria-label'], 'Actions for room '+id)
    assert.equal(Boolean(b.props.disabled), false)
    const send = parts.find(n => n.type === 'DropdownMenuItem' && words(n) === 'Send to cleaning')
    assert.equal(send.props.disabled, false); return send.props.onSelect
  }
  return { ...page, menu, menus, mark, calls, jobs,
    search(q: string) { page.part('WorkspaceControls').onSearchChange(q); page.pause() },
    filter(s: string) { page.part('FilterTabs').onChange(s) },
    asked: () => Object.fromEntries(new URLSearchParams(page.router.asked)),
  }
}

test('search and status compose before the URL settles; unrelated params survive, page resets', () => {
  for (const first of [true,false]) {
    const p = board('page=3&pageSize=2')
    if (first) { p.search('101'); p.filter('vacant') } else { p.filter('vacant'); p.search('101') }
    assert.deepEqual(p.asked(), { search:'101', status:'vacant', pageSize:'2' })
    p.arrive(); p.router.asked = 'page=2'; p.arrive(); p.filter('cleaning')
    assert.deepEqual(p.asked(), {status:'cleaning'})
  }
})

test('switching view alone keeps page; search, sort and stats cannot restore a stale page', () => {
  const p = board('page=3&pageSize=2')
  p.part('Segmented').onChange('list'); assert.equal(p.asked().page,'3'); p.arrive()
  p.search('east'); p.part('WorkspaceSelect').onChange('floor'); p.part('StatStrip').items[2].onSelect()
  assert.deepEqual(p.asked(), {pageSize:'2', search:'east', status:'cleaning', sort:'floor', view:'list'})
  const b = board('page=4'); b.filter('occupied'); b.part('Segmented').onChange('list')
  assert.deepEqual(b.asked(), {status:'occupied',view:'list'})
  const c = board('page=2'); c.part('StatStrip').items[0].onSelect(); c.part('StatStrip').items[0].onSelect()
  assert.deepEqual(c.asked(),{})
})

test('empty board points room managers to existing records without requiring onboarding', () => {
  const empty = board('', pageData([]))
  const state = empty.part('WorkspaceEmpty')
  assert.doesNotMatch(state.description, /onboarding/i)
  assert.match(state.description, /room type/i)
  assert.match(state.description, /Room records/)
  assert.equal(words(state.action), 'Room types')
  assert.equal(state.action.props.children.props.href, '/dashboard/room-types')
  assert.ok(empty.view().some(n => n.props.href === '/dashboard/rooms' && words(n) === 'Room records'))
})

test('room type setup is not offered as a remedy for search, paging or read failures', () => {
  for (const p of [board('search=none', pageData([])), board('status=occupied', pageData([])),
    board('page=3', pageData([], 2)), board('', null, 'offline'), board()]) {
    assert.doesNotMatch(words(p.part('WorkspaceEmpty')?.action), /Room types/)
    assert.ok(!p.view().some(n => n.props.href === '/dashboard/room-types'))
  }
})

test('filtered zero is not missing setup, clear restores the full board', () => {
  for(const query of ['search=missing','status=occupied','search=none&status=vacant']) {
    const p = board(query,pageData([])); const empty=p.part('WorkspaceEmpty')
    assert.equal(empty.title,'No rooms match this view'); empty.onClear(); assert.deepEqual(p.asked(),{})
    p.arrive({data:pageData(['101'])}); assert.equal(p.part('WorkspaceControls').search,''); assert.equal(p.menus().length,1)
  }
  const pending = board('status=occupied',pageData([]))
  pending.part('WorkspaceControls').onSearchChange('late'); pending.view()
  pending.part('WorkspaceEmpty').onClear(); pending.pause(); assert.deepEqual(pending.asked(),{})
  assert.equal(pending.part('WorkspaceControls').search,'')
  const empty = board('',pageData([])).part('WorkspaceEmpty')
  assert.equal(empty.title,'No rooms configured'); assert.equal(empty.onClear,undefined)
})

test('past-end page offers first page without clearing search, status, view or size', () => {
  const p = board('page=4&search=east&status=vacant&view=list&pageSize=2',pageData([],3))
  const empty = p.part('WorkspaceEmpty'); assert.equal(empty.title,'No rooms on this page');assert.equal(p.part('Pagination'),undefined)
  empty.action.props.onClick();assert.deepEqual(p.asked(),{search:'east',status:'vacant',view:'list',pageSize:'2'})
  p.arrive({data:pageData(['101','102'],3)});assert.equal(p.part('Pagination').currentPage,1);assert.equal(p.part('Pagination').total,3)
})

test('failed read keeps editable search, not zero counts, and retry is read only', () => {
  const p = board('search=101',null,'Offline');const error=p.part('WorkspaceError')
  assert.equal(error.message,'Offline');assert.equal(p.part('WorkspaceEmpty'),undefined);assert.equal(p.part('StatStrip'),undefined)
  assert.equal(p.part('WorkspaceControls').search,'101');assert.equal(p.part('WorkspaceControls').resultLabel,undefined)
  error.onRetry();assert.equal(p.router.refreshed,1);p.search('102');assert.equal(p.asked().search,'102')
  p.arrive({error:null,data:pageData(['102'])});assert.equal(p.menu('102').room.id,'r102');assert.deepEqual(p.calls,[])
})

test('status replies cannot unlock another room or forget an in-flight room across pages', async () => {
  const p = board();const a=p.mark('101');a();a();assert.equal(p.calls.length,1)
  assert.equal(p.menu('101').disabled,true);p.router.asked='view=list&page=2';p.arrive({data:pageData(['201'],3)})
  p.mark('201')();assert.deepEqual(p.calls.map(c=>c.slice(0,2)),[['r101','cleaning'],['r201','cleaning']])
  p.router.asked='';p.arrive({data:pageData(['101','201'])});assert.equal(p.menu('101').disabled,true);assert.equal(p.menu('201').disabled,true)
  p.jobs[0].resolve({ok:false,message:'Not ready'});await p.settle()
  assert.equal(p.menu('101').disabled,false);assert.equal(p.menu('201').disabled,true);assert.equal(p.router.refreshed,0)
  assert.match(p.toasts[0],/101.*Not ready/)
  p.jobs[1].resolve({ok:true,data:{id:'r201',status:'cleaning'}});await p.settle()
  assert.equal(p.menu('201').disabled,false);assert.match(p.toasts[1],/201.*cleaning/);assert.equal(p.router.refreshed,1)
  p.mark('101')();p.jobs[2].reject(new Error('No reply'));await p.settle();assert.equal(p.calls.length,3);assert.match(p.toasts[2],/101.*No reply/)
})

test('stale room selections cannot submit while navigating, after a fresh snapshot or after leaving', () => {
  for (const query of ['', 'view=list']) {
    const p = board(query,pageData(['101','102'],4)), stale = p.mark('101')
    const second = board(query); second.mark('102')()
    assert.deepEqual(second.calls.map(c => c.slice(0,2)), [['r102','cleaning']])
    p.search('102');assert.equal(p.menu('101').disabled,true); assert.equal(p.part('Pagination'),undefined)
    stale(); assert.deepEqual(p.calls,[]); p.arrive({data:pageData(['102'])}); stale(); assert.deepEqual(p.calls,[])
    const old = p.mark('102'); p.arrive({data:pageData(['102'])}); old(); assert.deepEqual(p.calls,[])
    const last = p.mark('102');p.leave();last();assert.deepEqual(p.calls,[])
  }
})

test('second room finishes first; original room stays busy until its own answer', async () => {
  const p=board('view=list');p.mark('101')();p.mark('102')()
  assert.deepEqual(p.calls.map(c => c.slice(0,2)), [['r101','cleaning'],['r102','cleaning']])
  assert.equal(p.menu('101').disabled,true);assert.equal(p.menu('102').disabled,true)
  p.jobs[1].resolve({ok:false,message:'Room occupied'});await p.settle()
  assert.equal(p.menu('101').disabled,true);assert.equal(p.menu('102').disabled,false)
  p.jobs[0].resolve({ok:true,data:{id:'r101',status:'cleaning'}});await p.settle()
  assert.equal(p.menu('101').disabled,false);assert.equal(p.calls.length,2)
})

test('missing or mismatched room receipts never report success or auto-retry', async () => {
  for (const data of [null,{id:'r102',status:'cleaning'},{id:'r101',status:'vacant'}]) {
    const p=board(); p.mark('101')(); p.jobs[0].resolve({ok:true,data}); await p.settle()
    assert.match(p.toasts[0],/^error: .*101.*unconfirmed.*Refresh/);assert.equal(p.calls.length,1)
    assert.equal(p.menu('101').disabled,false);assert.equal(p.router.refreshed,0)
  }
})
