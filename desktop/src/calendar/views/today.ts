/**
 * 「오늘(일) 화면」 (user-approved plan, mockups today-v3 · today-priority, 2026-10-27):
 *   [vertical day table ≈1.35fr] [to-dos ≈1fr] [upcoming + 루틴 290px]  (+ the chat panel)
 * Colours: only the star's yellow and red; everything else is light-on-glass (or ink on paper).
 * Times are 24-hour. Shared by both themes (they paint the classes) and the phone (stacked).
 */
import { addDays, DOW, mins, parseDay, ymd } from "../dates";
import type { CalEvent, CalendarState, Entry, Routine, Task } from "../model";
import { dueOn, eventsOn, liveEvents, livePeriods, liveTasks } from "../store";
import { duplicates, esc, ICON, type Ctx } from "./common";

const STAR = ["☆", "★", "★"];

/* ---------- rules (pure) ---------- */

/** Minutes from now to the deadline (negative = passed). A day-only deadline ends at 퇴근. */
export function minsLeft(t: Task, now: Date, offWork = "16:20"): number {
  return Math.round((dueAt(t, offWork).getTime() - now.getTime()) / 60000);
}

const dueAt = (t: Task, offWork = "16:20"): Date => {
  const d = parseDay(t.due);
  const [h, m] = (t.dueTime ?? offWork).split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return d;
};

/** 걸리는 시간 (11-02 사용자 결정): six steps. */
export const EFFORTS: [number, string][] = [[10, "10분"], [30, "30분"], [60, "1시간"], [180, "3시간"], [480, "하루"], [1440, "여러 날"]];
export const effortName = (n: number): string => EFFORTS.find(([m]) => m === n)?.[1] ?? `${n}분`;

/** A first guess from the title (the user corrects it with one click): 공문 제출 10분 · 출제 하루. */
export function guessEffort(title: string): number {
  // 「출제 원안 제출」 「대의원회 기안 올리기」: what is done at the end decides it (a hand-in is short).
  if (/(?:제출|송금|보내기|보냄|확인|전화|연락|신청|출력|결재|올리기|답장|회신|예약|입금|이체|주문|반납)\s*(?:하기)?\s*$/.test(title)) return 10;
  if (/세특|생기부|생활기록부|교육과정\s*(?:편성|작성)|논문|연구\s*보고서/.test(title)) return 1440;
  if (/출제|시험\s*문제|문항\s*(?:제작|개발)|평가\s*계획|수업\s*(?:자료|준비)|강의안|발표\s*자료|연수\s*준비|교재/.test(title)) return 480;
  if (/채점|보고서|계획서|결과물|정리|자료\s*(?:제작|만들)|PPT|ppt|피피티|상담\s*준비|성적\s*처리/.test(title)) return 180;
  if (/기안|공문\s*작성|가정통신문\s*작성|회의록|협의록|작성|만들기|준비/.test(title)) return 60;
  if (/제출|송금|보내|보냄|확인|전화|연락|신청|출력|결재|올리기|답장|회신|예약|입금|이체|구매|주문/.test(title)) return 10;
  return 30;
}
export const effortOf = (t: Task): number => t.effort ?? guessEffort(t.title);

/** Work time (평일 출근–퇴근) between two instants, in minutes. */
export function workMinsBetween(from: Date, to: Date, onWork = "08:20", offWork = "16:20"): number {
  if (to <= from) return 0;
  const on = mins(onWork);
  const off = mins(offWork);
  let total = 0;
  for (let d = parseDay(ymd(from)); d <= to && total < 1e6; d = addDays(d, 1)) {
    const wd = d.getDay();
    if (wd === 0 || wd === 6) continue;
    const a = Math.max(on, ymd(d) === ymd(from) ? from.getHours() * 60 + from.getMinutes() : 0);
    const b = Math.min(off, ymd(d) === ymd(to) ? to.getHours() * 60 + to.getMinutes() : 24 * 60);
    if (b > a) total += b - a;
  }
  return total;
}

/** The day's hours (설정) and, when known, the calendar (its 작업 시간 count as work already planned). */
export type UrgencyCtx = string | { settings: { onWork: string; offWork: string }; events?: CalEvent[] };

/**
 * 급함 단계 (11-02): what is left of 걸리는 시간 against the work time left until the deadline.
 * 0 여유 · 1 곧 (× 4 or less) · 2 급함 (× 2 or less, at least the last hour) · 3 늦음 (passed, or cannot be finished).
 */
export function urgency(t: Task, now: Date, c: UrgencyCtx = "16:20"): 0 | 1 | 2 | 3 {
  if (t.noDue || t.done) return 0;
  const [on, off] = typeof c === "string" ? ["08:20", c] : [c.settings.onWork, c.settings.offWork];
  const due = dueAt(t, off);
  if (due <= now) return 3;
  const need = needLeft(t, c);
  if (!need) return 0;
  const left = workMinsBetween(now, due, on, off);
  if (left < need) return 3;
  if (left <= Math.max(60, need * 2)) return 2;
  if (left <= need * 4) return 1;
  return 0;
}

/** 걸리는 시간 minus the 작업 시간 already set for it. */
function needLeft(t: Task, c: UrgencyCtx): number {
  const planned = typeof c === "string" ? 0 : (c.events ?? []).filter((e) => e.workFor === t.id && !e.gone && e.start && e.end).reduce((n, e) => n + mins(e.end!) - mins(e.start!), 0);
  return Math.max(0, effortOf(t) - planned);
}

/** 급함: 급함 단계 2 or more. Decided by the clock and 걸리는 시간, never by hand. */
export const isUrgent = (t: Task, now: Date, c?: UrgencyCtx): boolean => urgency(t, now, c) >= 2;

/** The one 「남은 시간」 word: 「D-3」 · 「5시간 남음」 · 「40분 남음」 · 「4일 지남」 · 「2시간 지남」. */
export function remainText(t: Task, now: Date, offWork?: string): string {
  if (t.noDue) return "";
  const due = dueAt(t, offWork);
  const m = Math.round((due.getTime() - now.getTime()) / 60000);
  // 11-11 시안 19 B: 「D+3」 (지난 날) · 「D-5」 · 오늘은 「5시간」 「40분」, 오늘 안에 지난 것 「+40분」 — 좁은 한 칸.
  const days = Math.round((parseDay(t.due).getTime() - parseDay(ymd(now)).getTime()) / 864e5);
  if (days < 0) return `D+${-days}`;
  if (days > 0) return `D-${days}`;
  if (m < 0) return -m >= 60 ? `+${Math.floor(-m / 60)}시간` : `+${-m}분`;
  return m >= 60 ? `${Math.floor(m / 60)}시간` : `${m}분`;
}

/** 「늦어도 11/3(화) 08:20 시작」: walking back the work time still needed from the deadline. */
export function startBy(t: Task, c: UrgencyCtx, fd: (k: string) => string, today: string): string {
  if (t.noDue) return "";
  const [on, off] = typeof c === "string" ? ["08:20", c] : [c.settings.onWork, c.settings.offWork];
  let need = needLeft(t, c);
  if (!need) return "";
  let d = parseDay(t.due);
  let end = Math.min(mins(t.dueTime ?? off), mins(off));
  for (let i = 0; i < 60; i++) {
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) {
      const avail = Math.max(0, end - mins(on));
      if (avail >= need) {
        const at = end - need;
        const k = ymd(d);
        return `늦어도 ${k === today ? "" : fd(k) + " "}${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")} 시작`;
      }
      need -= avail;
    }
    d = addDays(d, -1);
    end = mins(off);
  }
  return "";
}

export type Bucket = "now" | "urgent" | "imp" | "rest";
export function bucketOf(t: Task, now: Date, c?: UrgencyCtx): Bucket {
  const u = isUrgent(t, now, c);
  const i = (t.star ?? 0) > 0;
  return u && i ? "now" : u ? "urgent" : i ? "imp" : "rest";
}

/**
 * The to-do list in order, with its numbers: 오늘 (due today or passed) by 급함 → ★ → deadline,
 * then 나중 by date. The number is the same in the list and on the day table.
 */
