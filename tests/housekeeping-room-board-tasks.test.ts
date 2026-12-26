// Room board: a room with more than one open task must show that on its tile and name every one in its menu.
// The real HousekeepingDashboard and its components, rendered; the dropdown is a stand-in that is always open.
// Run: node --import tsx --test tests/housekeeping-room-board-tasks.test.ts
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
const box = (type: string, props: object = {}) => ({ children }: any) => React.createElement(type, props, children)
const ports: Record<string, unknown> = {
  '@/components/ui/dropdown-menu': {
    DropdownMenu: box('article'), DropdownMenuTrigger: ({ children }: any) => children, DropdownMenuContent: box('menu'),
    DropdownMenuLabel: box('header'), DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ children }: any) => React.createElement('button', { 'data-item': true }, children),
  },
}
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

const room = (number: string) => ({ id: `r${number}`, roomNumber: number, floor: 1, status: 'cleaning' })
const task = (id: string, number: string, taskType: string, status: string, priority: number, name?: string) =>
  ({ id, room: room(number), taskType, status, priority, assignedTo: name ? { id: name, name } : undefined })
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

/** Each room's tile and menu, as text. */
function board(tasks: any[], rooms = ['101', '102'], props = {}) {
  const metrics = { totalRooms: 0, cleanRooms: 0, dirtyRooms: 0, inProgress: 0, inspectionNeeded: 0, maintenance: 0, averageCleanTime: 0, completedToday: 0, pendingTasks: 0 }
  const html = renderToStaticMarkup(React.createElement(HousekeepingDashboard, { rooms: rooms.map(room), tasks, staff: [], metrics, onScheduleTask() {}, onReportIssue() {}, ...props }))
  return Object.fromEntries([...html.matchAll(/<article>([\s\S]*?)<\/article>/g)].map(([, tile]) => {
    const [button, menu] = tile.split('<menu>')
    const name = button.match(/aria-label="([^"]*)"/)![1]
    return [name.match(/Room (\d+)/)![1], {
      name, shows: plain(button),
      open: [...menu.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(match => plain(match[1])),
      menu: plain(menu), actions: [...menu.matchAll(/data-item/g)].length,
    }]
  }))
}

test('a second open task is counted on the tile and named, with its status and assignee, in the menu', () => {
  const { 101: tile, 102: other } = board([task('a', '101', 'checkout_clean', 'in_progress', 1, 'Ana'), task('b', '101', 'maintenance', 'pending', 2)])
  assert.equal(tile.shows, '101 +1 Checkout clean')
  assert.equal(tile.name, 'Room 101, Cleaning, Checkout clean In progress, 1 more open task')
  assert.match(tile.menu, /Checkout clean · In progress Assigned to Ana/)
  assert.deepEqual(tile.open, ['Maintenance · Pending Unassigned'])
  assert.equal(other.shows, '102 Cleaning')
})

test('the most urgent task still leads, the first listed wins a tie, and the rest follow by priority', () => {
  const { 101: tile } = board([
    task('a', '101', 'turn_down', 'pending', 3, 'Cy'), task('b', '101', 'deep_clean', 'on_hold', 2, 'Ben'),
    task('c', '101', 'inspection', 'inspection_needed', 2), task('d', '101', 'maintenance', 'pending', 5),
  ])
  assert.equal(tile.shows, '101 +3 Deep clean')
  assert.match(tile.name, /Deep clean On hold, 3 more open tasks$/)
  assert.deepEqual(tile.open.map((text: string) => text.split(' · ')[0]), ['Inspection', 'Turn-down', 'Maintenance'])
  assert.match(tile.open[1], /Assigned to Cy$/)
})

test('completed tasks and other rooms\' tasks are not counted', () => {
  const tiles = board([task('a', '101', 'deep_clean', 'pending', 2, 'Ana'), task('b', '101', 'turn_down', 'completed', 1), task('c', '102', 'turn_down', 'pending', 1)])
  assert.equal(tiles[101].name, 'Room 101, Cleaning, Deep clean Pending')
  assert.equal(tiles[101].shows, '101 Deep clean')
  assert.deepEqual([tiles[101].open, tiles[102].open], [[], []])
  assert.equal(tiles[102].shows, '102 Turn-down')
})

test('filtering the queue to one person does not hide a colleague\'s task from the board, and the room actions stay', () => {
  const { 101: tile } = board([task('a', '101', 'checkout_clean', 'pending', 1, 'Ana'), task('b', '101', 'turn_down', 'pending', 2, 'Ben')], ['101'], { selectedStaff: 'Ana' })
  assert.deepEqual(tile.open, ['Turn-down · Pending Assigned to Ben'])
  assert.equal(tile.actions, 3)
})

test('the tasks passed in are left as they were', () => {
  const tasks = [task('a', '101', 'turn_down', 'pending', 3), task('b', '101', 'deep_clean', 'pending', 1)]
  const before = structuredClone(tasks)
  board(tasks)
  assert.deepEqual(tasks, before)
})
