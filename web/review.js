import {call} from './api.js';
import {button, el, form, group, h, p, panel} from './parts.js';
import {arrivalLead} from '../station/timing.js';

const labels = {
  issued: '待选复核班次', booked: '已选复核班次', queued: '已签到等候', called: '正在受理',
  served: '已办结', cancelled: '已取消', expired: '已过签到时段', void: '已作废',
};

export function lookup(host, signal, send, slots, history) {
  const code = el('input', {name: 'key', required: true, pattern: '[a-f0-9]{16}', maxlength: 16,
    autocomplete: 'off', spellcheck: 'false'});
  const formView = form(values => show(host, signal, send, slots, history, values.get('key')),
    el('label', {}, '复核凭证码', code),
    group(el('button', {type: 'submit', 'data-review-open': true}, '打开复核凭证')));
  host.replaceChildren(panel(h(2, '白沙服务点 · 复核续办'), p('仅受理流动车办结后签发的复核直通凭证。', {class: 'muted'}),
    formView));
  return {show: key => show(host, signal, send, slots, history, key)};
}

export function show(host, signal, send, slots, history, key) {
  let query;
  const detail = el('div', {'aria-live': 'polite', 'data-review-view': true});
  host.replaceChildren(panel(h(2, '白沙服务点 · 复核续办', {'data-review-entry': true}), detail,
    group(button('输入其他凭证码', () => lookup(host, signal, send, slots, history), {class: 'alt'}))));
  open(key);
  return {reload: () => open(key)};

  async function open(code) {
    query?.abort();
    query = new AbortController();
    const active = AbortSignal.any([signal, query.signal]);
    detail.textContent = '正在读取复核凭证…';
    try {
      const record = await call('review/' + code, {signal: active});
      if (!active.aborted) render(record);
    } catch (error) {
      if (!active.aborted) detail.textContent = error.message;
    }
  }

  function render(record) {
    const actions = [];
    if (record.state === 'issued' || record.state === 'booked') {
      actions.push(button('选择复核班次', () => slots(record), {'data-review-slots': true}));
    }
    if (record.state === 'booked') {
      const tooEarly = record.now < record.start - arrivalLead;
      actions.push(button('在此签到', () => send('review-arrive', {
        key: record.key, revision: record.revision, station: 'hall',
      }, () => open(record.key)), {disabled: tooEarly, 'data-review-arrive': true}));
    }
    actions.push(el('a', {href: '/api/review/' + record.key + '.txt', download: true}, '下载复核凭证'));
    actions.push(button('办理记录', () => history(record.key), {'data-review-history': true, class: 'alt'}));
    actions.push(button('刷新', () => open(record.key), {class: 'alt'}));
    const slotLine = record.slot
      ? p('复核班次 ' + record.time + ' · ' + record.roleName)
      : p('复核岗位 ' + record.roleName + ' · 尚未选班');
    detail.replaceChildren(panel(h(3, labels[record.state], {'data-review-state': record.state}),
      el('p', {}, '复核凭证码 ', el('code', {'data-review-code': record.key}, record.key)),
      slotLine, p('服务点 ' + record.place.name), p(record.place.note, {class: 'muted'}),
      record.number === null ? p('签到后生成排队号') : p('排队号 ' + record.number),
      group(...actions)));
  }
}