export function orderedTasks(s: CalendarState, today: string, now: Date): { today: Task[]; later: Task[]; undated: Task[]; done: Task[]; num: Map<string, number> } {
  const off = s.settings.offWork;
  const live = liveTasks(s);
  const open = live.filter((t) => !t.done);
  const isToday = (t: Task) => !t.noDue && t.due <= today;
  const byUrgency = (a: Task, b: Task) =>
    urgency(b, now, s) - urgency(a, now, s) || (b.star ?? 0) - (a.star ?? 0) || minsLeft(a, now, off) - minsLeft(b, now, off);
  const t = open.filter(isToday).sort(byUrgency);
  const later = open.filter((x) => !x.noDue && !isToday(x)).sort((a, b) => (a.due + (a.dueTime ?? "99")).localeCompare(b.due + (b.dueTime ?? "99")) || (b.star ?? 0) - (a.star ?? 0));
  // 「날짜 없음」: no deadline was given — never today, never urgent, off the day table.
  const undated = open.filter((x) => x.noDue).sort((a, b) => (b.star ?? 0) - (a.star ?? 0) || a.createdAt.localeCompare(b.createdAt));
  // 12-22: 급함·늦음은 늘 위에 급한 순으로, 끌어 바꾼 순서는 그 아래에서만.
  const hot = (x: Task) => isUrgent(x, now, s);
  const byHand = (a: Task, b: Task) => (a.manualRank ?? 1e9) - (b.manualRank ?? 1e9);
  t.sort((a, b) => Number(hot(b)) - Number(hot(a)) || (hot(a) ? 0 : byHand(a, b)));
  for (const rows of [later, undated]) rows.sort(byHand);
  const num = new Map<string, number>();
  [...t, ...later, ...undated].forEach((x, i) => num.set(x.id, i + 1));
  const done = live.filter((x) => x.done && x.due === today);
  return { today: t, later, undated, done, num };
}

/** 「2시간 33분」 */
export function dur(n: number): string {
  const a = Math.abs(n);
  return a >= 60 ? `${Math.floor(a / 60)}시간${a % 60 ? ` ${a % 60}분` : ""}` : `${a}분`;
}

export function dueText(t: Task, now: Date, today: string, fd: (k: string) => string, offWork?: string): string {
  if (t.noDue) return "날짜 없음";
  if (t.due === today || t.due < today) {
    if (t.dueTime) {
      const d = minsLeft(t, now, offWork);
      return d < 0 ? `${t.due < today ? fd(t.due) + " " : ""}${t.dueTime} · ${dur(d)} 지남` : `${t.dueTime} · ${dur(d)}`;
    }
    return t.due < today ? `${fd(t.due)} · 지남` : "오늘 중";
  }
  return `${fd(t.due)}${t.dueTime ? " " + t.dueTime : ""}`;
}

/** Does this 루틴 come on day k? */
export function routineOn(r: Routine, k: string): boolean {
  if (r.gone) return false;
  const wd = parseDay(k).getDay();
  if (r.repeat === "daily") return true;
  if (r.repeat === "weekdays") return wd >= 1 && wd <= 5;
  return r.repeat.includes(wd);
}

export const repeatLabel = (r: Routine): string =>
  r.repeat === "daily" ? "매일" : r.repeat === "weekdays" ? "평일" : r.repeat.slice().sort().map((d) => DOW[d]).join("·");

/** 연속 일수: scheduled days in a row that were done, up to today (today counts once done). */
export function streak(r: Routine, today: string): number {
  let n = 0;
  let d = parseDay(today);
  if (!r.done.includes(today)) d = addDays(d, -1);
  for (let i = 0; i < 400; i++) {
    const k = ymd(d);
    if (k < r.createdAt.slice(0, 10)) break;
    if (routineOn(r, k)) {
      if (!r.done.includes(k)) break;
      n++;
    }
    d = addDays(d, -1);
  }
  return n;
}

export interface Upcoming {
  id: string;
  title: string;
  /** 짧은 이름 (띠에 씀), when set. */
  short?: string;
  /** The day (YYYY-MM-DD). */
  date: string;
  star: number;
  days: number;
  /** A period's last day, in days from today. */
  endDays?: number;
  when: string;
  steps?: [number, number];
}

/**
 * 다가오는 주요 일정: starred appointments and deadlines, and periods, by D-day — no day limit
 * (11-02 사용자: 날짜 창이 아니라 개수로, 화면에는 10개까지 `UPCOMING_MAX`).
 */
export const UPCOMING_MAX = 10;
export function upcoming(s: CalendarState, today: string, fd: (k: string) => string): Upcoming[] {
  const until = "9999-12-31";
  const out: Upcoming[] = [];
  const days = (k: string) => Math.round((parseDay(k).getTime() - parseDay(today).getTime()) / 864e5);
  for (const e of liveEvents(s)) {
    if (e.workFor || !(e.star ?? 0) || e.date <= today || e.date > until) continue;
    out.push({ id: e.id, title: e.title, short: e.short, date: e.date, star: e.star ?? 0, days: days(e.date), when: `${fd(e.date)}${e.start ? ` ${e.start}${e.end ? "–" + e.end : ""}` : ""}${e.details ? ` · ${e.details}` : ""}` });
  }
  for (const t of liveTasks(s)) {
    if (t.done || t.noDue || !(t.star ?? 0) || t.due <= today || t.due > until) continue;
    out.push({ id: t.id, title: t.title, short: t.short, date: t.due, star: t.star ?? 0, days: days(t.due), when: `${fd(t.due)}${t.dueTime ? " " + t.dueTime : ""}까지`, steps: t.subs.length ? [t.subs.filter((x) => x.done).length, t.subs.length] : undefined });
  }
  for (const p of livePeriods(s)) {
    if (p.from <= today) continue;
    out.push({ id: p.id, title: p.title, short: p.short, date: p.from, star: p.star ?? 0, days: days(p.from), endDays: days(p.to), when: `${fd(p.from)}–${fd(p.to)}` });
  }
  return out.sort((a, b) => a.days - b.days || b.star - a.star);
}

/* ---------- view ---------- */

type SchoolSlot = { label: string; a: number; b: number; lesson?: boolean };

export function schoolSlots(st: CalendarState["settings"]): SchoolSlot[] {
  const slot = (label: string, value: string) => {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    const [a,b] = value.split("-").map(mins);
    return a < b ? { label, a, b } : null;
  };
  const rows: SchoolSlot[] = [];
  const lunch = slot("점심시간", st.lunch);
  const assembly = slot("조회", st.assembly);
  for (const [i,value] of st.periods.entries()) {
    const lesson = slot(`${i+1}교시`, value);
    if (!lesson) return [];
    if (!i && assembly && assembly.b <= lesson.a) rows.push(assembly);
    const prev = rows.at(-1);
    if (prev && prev.b > lesson.a) return [];
    if (prev && prev.b < lesson.a) {
      let a = prev.b;
      if (lunch && lunch.a >= a && lunch.b <= lesson.a) {
        if (a < lunch.a) rows.push({label:"쉬는시간",a,b:lunch.a});
        rows.push(lunch);
        a = lunch.b;
      }
      if (a < lesson.a) rows.push({label:"쉬는시간",a,b:lesson.a});
    }
    rows.push({...lesson, lesson:true});
  }
  return rows;
}

