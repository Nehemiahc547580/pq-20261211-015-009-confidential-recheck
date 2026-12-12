import {slots, span, time} from './timetable.js';
import {must, minute, slot, station} from './availability.js';
import {observed} from '../reservations/ticket.js';

const states = ['booked', 'queued', 'called', 'served', 'cancelled', 'expired'];
const label = {booked: '未签到', queued: '等候', called: '正在受理', served: '已办结',
  cancelled: '已取消', expired: '过期未到'};
const kinds = {book: '预约', move: '改签转入', moveOut: '改签转出',
  arrive: '签到', call: '受理', finish: '办结', cancel: '取消'};

export function register(location, tickets, now) {
  station(location);
  return slots.filter(window => window.station === location).map(window => {
    const tally = Object.fromEntries(states.map(field => [field, 0]));
    let used = 0;
    let ordinary = 0;
    for (const ticket of tickets) if (ticket.slot === window.id) {
      const state = observed(ticket, now);
      if (state === 'void') continue;
      tally[state]++;
      if (!ticket.review) ordinary++;
      if (!['cancelled', 'expired'].includes(state)) used++;
    }
    const surge = window.station === 'hall' ? 1 : 0;
    return {
      id: window.id, label: span(window), start: window.start, end: window.end, capacity: window.limit,
      isOpen: window.start > now, ...tally,
      available: window.start <= now ? 0
        : Math.max(0, Math.min(window.limit - ordinary, window.limit + surge - used)),
    };
  });
}

function event(ticket, step) {
  const primary = {...step, number: step.number ?? null};
  if (step.kind !== 'move') return [primary];
  return [primary, {...primary, slot: step.from, kind: 'moveOut'}];
}

export function brief(place, target, tickets, now, from, through) {
  const at = station(place);
  const slotInfo = slot(target);
  must(slotInfo.station === place, 'wrong_station', '查询的时段不在该服务点', 404);
  const lower = from === null ? 0 : minute(from, '开始');
  const upper = through === null ? now : minute(through, '结束');
  must(lower <= upper && upper <= now, 'invalid_scope', '请选择已经经过的有效办理时间范围', 422);
  const visible = tickets.filter(ticket => !ticket.review);
  const actions = visible.flatMap(ticket => ticket.events.flatMap(step => event(ticket, step)));
  const reviewAttendance = tickets.filter(ticket => ticket.review)
    .flatMap(ticket => ticket.events.filter(step => ['arrive', 'call', 'finish'].includes(step.kind))
      .map(step => ({...step, number: step.number ?? null, kind: step.kind})));
  const events = [...actions, ...reviewAttendance]
    .filter(step => step.slot === slotInfo.id && step.at >= lower && step.at <= upper)
    .sort((a, b) => a.at - b.at);
  const tally = Object.fromEntries(Object.keys(kinds).map(kind => [kind, 0]));
  for (const step of events) tally[step.kind]++;
  return {
    at, target, period: span(slotInfo), from: lower, through: upper, total: events.length,
    tally: Object.entries(tally).map(([kind, count]) => ({kind, label: kinds[kind], count})),
    events: events.map(step => ({at: step.at, kind: step.kind, label: kinds[step.kind], number: step.number})),
  };
}

export function shiftSheet(site, data, windows, now) {
  const chosen = windows.find(window => window.id === data.target);
  const entries = states.map(state => label[state] + ' ' + chosen[state]);
  return [
    site.name + ' · 班次小结', '班次 ' + data.period, '生成时间 ' + time(now),
    '办理记录范围 ' + time(data.from) + '–' + time(data.through),
    '当前人数 ' + entries.join(' · '), '',
    ...data.tally.map(item => item.label + ' ' + item.count), '',
    ...data.events.map(item => time(item.at) + ' · ' + item.label + (item.number ? ' · ' + item.number + ' 号' : '')),
    '',
  ].join('\n');
}
