import {randomBytes} from 'node:crypto';
import {must, quote, slot} from '../station/availability.js';
import {doorQueue, nextNumber, waitingAnchor, waitingOrder} from './door.js';
import {findSlot, findStation, occupations, slots, span, time} from '../station/timetable.js';
import {arrivalLead} from '../station/timing.js';

const mobile = new Set(['grove', 'river']);

export const stateLabels = {
  issued: '待选班', booked: '已选班', queued: '已签到等候', called: '正在受理',
  served: '已办结', cancelled: '已取消', expired: '已过签到时段', void: '已作废',
};

function freshCode(all) {
  for (;;) {
    const value = randomBytes(8).toString('hex');
    if (!all.some(item => item.key === value)) return value;
  }
}

export function checkCode(raw) {
  must(typeof raw === 'string' && /^[a-f0-9]{16}$/u.test(raw), 'invalid_code', '请提供 16 位复核凭证码', 400);
  return raw;
}

export function stateOf(record, now) {
  if (record.stage === 'booked' && !record.slot) return 'issued';
  if (record.stage === 'booked' && now > slot(record.slot).end) return 'expired';
  return record.stage;
}

function live(record, now) {
  return !['void', 'cancelled', 'expired'].includes(stateOf(record, now));
}

export function findReview(raw, all) {
  const code = checkCode(raw);
  const record = all.find(item => item.kind === 'review' && item.key === code);
  must(record, 'not_found', '查不到这份复核凭证', 404);
  return record;
}

function existing(source, all, now) {
  return all.find(item => item.kind === 'review' && item.source === source.key && live(item, now));
}

export function issue(source, all, now) {
  must(source.stage === 'served', 'not_served', '现场办结后才会签发复核凭证');
  const spec = slot(source.slot);
  must(mobile.has(spec.station) && findStation(spec.station).type === '流动车', 'wrong_station',
    '只有流动车现场办结记录可签发复核凭证');
  must(!existing(source, all, now), 'review_exists', '该记录已有一份有效复核凭证');
  return {
    key: freshCode(all), kind: 'review', review: true, source: source.key, role: source.role, slot: null,
    stage: 'issued', number: null, revision: 0, events: [{kind: 'reviewIssue', at: now}],
  };
}

export function revoke(record, all, now) {
  const state = stateOf(record, now);
  must(state !== 'void', 'review_void', '这份复核凭证已经作废');
  must(['issued', 'booked', 'expired'].includes(state), 'already_arrived', '已签到，不能再作废重签');
  const old = {...record, stage: 'void', revision: record.revision + 1,
    events: [...record.events, {kind: 'reviewVoid', at: now, slot: record.slot}]};
  const replacement = {
    key: freshCode(all), kind: 'review', review: true, source: record.source, role: record.role, slot: null,
    stage: 'issued', number: null, revision: 0,
    events: [{kind: 'reviewIssue', at: now, transferred: record.slot ?? null}],
  };
  if (record.slot && slot(record.slot).start > now) {
    replacement.slot = record.slot;
    replacement.stage = 'booked';
  }
  return {old, replacement};
}

export function change(record, kind, input, all, now) {
  const state = stateOf(record, now);
  must(['issued', 'booked', 'expired'].includes(state), 'already_arrived', state === 'void' || state === 'cancelled'
    ? '这份复核凭证已经失效' : '只能变更尚未签到的复核凭证');
  let chosen = record.slot;
  if (kind !== 'review-cancel') {
    must(kind !== 'review-move' || record.slot, 'no_slot', '请先选择白沙服务点班次', 409);
    const next = slot(input.slot);
    must(next.station === 'hall', 'wrong_station', '复核凭证只可在白沙服务点选班');
    must(kind !== 'review-move' || next.id !== record.slot, 'unchanged_slot', '正在使用该时段');
    chosen = openReviewSlot(next.id, record.role, all, now).id;
  } else {
    must(record.slot, 'no_slot', '这份复核凭证还没有选班', 409);
  }
  const step = kind === 'review-move'
    ? {kind, at: now, slot: chosen, from: record.slot}
    : {kind, at: now, slot: chosen};
  return {...record, slot: kind === 'review-cancel' ? null : chosen,
    stage: kind === 'review-cancel' ? 'issued' : 'booked', number: null,
    revision: record.revision + 1, events: [...record.events, step]};
}

function openReviewSlot(id, role, all, now) {
  const spec = findSlot(id);
  must(spec, 'missing_slot', '没有此预约时段', 404);
  const window = quote(spec, all, now, role, 'review');
  must(window.canBook, window.reason, {
    closed: '该班已经开始，无法继续约位', role: '此服务班次不适用这个岗位',
    full: '这个班次的复核裕量已经用完',
  }[window.reason]);
  return spec;
}

export function presentReview(record, now) {
  const state = stateOf(record, now);
  const result = {
    key: record.key, code: record.key, kind: 'review', role: record.role, roleName: occupations[record.role],
    place: findStation('hall'), revision: record.revision, state, stateName: stateLabels[state],
    number: record.number, now, slot: null, time: null, start: null, end: null,
  };
  if (record.slot) {
    const spec = slot(record.slot);
    Object.assign(result, {slot: spec.id, time: span(spec), start: spec.start, end: spec.end});
  }
  return result;
}

