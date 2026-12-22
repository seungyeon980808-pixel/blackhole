import { hm, mins, ymd } from "../dates";
import type { CalEvent, Task } from "../model";
import { eventsOn } from "../store";
import { esc, type Ctx } from "./common";
import { dueText, dur, orderedTasks } from "./today";

/** A projection of the selected day. Keep simultaneous appointments together. */
export function focusView(c: Ctx, fd: (day: string) => string): string {
  const day = ymd(c.cur);
  const live = day === c.today;
  const events = eventsOn(c.s, day).filter(e => {
    if (!e.workFor) return true;
    const task = c.s.tasks.find(t => t.id === e.workFor);
    return !task?.done && !task?.gone && !(e.workSub != null && task?.subs[e.workSub]?.done);
  });
  const start = (e: CalEvent) => mins(e.start!);
  const end = (e: CalEvent) => e.end ? mins(e.end) : Math.min(1440, start(e) + c.s.settings.eventMinutes);
  const timed = events.filter(e => e.start).sort((a,b) => start(a) - start(b));
  const allDay = events.filter(e => !e.start);
  const now = live ? c.nowM : timed.length ? start(timed[0]) : -1;
  const current = timed.filter(e => live ? start(e) <= now && now < end(e) : start(e) === now);
  const later = timed.filter(e => start(e) > now);
  const next = later.length ? later.filter(e => start(e) === start(later[0])) : [];
  const tasks = orderedTasks(c.s, day, c.now).today;
  const title = (x: CalEvent | Task) => `<span class="focus-title">${esc(x.title)}</span>`;
  const item = (x: CalEvent | Task, body: string) =>
    `<button type="button" class="focus-item" data-ev="${esc(x.id)}" title="상세 편집 · 더블클릭 또는 F2로 제목 수정">${body}</button>`;
  const appointment = (e: CalEvent, active: boolean) => {
    const a = start(e), b = end(e);
    const timing = e.end ? `${e.start}–${e.end}` : e.start!;
    const countdown = !live || (active && !e.end) ? "" :
      active ? ` · ${dur(b-now)} 남음` : ` · ${dur(a-now)} 후`;
    const progress = active && live && e.end ? `<span class="focus-track"><span style="width:${100*(now-a)/(b-a)}%"></span></span>` : "";
    return item(e, `${title(e)}<small>${e.provisional ? "미확정 · " : ""}${esc(timing)}${countdown}</small>${progress}`);
  };
  const task = (t: Task) => `<div class="focus-task">
    <button type="button" class="focus-done" data-tdone="${esc(t.id)}" aria-label="${esc(t.title)} 완료" title="완료">✓</button>
    ${item(t, `${title(t)}<small>${t.star ? "★ " : ""}${esc(dueText(t,c.now,c.today,fd,c.s.settings.offWork))}</small>`)}
  </div>`;
  const leadWithAllDay = !current.length && !next.length && allDay.length > 0;
  const untimed = allDay.map(e => item(e, (e.provisional ? "미확정 · " : "") + title(e))).join("");
  const heading = live ? `지금 · ${hm(now)}` : timed.length ? "첫 일정" : "일정";
  const empty = !live ? "시간이 정해진 일정이 없어요" : next.length ? `${dur(start(next[0])-now)} 동안 비어 있어요` : "남은 일정이 없어요";
  return `<div class="focus-view"><section class="focus-page g" aria-label="하루 집중 모드">
    <header><strong>하루 집중 모드</strong><button class="focus-toggle" data-focus-day>하루표로 돌아가기 <kbd>Esc</kbd></button></header>
    <div class="focus-columns"><div>
      <section class="focus-current"><h3>${leadWithAllDay ? "종일 일정" : heading}</h3>
        ${leadWithAllDay ? untimed : current.map(e => appointment(e,true)).join("") || `<p>${empty}</p>`}
      </section>
      ${next.length ? `<section><h3>다음 일정</h3>${next.map(e => appointment(e,false)).join("")}</section>` : ""}
      ${!leadWithAllDay && untimed ? `<section><h3>종일</h3>${untimed}</section>` : ""}
    </div>
    <section><h3>${live ? "오늘" : esc(fd(day))}까지 남은 할 일 · ${tasks.length}</h3>
      ${tasks.slice(0,3).map(task).join("") || "<p>마감할 일이 없어요</p>"}
      ${tasks.length > 3 ? `<details><summary>할 일 ${tasks.length-3}개 더 보기</summary>${tasks.slice(3).map(task).join("")}</details>` : ""}
    </section></div>
  </section></div>`;
}
