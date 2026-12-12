import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {visits} from '../ledger/session.js';
import {local, operations, temp} from './harness.js';

const filters = {role: 'parcel', start: null, end: null};

test('entry describes three separate service locations and offers a whole feasible time window', t => {
  const desk = local(t);
  const board = desk.board();
  assert.deepEqual(board.roles.map(item => item.key), ['parcel', 'rider', 'driver']);
  assert.deepEqual(board.sites.map(item => [item.type, item.next]), [['流动车', 450], ['流动车', 510], ['固定点', 480]]);
  assert.ok(board.sites.every(site => !Object.hasOwn(site, 'slots')));
  const window = desk.options('grove', {...filters, start: 470, end: 540});
  assert.deepEqual(window.windows.map(slot => [slot.id, slot.canBook]), [['grove-b', true], ['grove-c', true]]);
  const noOverlap = desk.options('grove', {...filters, start: 481, end: 539});
  assert.deepEqual(noOverlap.windows, []);
  const lastExact = desk.options('grove', {...filters, start: 510, end: 540});
  assert.deepEqual(lastExact.windows.map(row => row.id), ['grove-c']);
  const noRole = desk.options('grove', {...filters, role: 'driver'});
  assert.deepEqual(noRole.windows.map(item => item.reason), ['role', 'role', null, null]);
});

test('availability reports competing conditions while one booking uses only one location', t => {
  const desk = local(t);
  const task = operations(desk);
  const parcel = task.book('grove-b');
  assert.equal(parcel.place.id, 'grove');
  assert.equal(parcel.state, 'booked');
  assert.equal(parcel.revision, 0);
  assert.match(parcel.key, /^[a-f0-9]{16}$/u);
  const before = desk.options('grove', filters).windows.find(row => row.id === 'grove-b');
  assert.equal(before.reason, 'full');
  assert.throws(() => task.book('grove-b', 'driver'), {code: 'role'});
  assert.throws(() => task.book('grove-b'), {code: 'full'});
  const another = task.book('hall-a', 'driver');
  assert.notEqual(parcel.key, another.key);
  assert.equal(another.place.id, 'hall');
  task.advance(480);
  const passed = desk.options('grove', filters).windows.find(row => row.id === 'grove-b');
  assert.equal(passed.reason, 'closed');
  assert.throws(() => task.book('grove-b'), {code: 'closed'});
});

test('an unsuccessful reschedule holds the old place while a successful move releases it', t => {
  const desk = local(t);
  const task = operations(desk);
  const move = task.book('grove-b');
  const rival = task.book('grove-c');
  task.book('grove-c', 'driver');
  const request = {slot: rival.slot, key: move.key, revision: 0};
  assert.throws(() => task.send('move', request, 'retry-original-slot'), {code: 'full'});
  assert.equal(desk.read(move.key).slot, 'grove-b');
  assert.equal(desk.read(move.key).revision, 0);
  assert.equal(desk.history(move.key).length, 1);
  task.send('cancel', {key: rival.key, revision: 0});
  const next = task.send('move', request, 'retry-original-slot').ticket;
  assert.equal(next.slot, 'grove-c');
  assert.equal(next.revision, 1);
  assert.equal(next.key, move.key);
  assert.equal(task.book('grove-b').state, 'booked');
  assert.deepEqual(desk.history(move.key).map(item => [item.kind, item.slot, item.from]), [
    ['book', 'grove-b', undefined], ['move', 'grove-c', 'grove-b'],
  ]);
});

test('cross-location suggestions prioritize the preferred station and reveal only future options', t => {
  const desk = local(t);
  const ops = operations(desk);
  const request = {role: 'parcel', site: 'river', start: 470, end: 580};
  const result = desk.alternatives(request);
  assert.deepEqual(result.result.map(item => [item.site.id, item.first.id, item.more]),
    [['river', 'river-b', 0], ['grove', 'grove-b', 2], ['hall', 'hall-a', 2]]);
  assert.ok(result.result.every(item => Object.keys(item.first).length === 3));
  assert.equal(result.reasons.role, 1);
  ops.book('grove-b');
  const updated = desk.alternatives({...request, site: 'grove'});
  assert.equal(updated.result[0].first.id, 'grove-c');
  assert.equal(updated.reasons.full, 1);
  ops.advance(540);
  const last = desk.alternatives(request);
  assert.equal(last.result.length, 0);
  assert.ok(last.reasons.closed >= 1);
  assert.throws(() => desk.alternatives({...request, site: 'invalid'}), {code: 'missing_station'});
  assert.throws(() => desk.alternatives({...request, end: 400}), {code: 'invalid_window'});
});