export function reviewWindows(record, query, all, now) {
  const start = query.start === null ? 0 : query.start;
  const end = query.end === null ? 1439 : query.end;
  must(start < end, 'invalid_window', '最早时间须早于最迟时间', 422);
  const offered = slots.filter(spec => spec.station === 'hall' && spec.start >= start && spec.end <= end);
  return {place: findStation('hall'), role: record.role, start, end, now, active: record.slot,
    windows: offered.map(spec => quote(spec, all, now, record.role, 'review'))};
}

export function enter(record, operation, input, all, now) {
  must(input.station === 'hall', 'wrong_station', '请到白沙服务点办理复核');
  const state = stateOf(record, now);
  const spec = record.slot ? slot(record.slot) : null;
  let number = record.number;
  let anchor = record.anchor ?? 0;
  if (operation === 'review-arrive') {
    must(state === 'booked' && spec, 'bad_stage', '当前复核凭证无法签到');
    must(now >= spec.start - arrivalLead, 'too_early', '可在预约开始前十分钟签到', 409,
      {opens: spec.start - arrivalLead});
    number = nextNumber('hall', all);
    anchor = waitingAnchor('hall', all);
  } else if (operation === 'review-call') {
    must(state === 'queued', 'bad_stage', '只可叫号等候中的复核');
    const rows = doorQueue('hall', all);
    must(!rows.some(entry => entry.stage === 'called'), 'occupied', '请先完成正在受理的号码');
    const first = waitingOrder(rows)[0];
    must(first?.key === record.key, 'queue_order', '请选择最先到场的排队号', 409, {next: first?.number});
  } else {
    must(operation === 'review-finish', 'missing_action', '没有这样的操作', 404);
    must(state === 'called', 'bad_stage', '该号码尚未进入办理');
  }
  const stages = {'review-arrive': 'queued', 'review-call': 'called', 'review-finish': 'served'};
  const kinds = {'review-arrive': 'arrive', 'review-call': 'call', 'review-finish': 'finish'};
  return {...record, stage: stages[operation], number, anchor, revision: record.revision + 1,
    events: [...record.events, {kind: kinds[operation], at: now, slot: record.slot, number}]};
}

export function arrivalView(record, waiting, active, now) {
  const state = stateOf(record, now);
  const spec = record.slot ? slot(record.slot) : null;
  if (state === 'queued') {
    return {allowed: false, ahead: waiting.findIndex(row => row.key === record.key) + active.length,
      now, state, number: record.number};
  }
  if (state === 'booked' && spec) {
    return {allowed: now >= spec.start - arrivalLead && now <= spec.end,
      opens: spec.start - arrivalLead, until: spec.end, now, state, number: record.number};
  }
  return {allowed: false, now, state, number: record.number};
}

const historyLabels = {
  reviewIssue: '签发复核凭证', reviewVoid: '作废原凭证', 'review-book': '选择复核班次',
  'review-move': '改签复核班次', reviewMoveOut: '转出原复核班次', 'review-cancel': '取消复核班次',
  arrive: '到场签到', call: '开始受理', finish: '现场办结',
};

export function reviewHistory(record) {
  return record.events.flatMap(step => {
    const label = historyLabels[step.kind] ?? step.kind;
    const base = {kind: step.kind, label, at: step.at, number: step.number ?? null, from: null,
      place: '白沙服务点', time: null};
    if (!step.slot) return [base];
    const spec = slot(step.slot);
    const primary = {...base, place: findStation(spec.station).name, time: span(spec),
      from: step.from ?? null};
    if (step.kind !== 'review-move') return [primary];
    return [primary, {...primary, kind: 'reviewMoveOut', label: historyLabels.reviewMoveOut,
      time: span(slot(step.from)), from: null}];
  });
}

export function printable(record, now) {
  const view = presentReview(record, now);
  const rows = [
    '白沙服务点 · 复核直通凭证',
    '复核凭证码 ' + view.code,
    '当前状态 ' + view.stateName + ' · 工作版 ' + view.revision,
    '服务点 ' + view.place.name,
    '复核岗位 ' + view.roleName,
    view.slot ? '复核班次 ' + view.time : '复核班次 尚未选择',
    '打印时点 ' + time(now),
  ];
  if (view.state === 'booked') {
    rows.push('签到时间 ' + time(view.start - arrivalLead) + ' 至 ' + time(view.end));
  }
  if (view.number !== null) rows.push('排队号 ' + view.number);
  rows.push('', '本凭证仅用于白沙服务点复核续办。', '', '办理记录');
  for (const item of reviewHistory(record)) {
    rows.push(time(item.at) + ' · ' + item.label + ' · ' + (item.time ?? '—') +
      (item.number ? ' · ' + item.number + ' 号' : ''));
  }
  return rows.join('\n') + '\n';
}
