import { addDays, diffDays, fromStamp, hm, mins, parseDay, stamp, ymd } from "./dates";
import type { CalendarState, Entry, Routine } from "./model";
import { newId } from "./store";

export type Timed = Extract<Entry, {kind:"event" | "task"}>;
export const dayOf = (x: Timed) => x.kind === "event" ? x.date : x.due;

/** Move explicit alarms by local calendar days first, then by the clock delta. */
export function place(x: Timed, day: string, start?: string): void {
  const days = diffDays(dayOf(x), day);
  const prev = x.kind === "event" ? x.start : x.dueTime;
  const delta = start && prev ? mins(start) - mins(prev) : 0;
  x.reminders = x.reminders.map(r => stamp(new Date(addDays(fromStamp(r), days).getTime() + delta * 60000)));
  if (x.kind === "event") {
    x.date = day;
    if (start) {
      x.start = start;
      x.end = hm(Math.min(1439, mins(start) + (prev && x.end ? mins(x.end) - mins(prev) : 30)));
      delete x.periodSaid;
    }
  } else {
    x.due = day;
    x.noDue = false;
    if (start) x.dueTime = start;
  }
  x.touched = true;
  x.draft = false;
}

export function insertCopy(s: CalendarState, source: Timed, now: Date, day?: string, start?: string): Timed {
  const x = structuredClone(source);
  x.id = newId(s, x.kind === "event" ? "e" : "t");
  x.createdAt = stamp(now);
  x.source = "복제";
  x.touched = true;
  x.draft = false;
  delete x.srcKey;
  delete x.suggest;
  delete x.gone;
  if (day) place(x,day,start);
  if (x.kind === "event") s.events.push(x);
  else { x.done = false; x.subs.forEach(t => t.done = false); s.tasks.push(x); }
  return x;
}

type Row = Entry | Routine;
export function restoreRow(row: Row, previous: Row): void {
  for (const key of Object.keys(row)) Reflect.deleteProperty(row,key);
  Object.assign(row, structuredClone(previous));
}

/** Retain only changed fields, so redoing an edit cannot roll back unrelated changes. */
export function captureRedo(s: CalendarState, run: () => void): () => void {
  const rows = (): Row[] => [...s.events, ...s.tasks, ...s.notes, ...s.periods, ...s.routines];
  const before = new Map(rows().map(row => [row.id, JSON.stringify(row)]));
  run();
  const changed: {id:string; from:Row; to:Row}[] = [];
  for (const row of rows()) {
    const prior = before.get(row.id);
    if (prior && prior !== JSON.stringify(row)) changed.push({ id:row.id, from:structuredClone(row), to:JSON.parse(prior) });
  }
  return () => {
    const live = new Map(rows().map(row => [row.id, row]));
    for (const {id,from,to} of changed) {
      const row = live.get(id);
      if (!row) continue;
      for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
        const old = JSON.stringify(Reflect.get(from,key));
        if (old === JSON.stringify(Reflect.get(to,key)) || old !== JSON.stringify(Reflect.get(row,key))) continue;
        if (key in to) Reflect.set(row,key,structuredClone(Reflect.get(to,key)));
        else Reflect.deleteProperty(row,key);
      }
    }
  };
}

export const plusWeek = (day: string) => ymd(addDays(parseDay(day),7));
