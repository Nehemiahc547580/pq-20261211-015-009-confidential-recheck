import {must, slot, station} from '../station/availability.js';
import {arrivalLead, ensureCurrent, observed} from './ticket.js';

const states = {arrive: 'queued', call: 'called', finish: 'served'};
const labels = {queued: '等候', called: '办理中', served: '已办结'};

export function doorQueue(at, tickets) {
  station(at);
  return tickets.filter(ticket => ticket.slot && slot(ticket.slot).station === at &&
    ['queued', 'called', 'served'].includes(ticket.stage))
    .sort((a, b) => a.number - b.number || a.key.localeCompare(b.key));
}

/*
 * Waiting order keeps the ordinary queue in receipt order, but a review pass
 * signed in at this station is anchored just after the person who was first
 * in line at that moment and ahead of every ordinary number that came later.
 * The anchor is fixed when the pass signs in so calling the anchor person
 * does not hand the review's priority back to the ordinary queue.  The
 * printed number stays in the station's ordinary increment so paper never
 * reveals the pass.
 */
export function waitingOrder(rows) {
  return rows.filter(ticket => ticket.stage === 'queued')
    .sort((a, b) => {
      const keyA = a.review ? [a.anchor ?? 0, 1, a.number] : [a.number, 0, 0];
      const keyB = b.review ? [b.anchor ?? 0, 1, b.number] : [b.number, 0, 0];
      return keyA[0] - keyB[0] || keyA[1] - keyB[1] || keyA[2] - keyB[2];
    });
}

export function waitingAnchor(stationId, tickets) {
  const rows = doorQueue(stationId, tickets).filter(ticket => ticket.stage === 'queued' && !ticket.review)
    .sort((a, b) => a.number - b.number);
  return rows[0]?.number ?? 0;
}

export function queue(at, tickets, now) {
  const site = station(at);
  const rows = doorQueue(at, tickets);
  const show = ticket => ({number: ticket.number, stage: ticket.stage, label: labels[ticket.stage],
    key: ticket.key, revision: ticket.revision, slot: ticket.slot, review: Boolean(ticket.review)});
  return {site, now, waiting: waitingOrder(rows).map(show),
    active: rows.filter(ticket => ticket.stage === 'called').map(show),
    done: rows.filter(ticket => ticket.stage === 'served').map(show)};
}

function latestNumber(stationId, tickets) {
  return Math.max(0, ...tickets.filter(entry => entry.slot && slot(entry.slot).station === stationId)
    .map(entry => entry.number ?? 0));
}

export function nextNumber(stationId, tickets) {
  return latestNumber(stationId, tickets) + 1;
}

export function enter(ticket, operation, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const spec = slot(ticket.slot);
  must(station(input.station).id === spec.station, 'wrong_station', '请到预约卡标明的服务点办理');
  const current = observed(ticket, now);
  const rows = doorQueue(spec.station, all);
  const present = rows.filter(entry => entry.stage === 'called');
  const number = operation === 'arrive' ? nextNumber(spec.station, all) : ticket.number;
  if (operation === 'arrive') {
    must(current === 'booked', current === 'expired' ? 'expired' : 'bad_stage', '当前预约无法签到');
    must(now >= spec.start - arrivalLead, 'too_early', '可在预约开始前十分钟签到', 409,
      {opens: spec.start - arrivalLead});
  } else if (operation === 'call') {
    must(current === 'queued', 'bad_stage', '只可叫号等待中的预约');
    must(!present.length, 'occupied', '请先完成正在受理的号码');
    const first = waitingOrder(rows)[0];
    must(first?.key === ticket.key, 'queue_order', '请选择最先到场的排队号', 409, {next: first?.number});
  } else {
    must(current === 'called', 'bad_stage', '该号码尚未进入办理');
  }
  return {...ticket, stage: states[operation], number, revision: ticket.revision + 1,
    events: [...ticket.events, {kind: operation, at: now, slot: ticket.slot, number}]};
}
