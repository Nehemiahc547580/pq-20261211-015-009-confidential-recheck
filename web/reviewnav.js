import {show, lookup} from './review.js';
import {chooseSlots, showHistory} from './reviewslots.js';
import {desk} from './reviewdesk.js';

/*
 * The whole review link is deferred as one chunk so the entry screen never
 * imports the review, slot or desk views and never fires their requests on
 * first paint.  Each screen gets the live abort signal so switching away
 * cancels in-flight reads.
 */
export function start(region, context, mode = 'entry', value) {
  const {signal, send, staff} = context;
  const open = key => route('open', key);
  const refresh = record => route('slots', record);

  function route(next, payload) {
    if (next === 'entry') {
      lookup(region, signal, send, refresh, open);
    } else if (next === 'open') {
      show(region, signal, send, refresh, key => route('history', key), payload);
    } else if (next === 'slots') {
      chooseSlots(region, payload, signal,
        (action, input) => send(action, input, output => open(output.ticket.code)), open)
        .catch(error => { if (!signal.aborted) region.textContent = error.message; });
    } else if (next === 'history') {
      showHistory(region, payload, signal, open)
        .catch(error => { if (!signal.aborted) region.textContent = error.message; });
    } else {
      desk(region, (operation, input) => send(operation, input), staff);
    }
  }

  route(mode, value);
  return route;
}
