// From the repository root: node --test tests/room-search-selection.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fileName = 'features/storefront/screens/RoomsPage.tsx';
const { outputText, diagnostics } = ts.transpileModule(require('node:fs').readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
assert.deepEqual(diagnostics, []);

// Drive the public undated room results, without invoking availability or quote services.
async function browse(query, options = {}) {
  const rooms = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, name: id, maxOccupancy: i + 2, amenities: i ? ['wifi'] : [] }));
  const params = new URLSearchParams(query), pushes = [], cells = [];
  let cursor, nodes, job;
  const react = {
    Suspense: 'section',
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = initial;
      return [cells[i], value => { cells[i] = typeof value === 'function' ? value(cells[i]) : value; }];
    },
    useMemo: fn => fn(), useEffect: fn => { job = fn; },
  };
  const modules = {
    react, 'react/jsx-runtime': require('react/jsx-runtime'),
    'next/navigation': { useSearchParams: () => params, useRouter: () => ({ push: url => pushes.push(url) }) },
    '@/lib/queries': { GET_ROOM_TYPES: 'catalog' },
    '@/lib/graphql-client': { graphqlClient: { async request(doc) {
      assert.equal(doc, 'catalog'); if (options.fail) throw new Error('offline'); return { roomTypes: rooms };
    } } },
    '@/lib/hotel-storefront': { BED_CONFIG_LABELS: {}, primaryRoomImage: r => r.id },
    '../lib/qa-workflows': { roomSearchValidationMessage: () => null },
    '../lib/stay-context': { stayNights: () => 0, cancellationTerms: () => '' },
    '../components/room/AmenityIcon': { amenityLabel: s => s },
  };
  const exports = {};
  Function('exports', 'require', outputText)(exports, id => modules[id] || {});
  const content = exports.default().props.children.type;
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node?.props) return;
    nodes.push(node.props); visit(node.props.children);
  }
  function render() { cursor = 0; nodes = []; visit(content()); }
  render();
  if (!options.loading) { job(); await new Promise(resolve => setImmediate(resolve)); render(); }
  const row = id => nodes.find(n => n.room?.id === id);
  return {
    row, bar: nodes.some(n => n['aria-label'] === 'Room comparison'),
    target: nodes.some(n => n.id === 'compare'),
    toggle(id) { row(id).onCompare(); return new URL(pushes.at(-1), 'https://example.org'); },
  };
}

test('three deleted room IDs cannot lock every comparison checkbox', async () => {
  const view = await browse('compare=gone,old,missing');
  assert.equal(view.row('a').compareDisabled, false); assert.equal(view.bar, false); assert.equal(view.target, false);
});
test('duplicate IDs use one place and are removed from the next navigation', async () => {
  const view = await browse('compare=a,a,a');
  assert.equal(view.row('a').compared, true); assert.equal(view.row('b').compareDisabled, false);
  assert.equal(view.toggle('b').searchParams.get('compare'), 'a,b');
});
test('apply the three-room limit after discarding stale IDs and duplicates', async () => {
  const view = await browse('compare=x,c,c,b,a,d');
  for (const id of ['c', 'b', 'a']) assert.equal(view.row(id).compared, true);
  assert.equal(view.row('d').compareDisabled, true); assert.equal(view.toggle('b').searchParams.get('compare'), 'c,a');
});
test('guest count changes free comparison slots for rooms that fit', async () => {
  const view = await browse('compare=a,b,c&adults=2&children=2&sortBy=size_desc');
  assert.equal(view.row('a'), undefined); assert.equal(view.row('d').compareDisabled, false);
  const url = view.toggle('d');
  assert.equal(url.searchParams.get('compare'), 'c,d'); assert.equal(url.searchParams.get('adults'), '2');
  assert.equal(url.searchParams.get('children'), '2'); assert.equal(url.searchParams.get('sortBy'), 'size_desc');
  assert.equal(url.hash, '#results');
});
test('loading and failed reads do not show a comparison link without a target', async () => {
  for (const state of [{ loading: true }, { fail: true }]) {
    const view = await browse('compare=a', state); assert.equal(view.target, false); assert.equal(view.bar, false);
  }
});
test('valid selections stay comparable while narrowing amenities', async () => {
  const view = await browse('compare=a,b&amenities=wifi');
  assert.ok(view.bar && view.target); assert.equal(view.row('a'), undefined);
  assert.equal(view.toggle('c').searchParams.get('compare'), 'a,b,c');
});
test('removing the last room clears only compare', async () => {
  const url = (await browse('compare=b&amenities=wifi')).toggle('b');
  assert.equal(url.searchParams.has('compare'), false); assert.equal(url.searchParams.get('amenities'), 'wifi');
});