function schoolTable(ctx: Ctx, k: string, events: CalEvent[]): string {
  const rows = schoolSlots(ctx.s.settings);
  const settings = '<button data-school-settings>학교 시간 설정</button>';
  if (!rows.length) return `<div class="school-table">교시의 시작·종료 시간과 겹치는 구간을 확인하세요. ${settings}</div>`;
  const off = mins(ctx.s.settings.offWork);
  const lastBell = rows.at(-1)!.b;
  if (lastBell < off) rows.push({label:"방과 후",a:lastBell,b:off});
  const now = k === ctx.today ? ctx.nowM : -1;
  const start = (e: CalEvent) => mins(e.start!);
  const end = (e: CalEvent) => e.end ? mins(e.end) : start(e)+ctx.s.settings.eventMinutes;
  const event = (e: CalEvent, from = 0) => `<button class="school-event" style="--offset:${from ? Math.max(0,100*(start(e)-from)/scale) : 0}%" data-ev="${esc(e.id)}">${start(e)<from ? "<small>↳ 계속 · </small>" : ""}${esc(e.title)} <small>${e.provisional ? "미확정 · " : ""}${esc(e.start!)}${e.end ? "–"+esc(e.end) : ""}</small></button>`;
  const outside = (label: string, list: CalEvent[]) => list.length ? `<div class="school-out">${label}${list.map(e=>event(e)).join("")}</div>` : "";
  // Share one scale. Short breaks use the cells immediately after each lesson.
  const lines: SchoolSlot[][] = [];
  for (const row of rows) {
    const prev = lines.at(-1);
    if (row.label === "쉬는시간" && prev?.[0].lesson && row.b-prev[0].a <= 60) prev.push(row);
    else lines.push([row]);
  }
  const scale = Math.max(60,...lines.map(line=>Math.ceil((line.at(-1)!.b-line[0].a)/5)*5));
  const ticks = Array.from({length:Math.floor(scale/15)+1},(_,i)=>
    `<span style="left:${1500*i/scale}%">${i ? i*15+"분" : "시작"}</span>`).join("");
  const active = rows.find(r=>r.a<=now && now<r.b);
  const section = ({a,b,label,lesson}:SchoolSlot, offset:number) => {
      const live = a<=now && now<b;
      const range = `${hhmm(a)}–${hhmm(b)}`;
      const items = events.filter(e=>start(e)<b && end(e)>a);
      const cells = Array.from({length:Math.ceil((b-a)/5)}, (_,i)=>{
        const m = a+i*5;
        const to = Math.min(m+5,b);
        const busy = items.some(e=>start(e)<to && end(e)>m);
        return `<button type="button" class="period-cell${busy ? " occupied" : ""}" data-from="${m}" data-to="${to}" style="width:${100*(to-m)/(b-a)}%"
          aria-label="${label} ${hhmm(m)}–${hhmm(to)} 일정 추가" tabindex="${i ? -1 : 0}"
          ${m<=now && now<to ? 'aria-current="time"' : ""}></button>`;
      }).join("");
      return `<div class="school-row ${lesson ? "lesson" : "pause"}${offset ? " recess" : ""}" style="--start:${100*offset/scale}%;--span:${100*(b-a)/scale}%" data-a="${a}" data-b="${b}" ${live ? 'aria-current="time"' : ""}>
        <button data-school-add aria-label="${label} ${range} 일정 추가" title="${range} · 클릭 또는 여러 교시를 끌어 선택">
          <b>${label}</b><span>${range}</span>
        </button><div class="period-track" role="group" aria-label="${label} 5분 단위">${cells}</div>
      </div>`;
  };
  return `<div class="dtgw school-table">
    <div class="period-head">
      ${active ? `<strong>지금 ${active.label} · ${active.b-now}분 남음</strong>` : ""}
      <span>쉬는시간</span><small>퇴근 ${hhmm(off)}</small>
    </div>
    <div class="period-scale" aria-hidden="true">${ticks}</div>
    ${outside("조회·수업 전",events.filter(e=>end(e)<=rows[0].a))}
    ${lines.map(line=>{
      const a = line[0].a, b = line.at(-1)!.b;
      const items = events.filter(e=>start(e)<b && end(e)>a);
      return `<div class="period-line" style="--used:${100*(b-a)/scale}%;--step:${500/scale}%">
        ${line.map(slot=>section(slot,slot.a-a)).join("")}
        ${items.length ? `<div class="period-bookings">${items.map(e=>event(e,a)).join("")}</div>` : ""}
      </div>`;
    }).join("")}
    ${outside("퇴근 후",events.filter(e=>start(e)>=rows.at(-1)!.b))}
  </div>`;
}

export interface TodayOpts {
  school?: boolean;
  usedGrid?: boolean;
  /** The table is tall enough for equal hours: only a low window makes the crowded rows higher (app.ts measures). */
  even?: boolean;
  /** "work" 08–17 (fills the table) · "all" 00–24 */
  range: "work" | "all";
  /** to-do filter chip */
  filter: "all" | Bucket;
  /** 다가오는 주요 일정 띠: days ahead (30 · 60 · 120, default 60). */
  upRange?: 30 | 60 | 120;
  /** The band's width last measured (px), for fitting the names. */
  bandW?: number;
  /** Which ★ the band shows: 1 노랑 · 2 빨강 · "all" 둘 다. */
  upStars?: 1 | 2 | "all";
}

/** One stretch of time cut at the hour lines: the day table is one row per hour, 6 cells of 10 minutes. */
export function hourPieces(a: number, b: number, S: number, E: number): { row: number; x0: number; x1: number; first: boolean; last: boolean }[] {
  const out: { row: number; x0: number; x1: number; first: boolean; last: boolean }[] = [];
  const from = Math.max(a, S);
  const to = Math.min(b, E);
  for (let m = from; m < to; ) {
    const h = Math.floor(m / 60);
    const end = Math.min(to, (h + 1) * 60);
    out.push({ row: h - S / 60, x0: (m - h * 60) / 60, x1: (end - h * 60) / 60, first: m === a, last: end === b });
    m = end;
  }
  return out;
}

