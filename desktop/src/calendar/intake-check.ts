import { fromStamp, stamp, ymd } from "./dates";
import { dayOf, type Timed } from "./edit-operations";

/** Only individual calendar dates. A range is not two separate appointments. */
export function requestedDays(text: string, now: Date): string[] {
  if (/(?:\d일|\d[./-]\d{1,2}|\b\d{4})\s*(?:부터|[~～–])\s*\d/.test(text)) return [];
  const found = new Set<string>();
  let year = now.getFullYear(), month = 0;
  const compact = (text.match(/(?:^|\s)(?:0[1-9]|1[012])(?:0[1-9]|[12]\d|3[01])(?=\s|,|$)/g) ?? []).length > 1;
  const re = /(?<!\d)(?:(20\d\d|\d\d)\s*년\s*)?(?:(\d{1,2})\s*월\s*(\d{1,2})\s*일|(?:(20\d\d)[./-])?(\d{1,2})[/.-](\d{1,2})(?!\d)|(\d{1,2})일(?!\s*전)|(\d{2})(\d{2})(?=\s|,|$))/g;
  for (const m of text.matchAll(re)) {
    if (m[8] && (!compact || !/^\s*[(가-힣a-zA-Z]/.test(text.slice(m.index! + m[0].length)) ||
        /^\s*(?:에|분|시|알[람림]|부터|까지|시작|종료|전)/.test(text.slice(m.index! + m[0].length)))) continue;
    const mo = Number(m[2] || m[5] || m[8] || month);
    const d = Number(m[3] || m[6] || m[7] || m[9]);
    if (!mo || mo > 12 || !d || d > 31) continue;
    const explicit = m[1] || m[4];
    let y = year;
    if (explicit) y = Number(explicit) + (explicit.length === 2 ? 2000 : 0);
    else if ((month || now.getMonth()+1) >= 11 && mo <= 2) y++;
    const date = new Date(y,mo-1,d);
    if (date.getMonth()+1 !== mo) continue;
    found.add(ymd(date));
    month = mo;
    year = y;
  }
  return [...found];
}

export function explicitAlarm(text: string): string | undefined {
  const m = /(?<!\d)(오전|오후)?\s*([01]?\d|2[0-3])(?:\s*시\s*|:|(?=\d\d))([0-5]\d)\s*분?\s*에?\s*알[람림]/.exec(text);
  if (!m) return;
  const hour = m[1] ? Number(m[2]) % 12 + (m[1] === "오후" ? 12 : 0) : Number(m[2]);
  return String(hour).padStart(2,"0") + ":" + m[3];
}

export function alarmSummary(x: Timed, lead?: number, at?: string): string {
  const day = dayOf(x);
  const time = x.kind === "event" ? x.start : x.dueTime;
  const alarms = x.reminders.map(t => t.startsWith(day+"T") ? t.slice(11) : t.slice(5).replace("T"," ")).join(", ");
  if (at && !x.reminders.includes(`${day}T${at}`)) return `알림 ${alarms || "없음"} · ${at} 확인 필요`;
  if (lead !== undefined && time) {
    const expected = stamp(new Date(fromStamp(`${day}T${time}`).getTime() - lead*60000));
    if (!x.reminders.includes(expected)) return `알림 ${alarms || "없음"} · ${lead}분 전 확인 필요`;
  }
  return alarms ? "알림 " + alarms : lead !== undefined ? "알림 없음 · 확인 필요" : "알림 없음";
}
