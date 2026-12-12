import {call} from './api.js';
import {button, el, form, group, h, hour, p, panel, parseHour} from './parts.js';

const why = {closed: '已开班', role: '与岗位不匹配', full: '复核裕量已用完'};

export async function chooseSlots(host, record, signal, send, back) {
  const earliest = el('input', {type: 'time', name: 'start'});
  const last = el('input', {type: 'time', name: 'end'});
  const detail = el('div', {'aria-live': 'polite'});
  const filters = form(load, el('label', {}, '最早可到', earliest), el('label', {}, '最迟离开', last),
    group(el('button', {type: 'submit', 'data-review-filter': true}, '查复核班次')));
  host.replaceChildren(panel(h(2, '白沙服务点 · 复核选班', {'data-review-calendar': 'hall'}),
    p('复核岗位 ' + record.roleName + ' · 仅列出尚未开班的班次。'), filters), detail,
  group(button('返回复核凭证', () => back(record.key), {class: 'alt'})));

  async function load(values = new FormData(filters)) {
    detail.textContent = '正在读取复核班次…';
    const query = new URLSearchParams();
    for (const name of ['start', 'end']) {
      const value = parseHour(values.get(name));
      if (value) query.set(name, value);
    }
    try {
      const data = await call('review/' + record.key + '/slots?' + query, {signal});
      if (signal.aborted) return;
      const cards = data.windows.map(entry => {
        const active = record.slot === entry.id;
        const text = active ? '当前复核班次' : entry.canBook ? '可约复核专席' : why[entry.reason];
        const label = active ? '改签到此班' : record.slot ? '改签到此班' : '选择此班';
        const control = button(label, async () => {
          control.disabled = true;
          await send(record.slot ? 'review-move' : 'review-book',
            {key: record.key, revision: record.revision, slot: entry.id});
          if (!signal.aborted && control.isConnected) control.disabled = false;
        }, {'data-review-slot': entry.id, disabled: active || !entry.canBook});
        return el('li', {class: 'panel'}, h(3, entry.label), p(text, {class: 'muted'}), group(control));
      });
      const release = record.slot
        ? group(button('取消复核选班', () => promptCancel(record), {'data-review-cancel': true, class: 'alt'}))
        : '';
      detail.replaceChildren(p('查询时间 ' + hour(data.now), {class: 'muted'}),
        cards.length ? el('ul', {class: 'timeline'}, ...cards) : p('没有落在时间内的可约班次。'), release);
    } catch (error) {
      if (!signal.aborted) detail.textContent = error.message;
    }
  }

  function promptCancel(current) {
    const confirm = el('div', {'aria-live': 'polite'});
    confirm.append(p('取消后该复核席位将释放。'), group(
      button('确认取消', () => send('review-cancel', {key: current.key, revision: current.revision})),
      button('保留', () => confirm.replaceChildren(), {class: 'alt'})));
    detail.append(confirm);
  }

  load();
}

export async function showHistory(host, key, signal, back) {
  const detail = el('div', {'aria-live': 'polite'});
  host.replaceChildren(panel(h(2, '复核办理记录'), detail,
    group(button('返回复核凭证', () => back(key), {class: 'alt'}))));
  try {
    const rows = await call('review/' + key + '/history', {signal});
    if (signal.aborted) return;
    const items = rows.map(item => el('li', {},
      h(3, item.label, {'data-review-history-event': item.kind}),
      p('办理 ' + hour(item.at) + ' · ' + item.place),
      p('服务时段 ' + (item.time ?? '—') + (item.number ? ' · 排队号 ' + item.number : ''), {class: 'muted'})));
    detail.replaceChildren(items.length ? el('ol', {class: 'timeline'}, ...items) : p('暂无记录。'));
  } catch (error) {
    if (!signal.aborted) detail.textContent = error.message;
  }
}