/** One row per hour, its height by what it holds: w = each row's weight; the answer is in % of the table. */
export function rowBox(w: number[], row: number): { top: number; height: number } {
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  return { top: (w.slice(0, row).reduce((a, b) => a + b, 0) / sum) * 100, height: (w[row] / sum) * 100 };
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * 하루표 (11-02 사용자 시안 「10분 칸」): one row per hour, 6 cells of 10 minutes. Appointments are a light
 * fill (no edge stripe), 작업 시간 (a to-do dragged here) a mint fill with its number and 「남은 시간」.
 * Deadlines are not drawn here — they are the 「남은 시간」 word on the to-do and on its 작업 상자.
 */
function choices(key:string, name:string, value:string, items:string):string {
  return `<button type="button" class="quiet-choice" data-choices="${key}" aria-label="${name} · ${value}" aria-expanded="false" aria-controls="${key}">${value}</button>
    <div class="quiet-options" popover="auto" id="${key}" role="group" aria-label="${name}">${items}</div>`;
}

export function dayTable(ctx: Ctx, k: string, o: TodayOpts, num: Map<string, number>, fd: (k: string) => string): string {
  const st = ctx.s.settings;
  // 11-02 사용자: 「07–18」(집에 도착할 때까지) · 「07–21」(야근하는 날).
  const [S, E] = o.range === "work" ? [7 * 60, 18 * 60] : [7 * 60, 21 * 60];
  const rows = (E - S) / 60;
  const evs = eventsOn(ctx.s, k);
  const allDay = evs.filter((e) => !e.start);
  const timed = evs.filter((e) => e.start);
  const nowM = k === ctx.today ? ctx.nowM : -1;
  const next = nowM < 0 ? undefined : [
    ...timed.filter((e) => !e.workFor).map((e) => ({ at: mins(e.start!), title: e.title })),
    ...liveTasks(ctx.s).filter((t) => !t.done && !t.noDue && t.due === k && t.dueTime).map((t) => ({ at: mins(t.dueTime!), title: `${t.title} 마감` }))
  ].filter((x) => x.at > nowM).sort((a, b) => a.at - b.at)[0];
  const outside = timed.filter(e => mins(e.start!) >= E || (e.end ? mins(e.end) : mins(e.start!)+st.eventMinutes) <= S);
  const school = !!(ctx.canEdit && o.school);
  const outsideList = school ? "" : outside.map(e => `<button class="off-hour" data-ev="${e.id}" title="${esc(e.title)}">${e.start} ${esc(e.title)}</button>`).join("");
  // A piece of time as boxes, one per hour row (lane: which of `lanes` stacked rows it takes).
  const weights: number[] = [];
  let crowd = 1;
  const seats = new Map<string, [number, number]>();
  const piece = (a: number, b: number, cls: string, attrs: (p: ReturnType<typeof hourPieces>[number]) => string, inner: (p: ReturnType<typeof hourPieces>[number]) => string, id = 0) =>
    hourPieces(a, b, S, E).map((p) => { const [lane, lanes] = seats.get(`${id}/${p.row}`)!; const r = rowBox(weights, p.row); return `<div class="sg ${cls}${p.first ? " f" : ""}${p.last ? " l" : ""}" ${attrs(p)} style="top:calc(${r.top + (r.height * lane) / lanes}% + 1.5px);height:calc(${r.height / lanes}% - 3px);left:calc(${p.x0 * 100}% + 1px);width:calc(${(p.x1 - p.x0) * 100}% - 2px)">${inner(p)}</div>`; }).join("");
  let h = "";
  const wd = parseDay(k).getDay();
  const weekday = wd >= 1 && wd <= 5;
  // 고정 칸 (11-02 사용자: 「너무 연해서 뭘 하겠다는 건지 모르겠다」): 출근길 · 점심 · 퇴근길 on school days, named.
  const fixed: [string, string][] = weekday ? [["출근", st.commuteIn ?? "07:00-08:20"], ["점심", st.lunch], ["퇴근", st.commuteOut ?? `${st.offWork}-18:00`]] : [];
  // Appointments, 작업 시간 and 루틴 share rows: what overlaps takes a lane of its own (stacked in the row).
  type Item = { a: number; b: number; fix?: boolean; html: (id: number) => string };
  const items: Item[] = [];
  for (const e of timed) {
    const a = mins(e.start!);
    const b = e.end && mins(e.end) > a ? mins(e.end) : a + (st.eventMinutes || 60);
    const n = e.workFor ? num.get(e.workFor) : undefined;
    const task = e.workFor ? ctx.s.tasks.find((t) => t.id === e.workFor) : undefined;
    const lv = task ? urgency(task, ctx.now, ctx.s) : 0;
    const rem = task && !task.done && !task.noDue ? `<button class="rem R${lv}" data-rem="${task.id}" title="${esc(`${fd(task.due)}${task.dueTime ? " " + task.dueTime : ""}까지 · 눌러서 기한 다시 정하기`)}">${remainText(task, ctx.now, st.offWork)}</button>` : "";
    // 작업 칸: a check that is the to-do's (or its small check's) own, so either one checks both (11-02).
    const sub = task && e.workSub !== undefined ? task.subs[e.workSub] : undefined;
    const wdone = task ? (sub ? sub.done : task.done) : false;
    const wck = task ? `<span class="ck wck ${wdone ? "on" : ""}" ${sub ? `data-sub="${task.id}:${e.workSub}"` : `data-tdone="${task.id}"`} role="checkbox" aria-checked="${wdone}" tabindex="0" title="${wdone ? "안 한 것으로" : "했음"}"></span>` : "";
    const live = a <= nowM && b > nowM;
    const badge = live && b-nowM <= 120 && b-a >= 25 ? `<span class="ev-count">${b-nowM}분 남음</span>` : "";
    const cls = `ev ${live ? "in-progress" : ""} ${e.workFor ? "work" : `k-${e.area}`} ${wdone ? "dn" : ""} ${e.provisional ? "prov" : ""} ${nowM >= 0 && b <= nowM ? "past" : ""} ${e.end ? "" : "noend"}`;
    items.push({ a, b, html: (id) => piece(a, b, cls, (p) => `data-ev="${e.id}" data-evbox="${e.id}" tabindex="${p.first || (a < S && p.row === 0) ? 0 : -1}" aria-label="${esc(e.title)} ${e.start}${e.end ? "–" + e.end : ""} 열기" title="${esc(`${e.start}${e.end ? "–" + e.end : ""} ${e.title}`)}"`, (p) =>
      `${p.first ? `${wck}${e.links?.length || task?.links?.length ? `<button type="button" class="lk" data-links="${e.links?.length ? e.id : task!.id}" title="링크·파일 열기" aria-label="링크·파일 열기">${ICON.link}</button>` : ""}${n ? `<span class="no">${n}</span>` : ""}${e.periodSaid && !e.title.includes(e.periodSaid) ? `<span class="pd">${e.periodSaid}</span>` : ""}<span class="t">${esc(e.title)}</span>${badge}${e.provisional ? '<span class="ga">가</span>' : ""}${!e.end ? '<span class="r">끝 미정</span>' : ""}${rem}` : `<span class="t continued" aria-hidden="true"><span>계속</span> ${esc(e.title)}</span>`}${p.last ? '<i class="grip" title="끌어 늘이기"></i>' : ""}`, id) });
  }
  // 고정 칸 share the rows too: an appointment at lunch takes half the row, no words on top of each other.
  for (const [name, span] of fixed) {
    const [x, y] = span.split("-");
    if (!x || !y || mins(y) <= mins(x)) continue;
    items.push({ a: mins(x), b: mins(y), fix: true, html: (id) => piece(mins(x), mins(y), "fix", () => `title="${name} ${x}–${y}"`, (p) => (p.first ? `<span class="t">${name}</span>` : ""), id) });
  }
  for (const r of ctx.s.routines.filter((x) => routineOn(x, k))) {
    const a = mins(r.at);
    const b = r.end && mins(r.end) > a ? mins(r.end) : a + 10;
    const dn = r.done.includes(k);
    items.push({ a, b, html: (id) => piece(a, b, `rt ${dn ? "dn" : ""}`, (p) => `data-rt="${r.id}" tabindex="${p.first || (a < S && p.row === 0) ? 0 : -1}" role="checkbox" aria-label="${esc(r.title)} 루틴 완료" aria-checked="${dn}" title="${esc(`루틴 ${r.at}${r.end ? `–${r.end}` : ""} · ${repeatLabel(r)}${streak(r, k) ? ` · ${streak(r, k)}일째` : ""} · 누르면 ${dn ? "안 함으로" : "오늘 함"}`)}"`, (p) => (p.first ? `<span class="t">${esc(r.title)}${dn ? " ✓" : ""}</span>` : ""), id) });
  }
  // Lanes are decided inside each hour row, so a box is halved only where it really overlaps.
  items.sort((x, y) => x.a - y.a);
  for (let row = 0; row < rows; row++) {
    const here = items.flatMap((it, id) => hourPieces(it.a, it.b, S, E).filter((p) => p.row === row).map((p) => ({ id, x0: p.x0, x1: p.x1, fix: !!it.fix })));
    let most = 1;
    for (let ci = 0; ci < here.length; ) {
      let end = here[ci].x1;
      let cj = ci + 1;
      while (cj < here.length && here[cj].x0 < end) end = Math.max(end, here[cj++].x1);
      const ends: number[] = [];
      const lane = here.slice(ci, cj).map((p) => {
        let l = ends.findIndex((x) => x <= p.x0);
        if (l < 0) l = ends.push(0) - 1;
        ends[l] = p.x1;
        return l;
      });
      here.slice(ci, cj).forEach((p, n) => seats.set(`${p.id}/${row}`, [lane[n], ends.length]));
      most = Math.max(most, ends.length);
      ci = cj;
    }
    const nowHere = nowM >= S + row * 60 && nowM < S + row * 60 + 60;
    crowd = Math.max(crowd, most);
    weights.push(o.even ? 1 : most > 1 ? 0.88 * most : here.length && here.every((p) => p.fix) && !nowHere ? 0.76 : 1);
  }
  items.forEach((it, id) => (h += it.html(id)));
  if (nowM >= S && nowM < E) h += `<div class="nowl" style="top:${rowBox(weights, Math.floor(nowM / 60) - S / 60).top}%;height:${rowBox(weights, Math.floor(nowM / 60) - S / 60).height}%;left:${((nowM % 60) / 60) * 100}%"><span>${hhmm(nowM)}</span></div>`;
  let grid = "";
  for (let H = S / 60; H < E / 60; H++) grid += `<div class="hrow"><span class="hl">${String(H).padStart(2, "0")}:00</span>${"<i></i>".repeat(6)}</div>`;
  const dups = duplicates(ctx.s).filter((d) => d.x.kind === "event" && d.x.date === k);
  const allDayItems = allDay.map(e => {
    const label = `종일 · ${esc(e.title)}`;
    if (!ctx.canEdit) return `<span class="chip ${e.provisional ? "prov" : ""}" data-ev="${e.id}">${label}</span>`;
    const times = e.reminders.map(r => r.startsWith(k+"T") ? r.slice(11) : r.slice(5).replace("T"," "));
    const alarm = times.length ? `알림 ${times[0]}${times.length > 1 ? " 외 "+(times.length-1)+"건" : ""}` : "알림 없음";
    return `<button type="button" class="chip ${e.provisional ? "prov" : ""}" data-ev="${e.id}" title="${label} · 시각과 알림 편집"><span>${label}</span><small>${esc(alarm)}</small></button>`;
  }).join("");
  return `<div class="dt panel g">
    <div class="dta day-tools">
      ${choices("dayModes","시간표 보기",school ? "교시" : o.range === "work" ? "07–18" : "07–21 야근",`
        ${ctx.canEdit ? `<button data-dr="school" aria-pressed="${school}">교시</button>` : ""}
        <button data-dr="work" aria-pressed="${!school && o.range==="work"}">07–18</button>
        <button data-dr="all" aria-pressed="${!school && o.range==="all"}">07–21 야근</button>`)}
      ${next ? `<span class="day-next">다음 <b>${hhmm(next.at)}</b> ${esc(next.title)} <span>${dur(next.at - nowM)} 후</span></span>` : ""}
      ${ctx.canEdit ? `<span class="slot-help" ${o.usedGrid ? "hidden" : ""}>${school ? "한 칸 5분 · 끌어서 일정 추가" : "빈칸 클릭 또는 드래그로 일정 추가"}</span>` : ""}
    </div>
    ${allDayItems || dups.length ? `<div class="dta all-day-items">${allDayItems}${dups.length ? `<button class="warnlink" data-checks>같은 일정 ${dups.length + 1}개 · 합치기</button>` : ""}</div>` : ""}
    ${outsideList ? `<div class="off-hours"><span>표 밖</span>${outsideList}</div>` : ""}
    ${school ? schoolTable(ctx,k,timed) : `<div class="dtgw"><div class="dhd"><span></span><span>:00</span><span>:10</span><span>:20</span><span>:30</span><span>:40</span><span>:50</span></div>
      <div class="dtg" data-dtg="${k}" data-s="${S}" data-e="${E}" data-w="${weights.join(",")}" data-crowd="${crowd}" style="--rows:${rows};--sum:${weights.reduce((a, b) => a + b, 0)};--tpl:${weights.map((w) => `${w}fr`).join(" ")}">${grid}<div class="dly" data-dtc aria-label="빈칸을 끌어 일정 추가 · 할 일을 끌어 놓아 작업 시간 지정 (5분 단위)">${h}</div></div></div>`}
  </div>`;
}

function stepRows(t: Task, n: number, open: boolean): string {
  if (!open) return "";
  const next = t.subs.findIndex((x) => !x.done);
  return `<div class="steps">${t.subs.map((x, j) => `<div class="step ${x.done ? "done" : ""} ${j === next ? "next" : ""}"><span class="n">${n}-${j + 1}</span><span class="ck ${x.done ? "on" : ""}" data-sub="${t.id}:${j}" role="checkbox" aria-checked="${x.done}" tabindex="0"></span><span class="s">${esc(x.title)}${x.ai ? '<span class="aisug" title="원문에 없던 단계 · AI가 제안">AI 제안</span>' : ""}<button class="subout" data-subout="${t.id}:${j}" title="따로 떼어 할 일 하나로">따로 떼기</button></span>${j === next ? '<span class="tag">다음</span>' : "<span></span>"}</div>`).join("")}<input class="subadd on" data-subadd="${t.id}" placeholder="+ 단계 추가" aria-label="${esc(t.title)} 단계 추가"></div>`;
}

export function starBtn(x: Entry): string {
  const v = x.star ?? 0;
  const hint = !v && x.starHint ? ` hint` : "";
  return `<button class="star s${v}${hint}" data-star="${x.id}" title="${v === 0 ? (x.starHint ? "AI 제안: 중요 · 누르면 ★" : "중요 표시(누를 때마다 ☆ → ★ → ★)") : v === 1 ? "중요 · 한 번 더 누르면 매우 중요" : "매우 중요 · 누르면 해제"}" aria-label="중요도 ${v}">${v === 0 && x.starHint ? "☆" : STAR[v]}</button>`;
}

export function taskList(ctx: Ctx, k: string, o: TodayOpts, fd: (k: string) => string): string {
  const off = ctx.s.settings.offWork;
  const { today, later, undated, done, num } = orderedTasks(ctx.s, k === ctx.today ? ctx.today : k, ctx.now);
  const all = [...today, ...later, ...undated];
  const count = (b: Bucket) => all.filter((t) => bucketOf(t, ctx.now, ctx.s) === b).length;
  const pass = (t: Task) => o.filter === "all" || bucketOf(t, ctx.now, ctx.s) === o.filter;
  const row = (t: Task) => {
    const n = num.get(t.id)!;
    const sd = t.subs.filter((x) => x.done).length;
    const open = !!ctx.open?.has(`subs:${t.id}`);
    // 작업 시간 already set for it (the first one still ahead).
    const work = liveEvents(ctx.s).filter((e) => e.workFor === t.id && e.start && `${e.date}T${e.end ?? e.start}` >= `${ctx.today}T${hhmm(ctx.nowM)}`).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))[0];
    const lv = urgency(t, ctx.now, ctx.s);
    const by = lv === 1 || lv === 2 ? startBy(t, ctx.s, fd, ctx.today) : "";
    const date = t.due === ctx.today ? "오늘" : t.due === ymd(addDays(ctx.now,1)) ? "내일" : fd(t.due);
    const deadline = t.noDue ? "" : `${date}${t.dueTime ? " " + t.dueTime : ""}까지`;
    const tip = t.noDue ? "기한 정하기" : `${fd(t.due)}${t.dueTime ? " " + t.dueTime : ""}까지 · 걸리는 시간 ${effortName(effortOf(t))}${by ? ` · ${by}` : ""} · 눌러서 기한 다시 정하기`;
    return `<div class="task ${ctx.sel?.has(t.id) ? "sel" : ""}" data-ev="${t.id}" data-task="${t.id}" data-num="${n}" tabindex="0" aria-label="${esc(t.title)} 열기" title="하루표에 끌어 놓으면 작업 시간 · ⌘+클릭으로 여러 개 고르기">
      <span class="no" data-num="${n}">${n}</span><span class="ck" data-tdone="${t.id}" role="checkbox" aria-checked="false" tabindex="0" aria-label="${esc(t.title)} 완료"></span>${starBtn(t)}
      <span class="tn ${t.star === 2 ? "s2b" : ""}">${esc(t.title)}${t.draft ? '<span class="dr">초안</span>' : ""}${t.wait ? `<span class="wait" title="먼저 있어야 할 일">기다림 · ${esc(t.wait)}</span>` : ""}${t.subs.length ? `<button class="pg" data-subs="${t.id}" aria-label="하위 단계 ${t.subs.length}개 중 ${sd}개 완료" aria-expanded="${open}">${sd}/${t.subs.length} ${open ? "▾" : "▸"}</button>` : `<button class="pg add" data-subs="${t.id}" title="단계 추가">+</button>`}</span>
      <span class="wk">${ctx.canEdit && deadline ? `<span class="task-deadline">${esc(deadline)}</span>` : ""}${!work && ctx.canEdit ? `<small class="task-effort" title="예상 소요 시간"><span>예상 </span>${effortName(effortOf(t))}</small>` : ""}${work ? `<span title="작업 시간 ${esc(`${fd(work.date)} ${work.start}–${work.end ?? ""}`)}">⏱ ${work.date === ctx.today ? "" : fd(work.date) + " "}${work.start}</span>` : ""}${t.links?.length ? `<button type="button" class="lk" data-links="${t.id}" title="링크·파일 열기" aria-label="링크·파일 열기">${ICON.link}</button>` : ""}</span><button class="rem R${lv} ${!t.noDue && t.due > ymd(addDays(ctx.now,1)) ? "far" : ""} ${t.noDue ? "none" : ""}" data-rem="${t.id}" aria-label="${esc(t.title)} · ${esc(tip)}" title="${esc(tip)}">${t.noDue ? "+ 기한" : t.due > ymd(addDays(ctx.now,1)) ? date : remainText(t, ctx.now, off)}</button></div>${stepRows(t, n, open)}`;
  };
  const chip = (key: TodayOpts["filter"], name: string, c: number) => `<button class="${o.filter === key ? "on" : ""}" data-tf="${key}" aria-pressed="${o.filter === key}">${name}${c ? `<b>${c}</b>` : ""}</button>`;
  const t1 = today.filter(pass);
  const t2 = later.filter(pass);
  const t3 = undated.filter(pass);
  const d = parseDay(k);
  const dateLabel = `${d.getMonth()+1}/${d.getDate()}(${DOW[d.getDay()]})`;
  const filteredOut = all.length > 0 && !t1.length && !t2.length && !t3.length;
  return `<div class="tl panel g">
    <div class="ph one"><b>할 일</b><div class="sum">${chip("all", "전체", all.length)}${chip("now", "지금 할 것", count("now"))}${choices("taskFilters","할 일 필터",o.filter==="urgent" ? "급함" : o.filter==="imp" ? "중요" : o.filter==="rest" ? "나머지" : "필터",`${chip("urgent", "급함", count("urgent"))}${chip("imp", "중요", count("imp"))}${chip("rest", "나머지", count("rest"))}`)}</div>${done.length ? `<button type="button" data-show-done aria-expanded="${!!ctx.open?.has("done")}">완료 ${done.length}</button>` : ""}</div>
    ${ctx.canEdit ? `<form class="task-entry"><input placeholder="＋ ${k === ctx.today ? "" : dateLabel + " "}할 일 추가 · Enter" autocomplete="off" aria-label="새 할 일" maxlength="160"><select data-task-due aria-label="새 할 일 기한" title="이 할 일의 기한">
      <option value="${k}">${k === ctx.today ? "오늘" : fd(k)}까지</option>
      ${k !== ctx.today ? `<option value="${ctx.today}">오늘까지</option>` : ""}
      ${[1, 7].map(days => ymd(addDays(parseDay(ctx.today), days))).filter(day => day !== k).map(day => `<option value="${day}">${day === ymd(addDays(parseDay(ctx.today), 1)) ? "내일" : fd(day)}까지</option>`).join("")}
      <option value="none">기한 없음</option>
    </select><button type="submit">추가</button></form>` : ""}
    ${all.length === 0 ? '<div class="none">남은 할 일이 없어요</div>' : ""}
    ${filteredOut ? `<div class="empty-tasks" role="status">이 조건에 맞는 할 일이 없어요<button data-tf="all">전체 ${all.length}개 보기</button></div>` : ""}
    ${t1.length ? `<div class="grp">${k === ctx.today ? "오늘 " : ""}${dateLabel}까지${ctx.canEdit && t1.some(t => t.due < ctx.today) ? '<button type="button" title="밀린 할 일 일괄 변경" class="late-pick" data-late>밀린 일 변경</button>' : ""}<span>${t1.length}</span></div>${t1.map(row).join("")}` : ""}
    ${t2.length ? `<div class="grp later">나중<span>${t2.length}</span></div><div class="laterl">${t2.map(row).join("")}</div>` : ""}
    ${t3.length ? `<div class="grp later">날짜 없는 할 일<span>${t3.length}</span></div><div class="laterl">${t3.map(row).join("")}</div>` : ""}
    ${(ctx.sel?.size ?? 0) >= 2 ? `<div class="mbar"><b>${ctx.sel!.size}개 고름</b><button data-selclear>취소</button><button data-bulk="edit">일괄 수정</button><button class="pri" data-mergeopen>하나로 묶기</button></div>` : (ctx.sel?.size ?? 0) === 1 ? '<div class="mbar hint">⌘+클릭으로 묶을 할 일을 더 고르세요<button data-selclear>취소</button></div>' : ""}
    ${done.length ? `<details class="fold" data-fold="done" ${ctx.open?.has("done") ? "open" : ""}><summary>완료 ${done.length}</summary>${ctx.open?.has("done") ? done.map((t) => `<div class="task done" data-ev="${t.id}"><span></span><span class="ck on" data-tdone="${t.id}" role="checkbox" aria-checked="true" tabindex="0"></span><span></span><span class="tn">${esc(t.title)}</span><span class="due"></span></div>`).join("") : ""}</details>` : ""}
  </div>`;
}

