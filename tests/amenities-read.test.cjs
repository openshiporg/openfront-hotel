const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const fileName = 'features/storefront/screens/AmenitiesPage.tsx';
const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});
assert.equal(diagnostics.length, 0);

async function render(read) {
  const imports = {
    'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': {},
    '../lib/hotel-settings': { getHotelSettings: async () => ({ name: 'Hotel', media: { amenity: {} } }) },
    '../components/StayProvider': { StayLink: 'stay-link' }, '@/lib/graphql-client': { graphqlQuery: read },
    '@/lib/queries': {}, '@/lib/hotel-storefront': { primaryRoomImage: () => '' },
    '../components/room/AmenityIcon': {}, '../components/room/RoomCard': {}, '../components/ui': {},
    '../lib/photos': { sized: () => ({}) },
  };
  const out = {};
  Function('exports', 'require', outputText)(out, id => imports[id]);
  const nodes = [];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    nodes.push(node);
    walk(node.props.children);
  }
  walk(await out.default());
  return nodes;
}

test('failed or incomplete room reads offer a fresh document request, not an empty catalog', async () => {
  for (const read of [async () => { throw new Error('offline'); }, async () => ({}), async () => ({ roomTypes: null })]) {
    const nodes = await render(read);
    assert.ok(nodes.some(n => n.props.role === 'alert'));
    const retry = nodes.find(n => n.type === 'a' && n.props.children === 'Try again');
    assert.ok(retry);
    const page = 'https://example.org/amenities?adults=3';
    assert.equal(new URL(retry.props.href, page).href, page);
  }
});

test('successful empty catalog does not report an outage or ask for retries', async () => {
  const nodes = await render(async () => ({ roomTypes: [] }));
  assert.ok(nodes.some(n => n.props.role === 'status' && n.props.children === 'No rooms are listed.'));
  assert.ok(!nodes.some(n => n.props.children === 'Try again' || n.props.role === 'alert'));
});

test('recovered catalog renders each room detail link using the stay-aware component', async () => {
  const nodes = await render(async () => ({ roomTypes: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }));
  assert.deepEqual(nodes.filter(n => n.type === 'stay-link' && n.props.href.startsWith('/rooms/')).map(n => n.props.href), ['/rooms/one', '/rooms/two']);
  assert.ok(!nodes.some(n => n.props.children === 'Try again' || n.props.role === 'alert'));
});
