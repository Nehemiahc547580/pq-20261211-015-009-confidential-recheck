import {slots, places, occupations, findStation, findSlot, span} from './timetable.js';

export class Decision extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function must(result, code, message, status, details) {
  if (!result) throw new Decision(code, message, status, details);
}

export function group(value) {
  must(Object.hasOwn(occupations, value), 'unknown_role', '请选择一种岗位时段', 422);
  return value;
}

export function station(value) {
  const result = findStation(value);
  must(result, 'missing_station', '没有这样的服务点', 404);
  return result;
}

export function slot(value) {
  const result = findSlot(value);
  must(result, 'missing_slot', '没有此预约时段', 404);
  return result;
}

export function minute(value, label = '时刻') {
  must(Number.isSafeInteger(value) && value >= 0 && value < 1440, 'invalid_time', label + '无效', 422);
  return value;
}

const openReasons = {
  closed: '该班已经开始，无法继续约位', role: '此服务班次不适用这个岗位',
  full: '这个班次已满，原安排仍有效',
};

/*
 * Every hall shift carries one review-only seat above its base limit.  The two
 * pools share the same physical seats, so a shift is full only when the total
 * reaches limit + 1 or when the ordinary pool alone reaches limit.  Counting
 * the pools separately (instead of reserving one fixed seat) keeps both
 * "2 ordinary + 1 review" and "1 ordinary + 2 review" reachable in any order.
 */
export function quote(spec, bookings, now, role, mode = 'ordinary') {
  const live = bookings.filter(item => item.slot === spec.id &&
    !['cancelled', 'expired', 'void'].includes(item.stage) &&
    !(item.stage === 'booked' && now > spec.end));
  const ordinary = live.filter(item => !item.review).length;
  const total = live.length;
  const surge = spec.station === 'hall' ? 1 : 0;
  let reasons = null;
  if (spec.start <= now) reasons = 'closed';
  else if (!spec.group.includes(role)) reasons = 'role';
  else if (mode === 'review') reasons = total >= spec.limit + surge ? 'full' : null;
  else if (ordinary >= spec.limit || total >= spec.limit + surge) reasons = 'full';
  return {id: spec.id, label: span(spec), starts: spec.start, ends: spec.end,
    canBook: reasons === null, reason: reasons};
}

export function openSlot(id, role, bookings, now) {
  const spec = slot(id);
  const current = quote(spec, bookings, now, group(role));
  must(current.canBook, current.reason, openReasons[current.reason]);
  return spec;
}

export function openReviewSlot(id, role, bookings, now) {
  const spec = slot(id);
  must(spec.station === 'hall', 'wrong_station', '复核凭证只可在白沙服务点选班');
  const current = quote(spec, bookings, now, group(role), 'review');
  must(current.canBook, current.reason, openReasons[current.reason]);
  return spec;
}

export function showOptions(id, query, bookings, now) {
  const place = station(id);
  const role = group(query.role);
  const start = query.start === null ? 0 : minute(query.start, '最早可到');
  const end = query.end === null ? 1439 : minute(query.end, '最迟离开');
  must(start < end, 'invalid_window', '最早时间须早于最迟时间', 422);
  const results = slots.filter(item => item.station === id && item.start >= start && item.end <= end);
  const available = results.map(spec => quote(spec, bookings, now, role));
  return {place, role, start, end, now, windows: available};
}

export function board(now) {
  return {now, roles: Object.entries(occupations).map(([key, name]) => ({key, name})), sites: places.map(place => ({
    id: place.id, name: place.name, type: place.type,
    next: slots.find(spec => spec.station === place.id && spec.start > now)?.start ?? null,
  }))};
}