/** Text width at 12px (canvas when there is one; otherwise Hangul 1em, digits and Latin about .6em). */
let measure: CanvasRenderingContext2D | null | undefined;
function textW(s: string): number {
  if (measure === undefined) {
    try {
      measure = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
      if (measure) measure.font = '600 12px -apple-system, "Apple SD Gothic Neo", sans-serif';
    } catch {
      measure = null;
    }
  }
  if (measure) return measure.measureText(s).width;
  return [...s].reduce((n, c) => n + (/[ㄱ-힝]/.test(c) ? 12 : c === " " ? 3.5 : 7), 0);
}

/**
 * 다가오는 주요 일정 띠 (11-02 사용자 시안 10 「가. 계단」, 고침): today → 30 · 60 · 120 days on one line,
 * each entry at its day. A name goes on the bottom row; only when it would touch the one before it does
 * it go a row up (3 rows at most). A name is at most 6 letters (+…); with no room on any row the D-day
 * goes first, then letters (3 at least). Full name and date on hover.
 * `stars`: which ★ to show — 1 노랑만 · 2 빨강만 · "all" 둘 다 (and the periods without a ★).
 */
export type StarPick = 1 | 2 | "all";
export function upcomingBand(ctx: Ctx, k: string, fd: (k: string) => string, range: 30 | 60 | 120 = 60, W = 560, stars: StarPick = "all"): { html: string; shown: number; later: number } {
  const all = upcoming(ctx.s, k, fd).filter((u) => stars === "all" || u.star === stars);
  const items = all.filter((u) => u.days <= range).slice(0, UPCOMING_MAX);
  const later = all.length - items.length;
  const LH = 18;
  const px = (d: number) => (Math.min(d, range) / range) * W;
  const pct = (d: number) => `${((Math.min(d, range) / range) * 100).toFixed(3)}%`;
  // Names above the line (★ + 짧은 이름 or the first 6 letters); D-day and date under it (11-02 사용자).
  // Each goes on the lowest row where it does not touch the one before it (3 rows above, 2 under).
  type Placed = { u: Upcoming; lane: number; name: string; flip: boolean; under: number; hide?: boolean };
  const free = (r: [number, number][], [a, b]: [number, number]) => r.every(([p, q]) => b + 4 <= p || a >= q + 4);
  const above: [number, number][][] = [[], [], []];
  const below: [number, number][][] = [[], []];
  const placed: Placed[] = [];
  const md = (k: string) => `${+k.slice(5, 7)}/${+k.slice(8, 10)}`;
  for (const u of items) {
    const x = px(u.days);
    const star = u.star ? 14 : 0;
    const base = u.short?.trim() || u.title;
    let name = base.length > 6 ? `${base.slice(0, 6)}…` : base;
    const w = textW(name) + star + 10;
    const flip = x + w > W && x > W / 2;
    const span = (n: number): [number, number] => (flip ? [x - n, x] : [x, x + n]);
    let lane = above.findIndex((r) => free(r, span(w)));
    if (lane < 0) {
      // No row has room: the row with the most room, then fewer letters (3 at least).
      // A name already over this spot leaves no room in that row (11-04: they were counted as room, names piled up).
      const roomIn = (r: [number, number][]) => (r.some(([p, q]) => p - 4 < x && x < q + 4) ? 0 : flip ? x - Math.max(0, ...r.filter(([, q]) => q <= x).map(([, q]) => q + 6)) : Math.min(W, ...r.filter(([p]) => p >= x).map(([p]) => p - 6)) - x);
      lane = [0, 1, 2].reduce((best, l) => (roomIn(above[l]) > roomIn(above[best]) ? l : best), 0);
      const room = roomIn(above[lane]);
      while (name.replace("…", "").length > 3 && textW(name) + star + 10 > room) name = `${name.replace("…", "").slice(0, -1)}…`;
      // Still no room even with 3 letters: the name hides; it goes into a 「+n」 with its neighbours (11-04).
      if (textW(name) + star + 10 > room) {
        placed.push({ u, lane: 0, name, flip, under: -1, hide: true });
        continue;
      }
    }
    above[lane].push(span(textW(name) + star + 10));
    const uw = textW(`D-${u.days} ${md(u.date)}`) * 0.85 + 6;
    const us: [number, number] = [x - uw / 2, x + uw / 2];
    // D-day under the line only where it fits (else on hover, as the hidden names).
    const under = below.findIndex((r) => free(r, us));
    if (under >= 0) below[under].push(us);
    placed.push({ u, lane, name, flip, under });
  }
  // Hidden names close together: one 「+n」 on the lowest row with room (its hover lists them).
  const groups: Placed[][] = [];
  for (const p of placed.filter((q) => q.hide)) {
    const g = groups[groups.length - 1];
    if (g && px(p.u.days) - px(g[0].u.days) < 40) g.push(p);
    else groups.push([p]);
  }
  const plus = groups.map((g) => {
    const w = textW(`+${g.length}`) + 12;
    // Right after the name already there, on the row that frees up first (never on top of a name).
    const at = (r: [number, number][]) => Math.max(px(g[0].u.days), ...r.filter(([p]) => p <= px(g[0].u.days) + w).map(([, q]) => q + 6));
    const lane = [0, 1, 2].reduce((best, l) => (at(above[l]) < at(above[best]) ? l : best), 0);
    const x = Math.min(at(above[lane]), W - w);
    above[lane].push([x, x + w]);
    return { g, x, lane };
  });
  const lanes = Math.max(1, ...placed.filter((p) => !p.hide).map((p) => p.lane + 1), ...plus.map((p) => p.lane + 1));
  const unders = Math.max(1, ...placed.map((p) => p.under + 1));
  const axY = lanes * LH + 8;
  // 「오늘」 on the line's start (under it are the D-days).
  let h = `<div class="bax" style="top:${axY}px"></div><span class="btk m td" style="left:0;top:${axY - 7}px">오늘</span>`;
  const t0 = parseDay(k);
  // Months sit on the line itself (the space under it is the D-days').
  for (let d = 1; d < range; d++) {
    const dt = addDays(t0, d);
    if (dt.getDate() === 1 && px(d) > 24 && px(d) < W - 24) h += `<span class="btk m" style="left:${pct(d)};top:${axY - 7}px">${dt.getMonth() + 1}월</span>`;
  }
  for (const { u, lane, name, flip, under, hide } of placed) {
    const tip = esc(`${u.title} · ${u.when} · D-${u.days}`);
    h += u.endDays !== undefined && u.endDays > u.days
      ? `<i class="bpr" data-ev="${u.id}" title="${tip}" style="left:${pct(u.days)};width:max(5px, ${(((Math.min(u.endDays, range) - u.days) / range) * 100).toFixed(3)}%);top:${axY}px"></i>`
      : `<i class="bdot" data-ev="${u.id}" title="${tip}" style="left:${pct(u.days)};top:${axY}px"></i>`;
    if (hide) continue;
    const top = (lanes - 1 - lane) * LH;
    h += `<i class="bstem" style="left:${pct(u.days)};top:${top + LH}px;height:${axY - top - LH}px"></i>`;
    h += `<span class="blb ${flip ? "fl" : ""}" data-ev="${u.id}" title="${tip}" style="${flip ? `right:${(100 - (px(u.days) / W) * 100).toFixed(3)}%` : `left:${pct(u.days)}`};top:${top}px">${u.star ? `<span class="star s${u.star}">★</span>` : ""}<b>${esc(name)}</b></span>`;
    if (under >= 0) h += `<span class="bdd ${u.days <= 7 ? "soon" : ""}" data-ev="${u.id}" title="${tip}" style="left:${pct(u.days)};top:${axY + 6 + under * 14}px"><b>D-${u.days}</b> ${md(u.date)}</span>`;
  }
  for (const { g, x, lane } of plus) {
    const top = (lanes - 1 - lane) * LH;
    const tip = esc(g.map((p) => `${p.u.star ? "★ " : ""}${p.u.title} · D-${p.u.days} ${md(p.u.date)}`).join("\n"));
    h += `<span class="blb bplus" data-ev="${g[0].u.id}" title="${tip}" style="left:${((x / W) * 100).toFixed(3)}%;top:${top}px"><b>+${g.length}</b></span>`;
  }
  return { html: `<div class="band" style="height:${axY + 8 + unders * 14 + 6}px">${h}</div>`, shown: items.length, later };

}