test('earliest and latest arrival boundaries distinguish an expiration from a real queue position', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = task.book('grove-b');
  const later = task.book('hall-a');
  task.advance(469);
  assert.deepEqual(desk.arrival(first.key).arrival, {allowed: false, now: 469, number: null,
    opens: 470, until: 510, state: 'booked'});
  assert.throws(() => task.stage('arrive', first), error => error.code === 'too_early' && error.details.opens === 470);
  task.advance(470);
  assert.equal(desk.arrival(first.key).arrival.allowed, true);
  assert.throws(() => task.stage('arrive', first, 'hall'), {code: 'wrong_station'});
  const arrived = task.stage('arrive', first);
  assert.equal(arrived.number, 1);
  assert.equal(desk.arrival(first.key).arrival.ahead, 0);
  task.advance(511);
  assert.equal(desk.read(later.key).state, 'expired');
  assert.throws(() => task.stage('arrive', later), {code: 'expired'});
  assert.equal(desk.read(first.key).state, 'queued');
  assert.equal(desk.door('hall').waiting.length, 0);
  assert.equal(desk.door('grove').waiting.length, 1);
  assert.throws(() => task.send('cancel', {key: later.key, revision: 0}), {code: 'expired'});
});

test('server orders arrivals by on-site receipt, not reservation order or last caller', t => {
  const desk = local(t);
  const task = operations(desk);
  const earlyBooking = task.book('grove-c');
  const secondBooking = task.book('grove-c');
  task.advance(503);
  const firstArrival = task.stage('arrive', secondBooking);
  const lastArrival = task.stage('arrive', earlyBooking);
  assert.equal(firstArrival.number, 1);
  assert.equal(lastArrival.number, 2);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 1);
  assert.throws(() => task.stage('call', lastArrival), {code: 'queue_order'});
  const firstCalled = task.stage('call', firstArrival);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 1);
  assert.throws(() => task.stage('call', lastArrival), {code: 'occupied'});
  assert.throws(() => task.stage('finish', firstArrival), {code: 'old_ticket'});
  assert.throws(() => task.stage('finish', lastArrival), {code: 'bad_stage'});
  task.stage('finish', firstCalled);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 0);
  const last = task.stage('call', lastArrival);
  assert.equal(last.state, 'called');
  assert.equal(desk.door('grove').active.length, 1);
  assert.deepEqual(desk.door('grove').done.map(row => row.number), [1]);
});

test('the appointment code and exact receipt continue to work after restart and operation replay', async t => {
  const file = join(await temp(t), 'scheduling.sqlite');
  const original = visits(file);
  let created;
  let arrived;
  try {
    created = original.submit('book', 'persistent-ticket', {role: 'parcel', slot: 'grove-b'});
    original.submit('advance', 'set-clock-before', {minute: 479});
    arrived = original.submit('arrive', 'original-arrival',
      {key: created.ticket.key, revision: 0, station: 'grove'});
    assert.equal(arrived.ticket.number, 1);
  } finally {
    original.close();
  }
  const reopened = local(t, file);
  const task = operations(reopened);
  const read = reopened.read(created.ticket.key);
  assert.equal(read.now, 479);
  assert.equal(read.state, 'queued');
  const handled = task.stage('call', read);
  assert.equal(handled.state, 'called');
  const replay = reopened.submit('arrive', 'original-arrival',
    {station: 'grove', revision: 0, key: read.key});
  assert.deepEqual(replay, {...arrived, reused: true});
  assert.throws(() => reopened.submit('arrive', 'original-arrival',
    {station: 'hall', revision: 0, key: read.key}), {code: 'different_request'});
  assert.equal(reopened.read(read.key).state, 'called');
});

