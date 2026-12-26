// Room board: with a floor chosen, its header and meter must count that floor, as the status tabs under them do. The
// summary strip above stays property-wide.
// The real HousekeepingDashboard and its components, rendered. No database, network or browser.
// Run: node --import tsx --test tests/housekeeping-floor-vacancy.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const ports: Record<string, unknown> = {}
const cache = new Map<string, any>()
function load(file: string): any {
  if (cache.has(file)) return cache.get(file)
  const exports = {}
  cache.set(file, exports)
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  Function('exports', 'require', outputText)(exports, (id: string) => {
    if (id in ports) return ports[id]
    const base = id.startsWith('@/') ? path.join(root, id.slice(2)) : id.startsWith('.') ? path.resolve(path.dirname(file), id) : null
    const found = base && [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(existsSync)
    return found ? load(found) : nodeRequire(id)
  })
  return exports
}
const { HousekeepingDashboard } = load(path.join(root, 'features/platform/housekeeping/components/HousekeepingDashboard.tsx'))

const rooms = (floor: number | null, ...statuses: string[]) => statuses.map((status, i) => ({ id: `${floor}-${i}`, roomNumber: `${floor}${i}`, floor, status }))
const hotel = [...rooms(1, 'vacant', 'vacant', 'vacant', 'occupied'), ...rooms(2, 'vacant', 'cleaning', 'cleaning', 'occupied', 'maintenance'), ...rooms(0, 'vacant'), ...rooms(null, 'vacant', 'cleaning')]

function board(selectedFloor?: string, props = {}, list = hotel) {
  const vacant = list.filter(room => room.status === 'vacant').length
  const metrics = { totalRooms: list.length, cleanRooms: vacant, dirtyRooms: 0, inProgress: 0, inspectionNeeded: 0, maintenance: 0, averageCleanTime: 0, completedToday: 0, pendingTasks: 0 }
  const html = renderToStaticMarkup(React.createElement(HousekeepingDashboard, { rooms: list, tasks: [], staff: [], metrics, selectedFloor, ...props }))
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  const meter = html.match(/role="meter"[^>]*>/)![0], tabs = text.slice(text.indexOf(' All ', text.indexOf('escalate an issue')))
  return {
    header: text.match(/Room board (.*?)\. Select a room/)![1],
    meter: [meter.match(/aria-valuenow="(\d+)"/)![1], meter.match(/aria-valuemax="(\d+)"/)![1], meter.match(/aria-label="([^"]*)"/)![1]].join('/'),
    width: html.slice(html.indexOf('role="meter"')).match(/width:([\d.]+)%/)![1],
    tabs: [tabs.match(/ All (\d+)/)![1], tabs.match(/ Vacant (\d+)/)![1]],
    strip: text.match(/Vacant (\d+ \d+% of \d+ rooms)/)![1],
  }
}

test('a chosen floor is counted in the header and meter, matching its tabs, while the strip stays property-wide', () => {
  assert.deepEqual(board('2'), { header: '1 of 5 rooms vacant on floor 2', meter: '1/5/Vacant rooms on floor 2', width: '20', tabs: ['5', '1'], strip: '6 50% of 12 rooms' })
})

test('with all floors the header, meter and strip read as before', () => {
  const whole = { header: '6 of 12 rooms vacant', meter: '6/12/Vacant rooms', width: '50', tabs: ['12', '6'], strip: '6 50% of 12 rooms' }
  assert.deepEqual(board('all'), whole)
  assert.deepEqual(board(), whole)
})

test('the ground floor and rooms without a floor are each counted on their own', () => {
  assert.equal(board('0').header, '1 of 1 rooms vacant on floor 0')
  assert.equal(board('none').header, '1 of 2 rooms vacant among rooms with no floor set')
})

test('choosing a status does not change how many rooms the floor has', () => {
  for (const selectedStatus of ['vacant', 'cleaning', 'out_of_order']) assert.equal(board('2', { selectedStatus }).header, '1 of 5 rooms vacant on floor 2')
})

test('a floor with no rooms, and a property with none, show an empty meter', () => {
  assert.deepEqual([board('9').header, board('9').width], ['0 of 0 rooms vacant on floor 9', '0'])
  assert.deepEqual([board('all', {}, []).header, board('all', {}, []).width], ['0 of 0 rooms vacant', '0'])
})