export function rightStack(ctx: Ctx, k: string, fd: (k: string) => string, o?: Pick<TodayOpts, "upRange" | "bandW" | "upStars">): string {
  const range = o?.upRange ?? 60;
  const stars = o?.upStars ?? "all";
  // D-day from the real today, whatever day is shown (11-02: 11/7을 보면 11/8이 D-1로 나오던 것).
  const b = upcomingBand(ctx, ctx.today ?? k, fd, range, o?.bandW ?? 560, stars);
  const pick = (v: StarPick, label: string) => `<button data-upstars="${v}" aria-pressed="${v===stars}">${label}</button>`;
  return `<div class="rstack">
    <div class="panel g ups ${b.shown ? "" : "empty"}"><div class="ph"><b>다가오는 주요 일정</b>${b.later ? `<button class="ulater" data-uprange="120">그 뒤 ${b.later}개</button>` : ""}
      ${choices("upStars","중요도",stars===1 ? "중요" : stars===2 ? "매우 중요" : "전체",pick("all","전체")+pick(1,"중요")+pick(2,"매우 중요"))}
      ${choices("upDays","조회 기간",range+"일",[30,60,120].map(days=>`<button data-uprange="${days}" aria-pressed="${days===range}">${days}일</button>`).join(""))}</div>
      ${b.shown ? b.html : `<div class="none">표시할 일정이 없어요</div>`}</div>
  </div>`;
}

