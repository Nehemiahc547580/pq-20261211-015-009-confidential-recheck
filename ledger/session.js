import {DatabaseSync} from 'node:sqlite';
import {initialTime} from '../station/timetable.js';
import {board, minute, must, showOptions} from '../station/availability.js';
import {booking, change, history, present, tracking} from '../reservations/ticket.js';
import {enter, queue} from '../reservations/door.js';
import {register, brief} from '../station/report.js';
import {alternatives} from '../station/suggest.js';
import {arrival, printable} from '../reservations/pass.js';
import {
  arrivalView, change as reviewChange, enter as reviewEnter, findReview, issue, presentReview, printable as reviewPrint,
  reviewHistory, reviewWindows, revoke,
} from '../reservations/review.js';

const reviewActions = ['review-issue', 'review-revoke', 'review-book', 'review-move', 'review-cancel',
  'review-arrive', 'review-call', 'review-finish'];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

const parse = row => JSON.parse(row.value);

export function visits(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, minute INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, input TEXT NOT NULL, value TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO clock VALUES (1,?)').run(initialTime);
  const moment = db.prepare('SELECT minute FROM clock WHERE id=1');
  const moveClock = db.prepare('UPDATE clock SET minute=? WHERE id=1');
  const now = () => moment.get().minute;
  const all = db.prepare('SELECT value FROM tickets');
  const find = db.prepare('SELECT value FROM tickets WHERE key=?');
  const append = db.prepare('INSERT INTO tickets VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const received = db.prepare('SELECT input,value FROM messages WHERE id=?');
  const save = db.prepare('INSERT INTO messages VALUES (?,?,?)');
  const tickets = () => all.all().map(parse);

  function record(key) {
    const row = find.get(tracking(key));
    const stored = row && parse(row);
    must(stored && !stored.review, 'not_found', '查不到这个预约代码', 404);
    return stored;
  }

  function apply(command, input, active, records) {
    if (command === 'book') return booking(input, records, active);
    if (command === 'move' || command === 'cancel') {
      return change(record(input.key), command, input, records, active);
    }
    if (['arrive', 'call', 'finish'].includes(command)) {
      return enter(record(input.key), command, input, records, active);
    }
    if (command === 'review-issue') {
      return issue(record(input.key), records, active);
    }
    if (command === 'review-revoke') {
      return revoke(findReview(input.key, records), records, active);
    }
    const pass = findReview(input.key, records);
    if (['review-arrive', 'review-call', 'review-finish'].includes(command)) {
      return reviewEnter(pass, command, input, records, active);
    }
    return reviewChange(pass, command, input, records, active);
  }

  function submit(command, id, input) {
    must(typeof id === 'string' && /^[a-zA-Z0-9-]{8,90}$/u.test(id), 'request_key',
      '请提供本次办理编号', 400);
    const intent = JSON.stringify(canonical({command, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = received.get(id);
      if (prior) {
        must(prior.input === intent, 'different_request', '该操作号已用于不同的请求');
        db.exec('COMMIT');
        return {...parse(prior), reused: true};
      }
      let page = null;
      const active = now();
      if (command === 'advance') {
        const next = minute(input.minute);
        must(next > active, 'clock_reverse', '演示时间只能向后推进');
        moveClock.run(next);
      } else {
        must(reviewActions.includes(command) || ['book', 'move', 'cancel', 'arrive', 'call', 'finish'].includes(command),
          'missing_action', '没有这样的操作', 404);
        const records = tickets();
        const outcome = apply(command, input, active, records);
        let result = outcome;
        if (command === 'review-revoke') {
          append.run(outcome.old.key, JSON.stringify(outcome.old));
          append.run(outcome.replacement.key, JSON.stringify(outcome.replacement));
          result = presentReview(outcome.replacement, active);
        } else {
          append.run(outcome.key, JSON.stringify(outcome));
          result = outcome.review ? presentReview(outcome, active) : present(outcome, active);
        }
        page = result;
      }
      const result = {operation: command, now: now(), ticket: page};
      save.run(id, intent, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function passView(key) {
    const stored = findReview(key, tickets());
    return {ticket: presentReview(stored, now()), history: reviewHistory(stored)};
  }

  return {
    submit,
    board: () => board(now()),
    options: (id, search) => showOptions(id, search, tickets(), now()),
    read: key => present(record(key), now()),
    history: key => history(record(key)),
    door: id => queue(id, tickets(), now()),
    register: id => ({now: now(), slots: register(id, tickets(), now())}),
    brief: (id, target, from, through) => brief(id, target, tickets(), now(), from, through),
    alternatives: request => alternatives(tickets(), now(), request),
    arrival: key => {
      const stored = record(key);
      const view = present(stored, now());
      return {ticket: view, arrival: arrival(view, queue(view.place.id, tickets(), view.now))};
    },
    printable: key => {
      const stored = record(key);
      return printable(present(stored, now()), history(stored));
    },
    review: key => presentReview(findReview(key, tickets()), now()),
    reviewHistory: key => reviewHistory(findReview(key, tickets())),
    reviewWindows: (key, search) => reviewWindows(findReview(key, tickets()), search, tickets(), now()),
    reviewArrival: key => {
      const stored = findReview(key, tickets());
      const view = presentReview(stored, now());
      const rows = queue('hall', tickets(), view.now);
      return {ticket: view, arrival: arrivalView(stored, rows.waiting, rows.active, view.now)};
    },
    reviewPrintable: key => {
      const stored = findReview(key, tickets());
      return reviewPrint(stored, now());
    },
    close: () => db.close(),
  };
}