test('a shifted seat retains transfer history in both reports and exposes current handles only at desk', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = task.book('grove-b');
  const moved = task.send('move', {key: first.key, slot: 'hall-b', revision: 0}).ticket;
  task.advance(502);
  const arrived = task.stage('arrive', moved);
  const deskCount = desk.door('hall');
  assert.equal(deskCount.waiting[0].key, moved.key);
  assert.deepEqual(desk.door('grove').waiting, []);
  const outbound = desk.brief('grove', 'grove-b', 420, 502);
  assert.deepEqual(outbound.events.map(event => event.kind), ['book', 'moveOut']);
  const inbound = desk.brief('hall', 'hall-b', 420, 502);
  assert.deepEqual(inbound.events.map(event => event.kind), ['move', 'arrive']);
  assert.ok(inbound.events.every(event => !Object.hasOwn(event, 'key')));
  const history = desk.history(moved.key);
  assert.equal(history.at(-1).number, arrived.number);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-b').booked, 0);
  assert.equal(desk.register('hall').slots.find(item => item.id === 'hall-b').queued, 1);
  assert.throws(() => desk.brief('grove', 'hall-b', 420, 502), {code: 'wrong_station'});
});

test('finished staff counts and active obligations survive the clock going past the scheduled slots', t => {
  const desk = local(t);
  const task = operations(desk);
  const wait = task.book('grove-b');
  const gone = task.book('grove-c');
  const served = task.book('grove-c', 'driver');
  task.advance(505);
  const checked = task.stage('arrive', served);
  const call = task.stage('call', checked);
  task.stage('finish', call);
  task.advance(541);
  const report = desk.register('grove');
  const lateB = report.slots.find(row => row.id === 'grove-b');
  const lateC = report.slots.find(row => row.id === 'grove-c');
  assert.equal(desk.read(wait.key).state, 'expired');
  assert.equal(desk.read(gone.key).state, 'expired');
  assert.equal(lateB.expired, 1);
  assert.equal(lateC.expired, 1);
  assert.equal(lateC.served, 1);
  assert.equal(lateB.available, 0);
  assert.equal(lateC.available, 0);
  assert.equal(lateC.isOpen, false);
  assert.deepEqual(desk.door('grove').done.map(row => row.number), [1]);
  const onlyArrivalActions = desk.brief('grove', 'grove-c', 505, 505);
  assert.deepEqual(onlyArrivalActions.events.map(event => event.kind), ['arrive', 'call', 'finish']);
  assert.equal(onlyArrivalActions.tally.find(record => record.kind === 'finish').count, 1);
});

test('an existing receipt is independent of a later change, even after the target slot closes', t => {
  const desk = local(t);
  const task = operations(desk);
  const earlier = task.book('hall-a');
  const moved = {key: earlier.key, slot: 'hall-b', revision: 0};
  const result = task.send('move', moved, 'retained-move-identifier');
  task.advance(550);
  assert.equal(desk.read(earlier.key).state, 'expired');
  assert.deepEqual(task.send('move', moved, 'retained-move-identifier'), {...result, reused: true});
  assert.equal(result.ticket.state, 'booked');
  assert.throws(() => task.send('move', {...moved, revision: 1}), {code: 'expired'});
  assert.throws(() => task.send('cancel', moved, 'retained-move-identifier'), {code: 'different_request'});
  assert.equal(desk.history(earlier.key).length, 2);
  const report = desk.brief('hall', 'hall-b', null, null);
  assert.equal(report.events[0].kind, 'move');
  assert.equal(report.events[0].at, 420);
});

function servedAt(desk, task, slot = 'grove-a', role = 'rider', station = 'grove', at = 449) {
  const booked = task.book(slot, role);
  task.advance(at);
  const arrived = task.stage('arrive', booked, station);
  const called = task.stage('call', arrived, station);
  return task.stage('finish', called, station);
}

test('review passes can only be issued from a settled mobile visit and never surface on the source ticket', t => {
  const desk = local(t);
  const task = operations(desk);
  const open = task.book('grove-a', 'rider');
  assert.throws(() => task.review('review-issue', {key: open.key}), {code: 'not_served'});
  task.advance(449);
  const arrived = task.stage('arrive', open);
  assert.throws(() => task.review('review-issue', {key: open.key}), {code: 'not_served'});
  const called = task.stage('call', arrived);
  const served = task.stage('finish', called);
  const pass = task.review('review-issue', {key: served.key});
  assert.match(pass.key, /^[a-f0-9]{16}$/u);
  assert.notEqual(pass.key, served.key);
  assert.equal(pass.state, 'issued');
  assert.equal(pass.role, 'rider');
  assert.equal(pass.place.id, 'hall');
  const source = desk.read(served.key);
  assert.ok(!JSON.stringify(source).includes(pass.key));
  assert.ok(!JSON.stringify(desk.history(served.key)).includes(pass.key));
  assert.ok(!JSON.stringify(desk.brief('grove', 'grove-a', null, null)).includes(pass.key));
  assert.ok(!JSON.stringify(desk.register('grove')).includes(pass.key));
  const before = desk.review(pass.key);
  assert.ok(!Object.hasOwn(before, 'source'));
  assert.equal(desk.review(pass.key).state, 'issued');
});

