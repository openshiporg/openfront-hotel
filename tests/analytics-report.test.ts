// Analytics report identity, read ordering and export eligibility.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const fileName = path.resolve(__dirname, '../features/platform/analytics/screens/AnalyticsPage.tsx')
const { outputText, diagnostics } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
})
assert.deepEqual(diagnostics, [])
const jsx = createRequire(__filename)('react/jsx-runtime')
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.actions), ...all(n.props.meta), ...all(n.props.children)] : []
const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : typeof n === 'string' ? n : ''
// Read the dashboard's actual chart categories and daily table, not the page's Dashboard stub.
function dateLabels(start: string, end: string, businessDate: string, dates: string[]) {
  const load = (source: string, ports: Record<string, unknown>) => {
    const file = path.resolve(__dirname, '../features/platform', source)
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } })
    const exports: any = {}
    const kit = new Proxy({}, { get: (_, key) => String(key) })
    Function('exports', 'require', compiled.outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? jsx : ports[id] ?? kit)
    return exports
  }
  const format = load('lib/format.ts', {})
  const { ExecutiveDashboard } = load('analytics/components/ExecutiveDashboard.tsx', { '@/features/platform/lib/format': format })
  const report = {
    summary: { start: midnight(start), end: midnight(end), businessDate: midnight(businessDate), currencyCode: 'USD', occupancyRate: 0 },
    days: dates.map(date => ({ date: midnight(date), occupancyRate: 0 })), channels: [], roomTypes: [],
  }
  const nodes = all(ExecutiveDashboard({ report }))
  const charts = nodes.filter(n => n.type === 'AreaChart' || n.type === 'BarChart')
  return {
    title: nodes.find(n => n.type === 'Callout').props.title,
    charts: charts.map(n => n.props.data.map((entry: any) => entry.date)),
    daily: nodes.filter(n => n.type === 'Tr').map(n => text(n.props.children[0])),
  }
}

test('daily detail identifies each year on both sides of the exclusive reporting boundary', () => {
  const result = dateLabels('2026-12-31', '2027-01-02', '2027-01-01', ['2026-12-31', '2027-01-01'])
  assert.equal(result.title, 'Dec 31, 2026 – Jan 2, 2027 (end exclusive) · business date Jan 1, 2027')
  assert.deepEqual(result.daily, ['Thu, Dec 31, 2026', 'Fri, Jan 1, 2027'])
})

test('occupancy and revenue chart dates include the year, including leap day', () => {
  const result = dateLabels('2024-02-29', '2024-03-02', '2024-02-29', ['2024-02-29', '2024-03-01'])
  const expected = ['Feb 29, 2024', 'Mar 1, 2024']
  assert.deepEqual(result.charts, [expected, expected])
  assert.deepEqual(result.daily, ['Thu, Feb 29, 2024', 'Fri, Mar 1, 2024'])
})

function deferred() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const periods = ['today', '7d', '30d', 'mtd', 'ytd', 'next30']
const midnight = (date: string) => date + 'T00:00:00.000Z'
function page() {
  const reads: (ReturnType<typeof deferred> & { start: string; end: string })[] = []
  const notices: string[] = [], downloads: unknown[] = [], slots: any[] = []
  let cursor = 0, effect: any, leave: any, period = 'today', url = ''
  const hooks = {
    useState(initial: any) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (value: any) => { slots[i] = value }]
    },
    useRef(value: any) { return slots[cursor++] ??= { current: value } },
    useCallback: (fn: any) => fn, useEffect(fn: any) { effect = fn },
  }
  const ports: Record<string, any> = {
    react: { __esModule: true, ...hooks }, 'react/jsx-runtime': jsx,
    'next/navigation': {
      useSearchParams: () => new URLSearchParams({ period, keep: 'yes' }),
      useRouter: () => ({ push: (next: string) => { url = next } }),
    },
    sonner: { toast: { error: (title: string) => notices.push(title) } },
    '@/features/platform/analytics/components/ExecutiveDashboard': {
      REPORT_PERIODS: periods.map(value => ({ value, label: value })), ExecutiveDashboard: 'Dashboard',
      downloadReport: (report: unknown) => downloads.push(report),
    },
    '@/features/platform/lib/format': { formatStay: (s: string) => s },
    '../actions': { getOperationalReport(start: string, end: string) {
      const read = { start, end, ...deferred() }; reads.push(read); return read.promise
    } },
  }
  const tags = new Proxy({}, { get: (_, key) => String(key) }), mod: any = {}
  Function('exports', 'require', 'console', outputText)(mod, (id: string) => ports[id] ?? tags, { error() {} })
  const view = () => { cursor = 0; return all(mod.AnalyticsPage()) }
  const part = (type: string, label?: string) => view().find(n => n.type === type && (!label || text(n) === label))?.props
  const csv = () => part('Button', 'Export CSV')
  const run = () => { leave?.(); view(); leave = effect() }
  run()
  return { reads, notices, downloads, part, csv, run, leave: () => leave?.(),
    select(value: string) {
      part('Segmented').onChange(value)
      const params = new URLSearchParams(url)
      assert.equal(params.get('keep'), 'yes'); assert.equal(params.get('period'), value); period = value
    },
    data(index: number, businessDate = reads[0].start) {
      const { start, end } = reads[index]
      return { summary: { start, end, businessDate, occupiedRoomNights: 0 }, days: [], channels: [], roomTypes: [] }
    },
    async answer(index: number, result: object) {
      if (result instanceof Error) reads[index].reject(result)
      else reads[index].resolve(result)
      await new Promise(resolve => setImmediate(resolve))
    },
  }
}

