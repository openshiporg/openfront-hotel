import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Exercise only group navigation and the inline detail toggle. No command handlers run.
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const offline = () => Promise.reject(new Error('offline'))
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''


async function open(actions: Record<string, (...args: any[]) => any>) {
  const slots: any[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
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
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), {})
    return exports
  }
  const ports: Record<string, any> = {
    react: React, '../actions': actions,
    '@/features/platform/lib/format': new Proxy({}, { get: () => (...values: unknown[]) => values.join(' ') }),
    '@/features/platform/lib/status': { statusMeta: (_kind: string, label: string) => ({ label }) },
  }
  const Page = load('groups/screens/GroupsPage.tsx').default
  const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const nodes = all(Page())
      effects.forEach(run => run())
      if (!changed) return nodes
    }
    throw new Error('Render did not settle')
  }
  view(); await settle()
  const find = (type: string) => view().find(node => node.type === type)?.props
  const buttons = (label: string) => view().filter(n => n.type === 'Button' && words(n) === label).map(n => n.props)
  return {
    find, buttons,
    headings: () => view().filter(n => n.type === 'h2').map(n => n.props['aria-label']),
    selected: () => find('RoomingListImport')?.groupId,
    async click(label: string, i = 0) {
      const button = buttons(label)[i]; assert.ok(button && !button.disabled)
      button.onClick(); view(); await settle()
    },
  }
}

const group = (id: string) => ({ id, name: 'Lake Conference', blockCode: 'LC-' + id, status: 'definite',
  arrivalDate: '2026-12-29', departureDate: '2027-01-03', billingType: 'guest_pays', bookings: [], allocations: [] })
const page = (ids: string[], hasMore = false) => ({ groupsEnabled: true, roomTypes: [], groups: ids.map(group), hasMore, nextCursor: ids.at(-1) })
const first = page(['A', 'B'], true)
const show = 'Import rooming list', hide = 'Hide rooming list'

test('same name and stay: headings and inline detail toggles distinguish block codes', async () => {
  const ui = await open({ getGroupWorkspace: async () => first })
  assert.deepEqual(ui.headings(), ['Lake Conference · LC-A', 'Lake Conference · LC-B'])
  assert.deepEqual(ui.buttons(show).map(b => b['aria-label']), ['Import rooming list for Lake Conference · LC-A', 'Import rooming list for Lake Conference · LC-B'])
  await ui.click(show, 1)
  assert.equal(ui.buttons(hide)[0]['aria-label'], 'Hide rooming list for Lake Conference · LC-B')
  assert.equal(ui.buttons(hide)[0]['aria-expanded'], true)
  assert.equal(ui.buttons(show)[0]['aria-expanded'], false)
  assert.equal(ui.selected(), 'B'); await ui.click(hide); assert.equal(ui.selected(), undefined)
})

test('older and newest transitions withhold stale details and counts, then restore by ID, not index', async () => {
  const older = later<any>(), newest = later<any>(), reads = [first, older.promise, newest.promise]
  const cursors: Array<string | undefined> = []
  const ui = await open({ getGroupWorkspace: async after => { cursors.push(after); return reads.shift() } })
  await ui.click(show, 1); assert.equal(ui.selected(), 'B')
  const pending = () => {
    assert.deepEqual(ui.headings(), []); assert.equal(ui.selected(), undefined)
    assert.equal(ui.find('WorkspaceLoading')?.label, 'Loading group blocks')
    assert.equal(ui.find('WorkspaceEmpty'), undefined); assert.equal(ui.find('WorkspaceError'), undefined)
    assert.equal(ui.find('StatStrip').loading, true); assert.equal(ui.find('StatStrip').items[0].value, '—')
  }
  await ui.click('Older groups'); pending(); assert.equal(ui.buttons('Older groups')[0].disabled, true)
  older.resolve(page(['C'])); await settle(); assert.equal(ui.selected(), undefined)
  assert.deepEqual(ui.headings(), ['Lake Conference · LC-C'])
  await ui.click('Newest groups'); pending()
  newest.resolve(page(['B', 'C'])); await settle()
  assert.deepEqual(cursors, [undefined, 'B', undefined]); assert.equal(ui.selected(), 'B')
  assert.deepEqual(ui.headings(), ['Lake Conference · LC-B', 'Lake Conference · LC-C'])
  assert.equal(ui.find('StatStrip').items[0].value, 2)
})

test('back from a failed older page removes its error and ignores a late retry', async () => {
  const retry = later<any>(), back = later<any>()
  const reads = [async () => first, offline, () => retry.promise, () => back.promise]
  const ui = await open({ getGroupWorkspace: () => reads.shift()!() })
  await ui.click(show, 1); await ui.click('Older groups')
  assert.equal(ui.find('WorkspaceError').title, 'Group blocks could not be loaded')
  assert.equal(ui.selected(), undefined); ui.find('WorkspaceError').onRetry()
  await ui.click('Newest groups'); assert.equal(ui.find('WorkspaceError'), undefined)
  back.resolve(page(['C'])); await settle(); retry.resolve(page(['B'])); await settle()
  assert.equal(ui.selected(), undefined); assert.deepEqual(ui.headings(), ['Lake Conference · LC-C'])
})

test('a status miss offers only available group pages and keeps the filter on return', async () => {
  const ui = await open({ getGroupWorkspace: async after => after ? page(['C']) : first })
  ui.find('FilterTabs').onChange('tentative')
  const hint = () => ui.find('WorkspaceEmpty').description
  assert.match(hint(), /older groups/i)
  await ui.click('Older groups')
  assert.equal(ui.buttons('Older groups')[0].disabled, true)
  assert.doesNotMatch(hint(), /older groups/i)
  assert.match(hint(), /Newest groups/)
  await ui.click('Newest groups')
  assert.equal(ui.find('FilterTabs').value, 'tentative')
  assert.match(hint(), /older groups/i)
  ui.find('WorkspaceEmpty').onClear()
  assert.equal(ui.headings().length, 2)
})

test('a status miss on a single page offers local recovery without paging', async () => {
  const ui = await open({ getGroupWorkspace: async () => page(['A']) })
  ui.find('FilterTabs').onChange('tentative')
  assert.equal(ui.buttons('Older groups').length, 0)
  const empty = ui.find('WorkspaceEmpty')
  assert.doesNotMatch(empty.description, /older|newest/i)
  assert.match(empty.description, /clear the filters/i)
  empty.onClear()
  assert.deepEqual(ui.headings(), ['Lake Conference · LC-A'])
})

test('a middle-page status miss still points forward to a matching older block', async () => {
  const ids = Array.from({ length: 201 }, (_, i) => String(i + 1))
  const last = page(['201'])
  last.groups[0].status = 'tentative'
  const reads: Array<string | undefined> = []
  const ui = await open({ getGroupWorkspace: async (after?: string) => {
    reads.push(after)
    if (!after) return page(ids.slice(0, 100), true)
    if (after === '100') return page(ids.slice(100, 200), true)
    if (after === '200') return last
    throw new Error('Unexpected cursor')
  } })
  ui.find('FilterTabs').onChange('tentative')
  await ui.click('Older groups')
  assert.equal(ui.buttons('Newest groups')[0].disabled, false)
  assert.match(ui.find('WorkspaceEmpty').description, /older groups/i)
  await ui.click('Older groups')
  assert.deepEqual(reads, [undefined, '100', '200'])
  assert.equal(ui.find('FilterTabs').value, 'tentative')
  assert.equal(ui.find('WorkspaceEmpty'), undefined)
  assert.deepEqual(ui.headings(), ['Lake Conference · LC-201'])
})
