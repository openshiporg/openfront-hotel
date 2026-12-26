import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HousekeepingDashboard, type HousekeepingRoom } from './HousekeepingDashboard';

const room: HousekeepingRoom = { id: 'r', roomNumber: '402', floor: 4, status: 'cleaning' };
const render = (props: Partial<React.ComponentProps<typeof HousekeepingDashboard>>) =>
  renderToStaticMarkup(
    <HousekeepingDashboard
      rooms={[]} staff={[]} tasks={[]}
      metrics={{
        totalRooms: 0, cleanRooms: 0, dirtyRooms: 0, inProgress: 0, inspectionNeeded: 0,
        maintenance: 0, averageCleanTime: 0, completedToday: 0, pendingTasks: 0,
      }}
      {...props}
    />,
  );

test('refreshing an empty snapshot does not confirm an empty property or queue', () => {
  const html = render({ loading: true });
  assert.doesNotMatch(html, /No rooms configured|No housekeeping staff|No pending tasks|queue is clear/);
  assert.match(html, /Refreshing rooms/);
  assert.match(html, /Refreshing housekeeping staff/);
  assert.match(html, /Refreshing tasks/);
});

test('scheduling from a populated room board refreshes the previously empty queue', () => {
  const html = render({
    loading: true, rooms: [room],
    staff: [{ id: 's', name: 'Avery Lane', assignedRooms: 0, completedToday: 0, status: 'available' }],
  });
  assert.match(html, /Room 402/);
  assert.match(html, /Avery Lane/);
  assert.match(html, /Refreshing tasks/);
  assert.doesNotMatch(html, /Refreshing rooms|Refreshing housekeeping staff|queue is clear/);
});

test('settled empty results keep their guidance', () => {
  const html = render({ loading: false });
  assert.match(html, /No rooms configured/);
  assert.match(html, /No housekeeping staff/);
  assert.match(html, /No pending tasks/);
  assert.match(html, /The queue is clear for this state/);
  assert.doesNotMatch(html, /Refreshing/);
});

test('filters on nonempty sources keep their own empty states during refresh', () => {
  const html = render({
    loading: true, rooms: [room], selectedFloor: '3',
    tasks: [{ id: 't', room, taskType: 'deep_clean', status: 'in_progress', priority: 1 }],
  });
  assert.match(html, /No rooms match this view/);
  assert.match(html, /Clear filters/);
  assert.match(html, /No pending tasks/);
  assert.doesNotMatch(html, /Refreshing rooms|Refreshing tasks/);
});