test('no guessed business date; a successful zero report can be exported until the URL changes', async () => {
  const p = page(); assert.equal(p.part('MetaItem'), undefined); assert.ok(p.csv().disabled)
  const zero = p.data(0); await p.answer(0, zero)
  assert.equal(p.part('Dashboard').report, zero); assert.equal(p.csv().disabled, false)
  assert.equal(text(p.part('MetaItem').children), 'Business date ' + zero.summary.businessDate)
  p.csv().onClick(); p.select('7d') // new URL render, before its effect
  assert.equal(p.part('Dashboard').report, null); assert.ok(p.part('Dashboard').loading)
  assert.ok(p.csv().disabled); p.csv().onClick(); assert.deepEqual(p.downloads, [zero])
})

test('refresh immediately invalidates export, including an already captured callback', async () => {
  const p = page(); await p.answer(0, p.data(0)); const previous = p.csv().onClick
  void p.part('Button', 'Refresh').onClick(); previous()
  assert.deepEqual(p.downloads, []); assert.ok(p.csv().disabled); assert.ok(p.part('Dashboard').loading)
  assert.equal(p.part('Dashboard').report, null); assert.ok(p.part('Button', 'Refresh').disabled)
})

for (const failure of [false, true]) {
  test('a late ' + (failure ? 'error' : 'week') + ' cannot replace the selected report or change its clock', async () => {
    const p = page(); p.select('7d'); p.run(); p.select('next30'); p.run()
    const latest = p.data(2); await p.answer(2, latest)
    await p.answer(1, failure ? new Error('Late') : p.data(1))
    await p.answer(0, p.data(0, midnight('2001-01-02')))
    assert.equal(p.part('Dashboard')?.report, latest); assert.deepEqual(p.notices, [])
    assert.equal(p.part('Segmented').value, 'next30'); p.csv().onClick(); assert.deepEqual(p.downloads, [latest])
    void p.part('Button', 'Refresh').onClick(); assert.equal(p.reads[3].start, latest.summary.start)
  })
}

test('a failed read is not empty activity; retry clears error, and a late success cannot undo failure', async () => {
  const p = page(); p.select('mtd'); p.run(); await p.answer(1, new Error('Offline'))
  assert.equal(p.part('Dashboard'), undefined); assert.ok(p.csv().disabled)
  await p.answer(0, p.data(0))
  assert.equal(p.part('WorkspaceError').message, 'Offline'); assert.equal(p.part('Dashboard'), undefined)
  assert.ok(p.csv().disabled); assert.deepEqual(p.notices, ['Report unavailable'])
  void p.part('WorkspaceError').onRetry(); assert.equal(p.part('WorkspaceError'), undefined)
  assert.ok(p.part('Dashboard').loading); const retry = p.data(2); await p.answer(2, retry)
  assert.equal(p.part('Dashboard').report, retry); assert.equal(p.csv().disabled, false)
})

test('only the corrected property day is displayed; unchanged exclusive UTC ranges and default', async () => {
  const p = page(); const day = midnight('2024-02-29')
  await p.answer(0, p.data(0, day)); assert.ok(p.csv().disabled); assert.ok(p.part('Dashboard').loading)
  assert.equal(p.part('Dashboard').report, null)
  const starts = ['2024-02-29', '2024-02-23', '2024-01-31', '2024-02-01', '2024-01-01', '2024-02-29', '2024-01-31']
  for (const [i, value] of [...periods, 'unknown'].entries()) {
    if (i) p.select(value)
    p.run(); const read = p.reads[i + 1]
    assert.equal(read.start, midnight(starts[i])); assert.equal(read.end, midnight(i === 5 ? '2024-03-30' : '2024-03-01'))
    assert.equal(p.part('Segmented').value, periods[i] ?? '30d')
    const data = p.data(i + 1, day); await p.answer(i + 1, data)
    assert.equal(p.part('Dashboard').report, data); assert.equal(p.csv().disabled, false)
  }
})

for (const key of ['start', 'end'] as const) {
  test('a mismatched ' + key + ' is not exported or shown', async () => {
    const p = page(); const bad = p.data(0); bad.summary[key] = midnight('2000-01-01'); await p.answer(0, bad)
    assert.ok(p.part('WorkspaceError')); assert.equal(p.part('Dashboard'), undefined); assert.ok(p.csv().disabled)
  })
}

test('a blank failure message still offers retry and no activity claims', async () => {
  const p = page(); await p.answer(0, new Error(''))
  assert.ok(p.part('WorkspaceError')?.message); assert.equal(p.part('Dashboard'), undefined)
  assert.equal(p.part('MetaItem'), undefined); assert.ok(p.csv().disabled)
})

test('same-period overlapping refreshes and departure do not leak old feedback', async () => {
  const p = page(); await p.answer(0, p.data(0)); const refresh = p.part('Button', 'Refresh').onClick
  void refresh(); void refresh(); await p.answer(1, p.data(1))
  assert.ok(p.csv().disabled); assert.ok(p.part('Dashboard').loading)
  p.leave(); await p.answer(2, new Error('Late')); assert.deepEqual(p.notices, [])
})
