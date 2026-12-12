import {button, el, form, group, h, p, panel} from './parts.js';

const stateLabels = {
  issued: '待选班', booked: '已选班', queued: '已签到等候', called: '正在受理',
  served: '已办结', cancelled: '已取消', expired: '已过签到时段', void: '已作废',
};

export function desk(host, send, back) {
  const source = el('input', {name: 'source', required: true, pattern: '[a-f0-9]{16}', maxlength: 16,
    autocomplete: 'off', spellcheck: 'false'});
  const pass = el('input', {name: 'pass', required: true, pattern: '[a-f0-9]{16}', maxlength: 16,
    autocomplete: 'off', spellcheck: 'false'});
  const output = el('div', {'aria-live': 'polite'});
  const issueForm = form(async values => act('review-issue', {key: values.get('source')}), el('label', {}, '流动车到场代码', source),
    group(el('button', {type: 'submit', 'data-review-issue': true}, '签发复核凭证')));
  const revokeForm = form(async values => act('review-revoke', {key: values.get('pass')}), el('label', {}, '复核凭证码', pass),
    group(el('button', {type: 'submit', 'data-review-revoke': true}, '作废重签')));
  host.replaceChildren(panel(h(2, '复核凭证工作台', {'data-review-desk-head': true}),
    p('仅现场办结的榆桥园区或新汀中转站记录可签发；旧码失效、新码承接原复核席位。', {class: 'muted'}),
    panel(issueForm), panel(revokeForm), output,
    group(button('回现场队列', back, {class: 'alt'}))));

  async function act(operation, input) {
    output.textContent = '正在办理…';
    try {
      const result = await send(operation, input);
      if (!result) return;
      const view = result.ticket;
      output.replaceChildren(panel(h(3, stateLabels[view.state] ?? view.state, {'data-review-desk': view.state}),
        el('p', {}, '复核凭证码 ', el('code', {'data-review-desk-code': view.key}, view.key)),
        p('复核岗位 ' + view.roleName + (view.time ? ' · ' + view.time : '')),
        p('当前状态 ' + (stateLabels[view.state] ?? view.state), {class: 'muted'})));
      source.value = '';
      pass.value = '';
    } catch (error) {
      output.textContent = error.message;
    }
  }
}