test('a fixed-point visit or an unsettled record cannot mint a confidential review pass', t => {
  const desk = local(t);
  const task = operations(desk);
  const fixed = task.book('hall-a', 'parcel');
  task.advance(500);
  const arrived = task.stage('arrive', fixed, 'hall');
  const called = task.stage('call', arrived, 'hall');
  const served = task.stage('finish', called, 'hall');
  assert.throws(() => task.review('review-issue', {key: served.key}), {code: 'wrong_station'});
  const second = task.book('river-b', 'parcel');
  task.advance(540);
  const finished = task.stage('finish', task.stage('call', task.stage('arrive', second, 'river'), 'river'), 'river');
  assert.equal(finished.state, 'served');
  const pass = task.review('review-issue', {key: finished.key});
  assert.equal(pass.place.id, 'hall');
  assert.equal(pass.role, 'parcel');
  assert.ok(!JSON.stringify(desk.read(finished.key)).includes(pass.key));
});

test('only one valid review pass exists per settled source and void reissue carries the seat in the same step', t => {
  const desk = local(t);
  const task = operations(desk);
  const served = servedAt(desk, task);
  const first = task.review('review-issue', {key: served.key});
  assert.throws(() => task.review('review-issue', {key: served.key}), {code: 'review_exists'});
  assert.throws(() => task.review('review-issue', {key: first.key}), {code: 'not_found', status: 404});
  const booked = task.review('review-book', {key: first.key, revision: first.revision, slot: 'hall-c'});
  assert.equal(booked.slot, 'hall-c');
  assert.equal(booked.state, 'booked');
  const replaced = task.review('review-revoke', {key: first.key});
  const old = desk.review(first.key);
  assert.equal(old.state, 'void');
  assert.equal(replaced.key, replaced.code);
  assert.notEqual(replaced.key, first.key);
  assert.equal(replaced.slot, 'hall-c');
  assert.equal(replaced.state, 'booked');
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').booked, 1);
  assert.throws(() => task.review('review-book', {key: first.key, revision: 1, slot: 'hall-b'}),
    {code: 'already_arrived'});
  const again = task.review('review-revoke', {key: replaced.key});
  assert.equal(desk.review(replaced.key).state, 'void');
  assert.equal(again.slot, 'hall-c');
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').booked, 1);
  task.review('review-cancel', {key: again.key, revision: 0});
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').booked, 0);
});

function harvested(desk, task) {
  const first = task.book('grove-a', 'rider');
  task.advance(449);
  const a = task.stage('finish', task.stage('call', task.stage('arrive', first)));
  const passA = task.review('review-issue', {key: a.key});
  const second = task.book('river-a', 'driver');
  task.advance(509);
  const b = task.stage('finish', task.stage('call', task.stage('arrive', second, 'river'), 'river'), 'river');
  const passB = task.review('review-issue', {key: b.key});
  return {passA, passB};
}

test('hall seats merge the ordinary pool with one review-only place in either arrival order', t => {
  const desk = local(t);
  const task = operations(desk);
  const {passA} = harvested(desk, task);
  const second = task.book('hall-c', 'parcel');
  task.book('hall-c', 'parcel');
  const review = task.review('review-book', {key: passA.key, revision: 0, slot: 'hall-c'});
  assert.equal(review.state, 'booked');
  const seated = desk.register('hall').slots.find(row => row.id === 'hall-c');
  assert.equal(seated.booked, 3);
  assert.equal(seated.available, 0);
  assert.throws(() => task.book('hall-c', 'parcel'), {code: 'full'});

  const desk2 = local(t);
  const task2 = operations(desk2);
  const {passA: passSecond, passB} = harvested(desk2, task2);
  task2.book('hall-d', 'rider');
  task2.review('review-book', {key: passSecond.key, revision: 0, slot: 'hall-d'});
  task2.review('review-book', {key: passB.key, revision: 0, slot: 'hall-d'});
  const seated2 = desk2.register('hall').slots.find(row => row.id === 'hall-d');
  assert.equal(seated2.booked, 3);
  assert.equal(seated2.available, 0);
  assert.throws(() => task2.book('hall-d', 'rider'), {code: 'full'});
});