export function todayView(ctx: Ctx, o: TodayOpts, fd: (k: string) => string, checks: string): string {
  const k = ymd(ctx.cur);
  const { num } = orderedTasks(ctx.s, k === ctx.today ? ctx.today : k, ctx.now);
  return `<div class="tdv">
    ${checks}
    <div class="tgrid${num.size <= 3 ? " few-tasks" : ""}">${dayTable(ctx, k, o, num, fd)}${taskList(ctx, k, o, fd)}${rightStack(ctx, k, fd, o)}</div>
  </div>`;
}

/** 우선순위 (2×2): ① 지금 할 것 ② 계획할 것 ③ 빨리 처리할 것 ④ 나중에; drag between them. */
export function priorityView(ctx: Ctx, fd: (k: string) => string): string {
  const off = ctx.s.settings.offWork;
  const { today, later, undated } = orderedTasks(ctx.s, ctx.today, ctx.now);
  const open = [...today, ...later, ...undated];
  const q: [Bucket, string, string][] = [["now", "① 지금 할 것", "중요 · 급함"], ["imp", "② 계획할 것", "중요 · 여유"], ["urgent", "③ 빨리 처리할 것", "보통 · 급함"], ["rest", "④ 나중에", "보통 · 여유"]];
  const item = (t: Task) => `<div class="mq" draggable="true" data-task="${t.id}" data-ev="${t.id}">${starBtn(t)}<span class="tn ${t.star === 2 ? "s2b" : ""}">${esc(t.title)}</span><span class="due ${isUrgent(t, ctx.now, ctx.s) ? "urg" : ""}">${dueText(t, ctx.now, ctx.today, fd, off)}</span>${t.noDue ? "" : `<span class="rem prem R${urgency(t, ctx.now, ctx.s)}">${remainText(t, ctx.now, off)}</span>`}</div>`;
  const quad = ([k, n, d]: [Bucket, string, string]) => {
    const rows = open.filter((t) => bucketOf(t, ctx.now, ctx.s) === k);
    return `<div class="panel g quad" data-quad="${k}"><h4>${n}<span>${d} · ${rows.length}</span></h4>${rows.map(item).join("") || '<div class="none">없음</div>'}</div>`;
  };
  return `<div class="matrix"><span></span><div class="mh">급함 · 걸리는 시간에 비해 빠듯함 (자동)</div><div class="mh">여유</div>
    <div class="mr">중요<br><span class="s1">★</span> <span class="s2">★</span></div>${quad(q[0])}${quad(q[1])}
    <div class="mr">보통<br><span class="s0">☆</span></div>${quad(q[2])}${quad(q[3])}</div>`;
}