test('a third ordinary booking is refused before the surge while a later legal review still lands', t => {
  const desk = local(t);
  const task = operations(desk);
  const {passA, passB} = harvested(desk, task);
  task.book('hall-c', 'parcel');
  task.book('hall-c', 'parcel');
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
  assert.throws(() => task.book('hall-c', 'parcel'), {code: 'full'});
  assert.throws(() => task.book('hall-c', 'driver'), {code: 'full'});
  const seated = task.review('review-book', {key: passA.key, revision: 0, slot: 'hall-c'});
  assert.equal(seated.slot, 'hall-c');
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
  task.review('review-cancel', {key: seated.key, revision: 1});
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
  task.review('review-book', {key: passB.key, revision: 0, slot: 'hall-c'});
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
  // The canceled pass is back to issued and may claim another still-legal hall shift.
  const elsewhere = task.review('review-book', {key: passA.key, revision: 1, slot: 'hall-d'});
  assert.equal(elsewhere.slot, 'hall-d');
});

test('review sign-in keeps an ordinary increment and green-lane call order without code leakage', t => {
  const desk = local(t);
  const task = operations(desk);
  const {passA} = harvested(desk, task);
  const first = task.book('hall-c', 'parcel');
  const second = task.book('hall-c', 'parcel');
  task.review('review-book', {key: passA.key, revision: 0, slot: 'hall-c'});
  task.advance(531);
  const firstIn = task.stage('arrive', first, 'hall');
  assert.equal(firstIn.number, 1);
  const secondIn = task.stage('arrive', second, 'hall');
  assert.equal(secondIn.number, 2);
  const passIn = task.review('review-arrive', {key: passA.key, revision: 1, station: 'hall'});
  assert.equal(passIn.number, 3);
  assert.deepEqual(desk.door('hall').waiting.map(row => row.number), [1, 3, 2]);
  const called = task.stage('call', firstIn, 'hall');
  task.stage('finish', called, 'hall');
  assert.throws(() => task.stage('call', secondIn, 'hall'), {code: 'queue_order'});
  assert.throws(() => task.stage('call', passIn, 'hall'), {code: 'not_found', status: 404});
  const green = task.review('review-call', {key: passA.key, revision: 2, station: 'hall'});
  assert.equal(green.state, 'called');
  task.review('review-finish', {key: passA.key, revision: 3, station: 'hall'});
  assert.equal(desk.review(passA.key).state, 'served');
  const brief = desk.brief('hall', 'hall-c', null, null);
  assert.ok(!JSON.stringify(brief).includes(passA.key));
  assert.ok(!JSON.stringify(desk.register('hall')).includes(passA.key));
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
});

test('two ordinary plus a second review can never exceed the merged three-place ceiling', t => {
  const desk = local(t);
  const task = operations(desk);
  const {passA, passB} = harvested(desk, task);
  task.book('hall-c', 'parcel');
  task.book('hall-c', 'parcel');
  task.review('review-book', {key: passA.key, revision: 0, slot: 'hall-c'});
  assert.throws(() => task.review('review-book', {key: passB.key, revision: 0, slot: 'hall-c'}),
    {code: 'full'});
  assert.throws(() => task.book('hall-c', 'parcel'), {code: 'full'});
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').available, 0);
});

test('voiding a pass whose seat already started leaves the successor unseated instead of stealing a new seat', t => {
  const desk = local(t);
  const task = operations(desk);
  const {passA} = harvested(desk, task);
  task.review('review-book', {key: passA.key, revision: 0, slot: 'hall-c'});
  task.advance(541);
  const replaced = task.review('review-revoke', {key: passA.key});
  assert.equal(replaced.state, 'issued');
  assert.equal(replaced.slot, null);
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-c').booked, 0);
  const later = task.review('review-book', {key: replaced.key, revision: 0, slot: 'hall-d'});
  assert.equal(later.slot, 'hall-d');
  assert.throws(() => task.review('review-move', {key: replaced.key, revision: 1, slot: 'grove-a'}),
    {code: 'wrong_station'});
  assert.throws(() => task.review('review-move', {key: replaced.key, revision: 1, slot: 'hall-c'}),
    {code: 'closed'});
});