/* ---------- 휴대폰 「오늘」 (시안 가, 2026-10-27): 지금·다음 → 할 일 → 오늘 일정 → 주요 일정, 하루표는 펼쳐서 ---------- */

/** The next appointment or deadline after now (a week ahead at most). Also the widget's 「다음」. */
export function nextUp(s: CalendarState, now: Date): { at: Date; label: string; title: string; id: string } | null {
  const list: { at: Date; title: string; id: string }[] = [];
  for (const e of liveEvents(s)) if (e.start && !e.workFor) list.push({ at: new Date(`${e.date}T${e.start}`), title: e.title, id: e.id });
  for (const x of liveTasks(s)) if (!x.done && !x.noDue && x.dueTime) list.push({ at: new Date(`${x.due}T${x.dueTime}`), title: x.title, id: x.id });
  const n = list.filter((x) => x.at > now && x.at.getTime() - now.getTime() < 7 * 864e5).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  if (!n) return null;
  const k = ymd(n.at);
  const hm = `${String(n.at.getHours()).padStart(2, "0")}:${String(n.at.getMinutes()).padStart(2, "0")}`;
  const d = parseDay(k);
  return { ...n, label: k === ymd(now) ? hm : k === ymd(addDays(now, 1)) ? `내일 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}` };
}

/** 「20분 뒤」 「12시간 뒤」 「2일 뒤」 */
export function untilText(now: Date, at: Date): string {
  const m = Math.round((at.getTime() - now.getTime()) / 60000);
  return m >= 1440 ? `${Math.floor(m / 1440)}일 뒤` : m >= 60 ? `${Math.floor(m / 60)}시간 뒤` : `${Math.max(1, m)}분 뒤`;
}

export function phoneToday(ctx: Ctx, o: TodayOpts, fd: (k: string) => string): string {
  const k = ymd(ctx.cur);
  const isToday = k === ctx.today;
  const off = ctx.s.settings.offWork;
  const p2 = (n: number) => String(n).padStart(2, "0");
  const nx = isToday ? nextUp(ctx.s, ctx.now) : null;
  const ord0 = orderedTasks(ctx.s, k, ctx.now);
  // Phone: 날짜 없음 sits at the end of the folded 「나중」 list.
  const ord = { ...ord0, later: [...ord0.later, ...ord0.undated] };
  const open = (key: string) => !!ctx.open?.has(key);
  // 11-04 시안 18: 둥근 체크 · 제목 아래 기한과 단계 · 오른쪽은 Mac과 같은 남은 시간 칸.
  const trow = (t: Task) => {
    const lv = urgency(t, ctx.now, ctx.s);
    const when = t.noDue ? "날짜 없음" : `${t.due === ctx.today ? "오늘" : fd(t.due)}${t.dueTime ? ` ${t.dueTime}` : ""}까지`;
    const sub = [when, t.subs.length ? `단계 ${t.subs.filter((x) => x.done).length}/${t.subs.length}` : "", t.wait ? `기다림 · ${esc(t.wait)}` : ""].filter(Boolean).join(" · ");
    return `<div class="prow ptask" data-ev="${t.id}"><span class="ck" data-tdone="${t.id}" role="checkbox" aria-checked="false" tabindex="0" aria-label="${esc(t.title)} 완료"></span><span class="tn"><b>${t.star ? `<span class="star s${t.star}">★</span> ` : ""}${esc(t.title)}</b><small>${sub}</small></span>${t.noDue ? "" : `<span class="rem R${lv}">${remainText(t, ctx.now, off)}</span>`}</div>`;
  };
  // Today's appointments and 루틴 in time order (routines tap to check).
  const hm = `${p2(ctx.now.getHours())}:${p2(ctx.now.getMinutes())}`;
  // The same title at the same time twice (a duplicate) shows once with ×2.
  const seen = new Map<string, { e: CalEvent; n: number }>();
  for (const e of eventsOn(ctx.s, k).filter((x) => !x.workFor).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""))) {
    const key = `${e.title}|${e.start ?? ""}|${e.end ?? ""}`;
    const v = seen.get(key);
    if (v) v.n++;
    else seen.set(key, { e, n: 1 });
  }
  const evs = [...seen.values()].map((x) => x.e);
  const times = (e: CalEvent) => seen.get(`${e.title}|${e.start ?? ""}|${e.end ?? ""}`)!.n;
  const rts = ctx.s.routines.filter((r) => routineOn(r, k));
  // 세로 시간 줄: 학교·외부·개인 점, 지난 일은 옅게, 오늘이면 지금 시각 선.
  const items = [
    ...evs.map((e) => ({ at: e.start ?? "", html: `<div class="prow pev ${isToday && (e.end ? e.end <= hm : !!e.start && e.start < hm) ? "past" : ""} ${e.provisional ? "prov" : ""}" data-ev="${e.id}"><span class="tm">${e.start ?? "종일"}</span><i class="pdot k-${e.area}"></i><span class="tn">${e.star ? `<span class="star s${e.star}">★</span> ` : ""}${esc(e.title)}${times(e) > 1 ? ` <i class="x">×${times(e)}</i>` : ""}${e.provisional ? '<span class="ga">가</span>' : ""}</span><span class="x">${e.end && e.start ? `~${e.end}` : ""}</span></div>` })),
    ...rts.map((r) => ({ at: r.at, html: `<div class="prow pev rt ${r.done.includes(k) ? "past" : ""}"><span class="tm">${r.at}</span><i class="pdot k-rt"></i><span class="tn"><button class="rtb" data-rt="${r.id}" tabindex="0" role="checkbox" aria-label="${esc(r.title)} 루틴 완료" aria-checked="${r.done.includes(k)}">${esc(r.title)}${r.done.includes(k) ? " ✓" : ""}</button></span><span class="x">루틴</span></div>` })),
    ...(isToday ? [{ at: hm, html: `<div class="pnowline"><span>${hm}</span></div>` }] : [])
].sort((a, b) => a.at.localeCompare(b.at));
  const ups = upcoming(ctx.s, k, fd).slice(0, 4);
  // 상자는 「지금」 하나, 나머지는 줄과 여백으로 (11-04 시안 18).
  const sec = (title: string, count: string, body: string) => `<section class="psec"><div class="psh"><b>${title}</b>${count ? `<span>${count}</span>` : ""}</div>${body}</section>`;
  return `<div class="phv">
    ${isToday ? `<section class="pnow"><span class="clk">${hm}</span><span class="l">${nx ? `다음 · ${untilText(ctx.now, nx.at)}` : "일주일 안에 정해진 것 없음"}</span>${nx ? `<b class="pnt" data-ev="${nx.id}">${nx.label} ${esc(nx.title)}</b>` : ""}</section>` : ""}
    ${sec("할 일", `${ord.today.length + ord.later.length}개 남음`, `${ord.today.map(trow).join("") || '<div class="none">오늘 할 일 없음</div>'}
      ${ord.later.length || ord.done.length ? `<button class="pmore" data-fold="phlater" aria-expanded="${open("phlater")}">나중 ${ord.later.length}${ord.done.length ? ` · 완료 ${ord.done.length}` : ""} ${open("phlater") ? "‹" : "›"}</button>` : ""}
      ${open("phlater") ? `<div class="plater">${ord.later.map(trow).join("")}</div>` : ""}`)}
    ${sec(isToday ? "오늘 일정" : `${fd(k)} 일정`, String(evs.length), `<div class="ptl">${items.map((x) => x.html).join("") || '<div class="none">일정 없음</div>'}</div>
      <button class="pmore" data-fold="phtable" aria-expanded="${open("phtable")}">하루표로 보기 ${open("phtable") ? "‹" : "›"}</button>`)}
    ${open("phtable") ? `<div class="tdv phtable">${dayTable(ctx, k, o, ord.num, fd)}</div>` : ""}
    ${ups.length ? sec("다가오는 주요 일정", "", `<div class="pups">${ups.map((u) => `<div class="pup ${ctx.s.events.find((e) => e.id === u.id)?.provisional ? "prov" : ""}" data-ev="${u.id}"><b>${u.star ? `<i class="s${u.star}">★</i>` : ""}D-${u.days}</b><span>${esc(u.short?.trim() || u.title)}</span></div>`).join("")}</div>`) : ""}
  </div>`;
}
