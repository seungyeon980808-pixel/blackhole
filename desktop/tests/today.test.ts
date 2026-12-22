/** 오늘(일) 화면 (2026-10-27): shared numbers, 6-hour urgency, stars, 루틴, moving days, work blocks, work/all range. */
import { afterEach, describe, expect, it } from "vitest";
import sample from "./fixtures/proposal-sample.json";
import { mountBlackhole, type BlackholeApp } from "../src/calendar/app";
import type { BlackholeAdapter } from "../src/calendar/adapter";
import { memoryAdapter } from "../src/calendar/memory-adapter";
import { emptyState, sharedFrom, type CalendarState, type Routine } from "../src/calendar/model";
import { schoolSlots, isUrgent, orderedTasks, routineOn, rowBox, streak, urgency } from "../src/calendar/views/today";

const NOW = new Date(2026, 9, 27, 10, 40); // 화요일
let app: BlackholeApp | null = null;
afterEach(() => {
  app?.destroy();
  app = null;
  localStorage.clear();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const b = { area: "school" as const, source: "데스크톱", createdAt: "2026-10-01T08:00" };
function base(): CalendarState {
  const s = emptyState();
  s.events.push({ ...b, id: "e1", kind: "event", title: "대의원회", date: "2026-10-27", start: "13:40", end: "14:30", provisional: false, reminders: ["2026-10-27T13:30"] });
  s.tasks.push({ ...b, id: "t1", kind: "task", title: "출석부 정리", due: "2026-10-27", dueTime: "10:30", done: false, reminders: [], subs: [] });
  s.tasks.push({ ...b, id: "t2", kind: "task", title: "출제 원안 제출", due: "2026-10-27", dueTime: "15:00", done: false, reminders: [], subs: [], star: 2 });
  s.tasks.push({ ...b, id: "t3", kind: "task", title: "가정통신문", due: "2026-10-27", dueTime: "18:00", done: false, reminders: [], subs: [], star: 1 });
  s.tasks.push({ ...b, id: "t4", kind: "task", title: "도서 반납", due: "2026-11-01", dueTime: null, done: false, reminders: [], subs: [] });
  return s;
}

async function mount(st: CalendarState, extra: Partial<BlackholeAdapter> = {}): Promise<HTMLElement> {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.querySelector<HTMLElement>("#app")!;
  app = await mountBlackhole(root, { ...memoryAdapter(), origin: "데스크톱", load: async () => st, aiSkipped: () => undefined, ...extra }, { now: () => new Date(NOW), seed: false });
  app.setView("day", "2026-10-27");
  return root;
}

describe("일 보기 다듬기 (12-22)", () => {
  it("끌어 바꾼 순서는 지키되 급한 일은 늘 위에, 「나중」은 끈 순서대로", () => {
    const s = base();
    const t = (id: string, due: string, manualRank?: number) => ({ ...b, id, kind: "task" as const, title: id, due, dueTime: null, done: false, reminders: [], subs: [], effort: 10, manualRank });
    s.tasks = [t("뒤", "2026-10-27", 1), t("앞", "2026-10-27", 0), t("밀림", "2026-10-26"), t("새것", "2026-10-27"), t("나중2", "2026-11-20", 1), t("나중1", "2026-11-25", 0)];
    const o = orderedTasks(s, "2026-10-27", NOW);
    expect(o.today.map((x) => x.id)).toEqual(["밀림", "앞", "뒤", "새것"]);
    expect(o.later.map((x) => x.id)).toEqual(["나중1", "나중2"]);
  });

  it("줄마다의 높이: 합은 100%, 겹친 줄만 높고 겹치지 않는 상자는 줄 전체를 씀", async () => {
    const w = [0.76, 1, 1.76];
    expect(rowBox(w, 0).top).toBe(0);
    expect(rowBox(w, 2).top + rowBox(w, 2).height).toBeCloseTo(100);
    const s = base(); // 대의원회 13:40–14:30
    s.events.push({ ...b, id: "e2", kind: "event", title: "교과협의회", date: "2026-10-27", start: "14:15", end: "15:00", provisional: false, reminders: [] });
    const root = await mount(s);
    const got = root.querySelector<HTMLElement>(".dtg")!.dataset.w!.split(",").map(Number);
    expect(got[14 - 7]).toBeGreaterThan(got[13 - 7]);
    expect(got[17 - 7]).toBeLessThan(1);
    const [at13, at14] = [...root.querySelectorAll<HTMLElement>('.dtg [data-evbox="e1"]')].map((x) => parseFloat(/height:calc\(([\d.]+)%/.exec(x.getAttribute("style")!)![1]));
    expect(at13).toBeCloseTo(rowBox(got, 13 - 7).height);
    expect(at14).toBeCloseTo(rowBox(got, 14 - 7).height / 2);
  });

  it("표가 넉넉하면 모든 시간이 같은 높이, 낮은 창에서만 겹친 줄을 높임", async () => {
    const s = base();
    s.events.push({ ...b, id: "e2", kind: "event", title: "교과협의회", date: "2026-10-27", start: "14:15", end: "15:00", provisional: false, reminders: [] });
    let tall = 800;
    const own = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get() { return (this as Element).matches(".dtgw") ? tall : 0; } });
    try {
      const root = await mount(s);
      const w = () => new Set(root.querySelector<HTMLElement>(".dtg")!.dataset.w!.split(",")).size;
      expect(w()).toBe(1);
      tall = 380;
      app!.setView("day", "2026-10-27");
      expect(w()).toBeGreaterThan(1);
    } finally {
      Object.defineProperty(Element.prototype, "clientHeight", own);
    }
  });

  it("다음은 하루표 머리 한 곳, 할 일 마감도 셈; 맨 위 줄은 다른 날을 볼 때만", async () => {
    const root = await mount(base());
    expect(root.querySelector(".day-next")!.textContent).toBe("다음 13:40 대의원회 3시간 후");
    expect(root.querySelector("#bhNowLine")!.textContent).toBe("");
    expect(root.querySelectorAll(".ev-count").length).toBe(0);
    app!.setView("day", "2026-10-28");
    expect(root.querySelector(".day-next")).toBeNull();
    expect(root.querySelector("#bhNowLine")!.textContent).toContain("다음 13:40 대의원회");
    const s = base();
    s.events = [];
    expect((await mount(s)).querySelector(".day-next")!.textContent).toContain("15:00 출제 원안 제출 마감");
  });

  it("설정이 열려 있으면 뒤쪽 할 일의 설명 풍선이 안 뜸", async () => {
    const root = await mount(base());
    const wait = () => new Promise((r) => setTimeout(r, 190));
    await wait(); // the first draw is followed by one more
    const over = () => root.querySelector('.tl [data-task="t1"] .tn')!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    over();
    await wait();
    expect(root.querySelector<HTMLElement>("#bhTip")!.hidden).toBe(false);
    root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    root.querySelector<HTMLButtonElement>("[data-school-settings]")!.click();
    over();
    await wait();
    expect(root.querySelector<HTMLElement>("#bhTip")!.hidden).toBe(true);
  });
});

describe("order and numbers", () => {
  it("급함 = 걸리는 시간 대비 남은 근무 시간 (11-02) → star → earliest; 「나중」 after; deadlines are the 「남은 시간」 word, not marks on the table", async () => {
    const s = base();
    expect(urgency(s.tasks[0], NOW, s)).toBe(3); // 10분 지남
    expect(isUrgent(s.tasks[1], NOW, s)).toBe(false); // 제출 = 10분, 4시간 20분 남음
    expect(urgency(s.tasks[2], NOW, s)).toBe(0);
    // 하루 걸리는 출제, 내일 퇴근 때까지 (근무 시간 약 13시간 40분 < 하루 × 2): 급함.
    expect(urgency({ ...s.tasks[1], title: "기말 문제 출제", due: "2026-10-28", dueTime: null }, NOW, s)).toBe(2);
    const o = orderedTasks(s, "2026-10-27", NOW);
    expect(o.today.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(o.later.map((t) => t.id)).toEqual(["t4"]);
    const root = await mount(s);
    const list = [...root.querySelectorAll<HTMLElement>(".tl .task")].map((x) => `${x.dataset.num}:${x.dataset.task}`);
    expect(list).toEqual(["1:t1", "2:t2", "3:t3", "4:t4"]);
    const rem = (id: string) => root.querySelector<HTMLElement>(`.tl .task[data-ev="${id}"] .rem`)!;
    expect([rem("t1").textContent, rem("t1").classList.contains("R3")]).toEqual(["+10분", true]);
    expect(rem("t2").textContent).toBe("4시간");
    expect(rem("t4").textContent).toContain("11/1");
    expect(root.querySelector('.dtg [data-ev="t2"]')).toBeNull();
  });

  it("filter chips: 급함 shows only the urgent ones", async () => {
    const s = base();
    s.tasks[1].effort = 180; // 3시간 걸리는데 4시간 20분 남음: 급함
    const root = await mount(s);
    root.querySelector<HTMLButtonElement>('[data-tf="urgent"]')!.click();
    expect([...root.querySelectorAll<HTMLElement>(".tl .task")].map((x) => x.dataset.task)).toEqual(["t1"]); // t2 is starred → 지금 할 것
    root.querySelector<HTMLButtonElement>('[data-tf="now"]')!.click();
    expect([...root.querySelectorAll<HTMLElement>(".tl .task")].map((x) => x.dataset.task)).toEqual(["t2"]);
  });
});

describe("stars", () => {
  it("☆ → yellow ★ → red ★ → ☆; the AI only suggests (starHint), never sets", async () => {
    const s = base();
    s.tasks[3].starHint = 1;
    const root = await mount(s);
    const click = () => root.querySelector<HTMLButtonElement>('[data-star="t4"]')!.click();
    expect(root.querySelector('[data-star="t4"]')!.classList.contains("hint")).toBe(true);
    expect(app!.state.tasks[3].star ?? 0).toBe(0);
    click();
    await Promise.resolve();
    expect(app!.state.tasks[3].star).toBe(1);
    click();
    await Promise.resolve();
    expect(app!.state.tasks[3].star).toBe(2);
    click();
    await Promise.resolve();
    expect(app!.state.tasks[3].star ?? 0).toBe(0);
  });

  it("stars and hints stay off the phone copy (달력.json unchanged)", () => {
    const s = base();
    s.tasks[3].starHint = 1;
    const out = JSON.stringify(sharedFrom(s, "2026-10-27T10:40"));
    expect(out).not.toContain('"star"');
    expect(out).not.toContain("starHint");
  });
});

describe("루틴", () => {
  const r = (repeat: Routine["repeat"], done: string[]): Routine => ({ id: "r1", title: "메일 확인", at: "08:20", repeat, done, createdAt: "2026-10-01T08:00" });

  it("repeats daily / weekdays / chosen days; the streak skips days it does not repeat on", () => {
    expect(routineOn(r("weekdays", []), "2026-10-25")).toBe(false); // 일
    expect(routineOn(r("weekdays", []), "2026-10-26")).toBe(true);
    expect(routineOn(r([1, 3, 5], []), "2026-10-27")).toBe(false); // 화
    // 평일: 금(23) 월(26) 화(27) done → 3, the weekend in between does not break it.
    expect(streak(r("weekdays", ["2026-10-23", "2026-10-26", "2026-10-27"]), "2026-10-27")).toBe(3);
    // Not checked yet today: counts up to yesterday.
    expect(streak(r("daily", ["2026-10-25", "2026-10-26"]), "2026-10-27")).toBe(2);
    expect(streak(r("daily", ["2026-10-25"]), "2026-10-27")).toBe(0);
  });

  it("a sentence makes one; today's check is a tap; it never goes to the phone copy", async () => {
    const root = await mount(base());
    await app!.submitText("평일 8시 20분 메일 확인 루틴");
    await tick();
    const made = app!.state.routines[0];
    expect([made.title, made.at, made.repeat]).toEqual(["메일 확인", "08:20", "weekdays"]);
    expect(app!.state.events).toHaveLength(1); // not an appointment
    root.querySelector<HTMLElement>(`[data-rt="${made.id}"]`)!.click();
    await tick();
    expect(made.done).toEqual(["2026-10-27"]);
    // On the day table: a small box in its 10-minute cell, checked.
    const rt = root.querySelector<HTMLElement>(`.dtg .sg.rt.dn[data-rt="${made.id}"]`)!;
    expect(rt.textContent).toBe("메일 확인 ✓"); // the cell's place says the time
    expect(rt.title).toContain("루틴 08:20");
    expect(JSON.stringify(sharedFrom(app!.state, "2026-10-27T10:40"))).not.toContain("메일 확인");
  });
});

describe("moving to another day", () => {
  it("「대의원회 18일로 옮겨」 moves it with its reminder; 되돌리기 puts it back", async () => {
    const root = await mount(base());
    await app!.submitText("대의원회 18일로 옮겨");
    const e = app!.state.events.find((x) => x.id === "e1")!;
    expect(e.date).toBe("2026-11-18"); // the 18th already passed this month → next month
    expect(e.reminders).toEqual(["2026-11-18T13:30"]);
    expect(root.textContent).toContain("대의원회 →");
    root.querySelector<HTMLElement>("[data-undo]")!.click();
    await Promise.resolve();
    expect(app!.state.events.find((x) => x.id === "e1")!.date).toBe("2026-10-27");
    expect(app!.state.events.find((x) => x.id === "e1")!.reminders).toEqual(["2026-10-27T13:30"]);
  });

  it("「대의원회 4시로 변경」 · 「대의원회 내일 3시 반으로 옮겨」 change the time (no second event); 되돌리기 puts it back", async () => {
    const root = await mount(base());
    const n = app!.state.events.length;
    await app!.submitText("대의원회 4시로 변경");
    const e = () => app!.state.events.find((x) => x.id === "e1")!;
    expect([e().date, e().start, e().end]).toEqual(["2026-10-27", "16:00", "16:50"]); // the same 50 minutes
    expect(e().reminders).toEqual(["2026-10-27T15:50"]);
    expect(app!.state.events).toHaveLength(n);
    await app!.submitText("대의원회 내일 3시 반으로 옮겨");
    expect([e().date, e().start]).toEqual(["2026-10-28", "15:30"]);
    root.querySelector<HTMLElement>("[data-undo]")!.click();
    await Promise.resolve();
    expect([e().date, e().start]).toEqual(["2026-10-27", "16:00"]);
  });

  it("⌥→ moves the picked entry one day; dropping on the header's › moves it to the next day", async () => {
    const root = await mount(base());
    root.querySelector<HTMLElement>('.tl .task[data-ev="t3"] .no')!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", altKey: true, bubbles: true }));
    await Promise.resolve();
    expect(app!.state.tasks.find((t) => t.id === "t3")!.due).toBe("2026-10-28");
    app!.setView("day", "2026-10-27");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { getData: () => "t1", types: ["text/bh-task"] } });
    root.querySelector('.dctl [data-nav="1"]')!.dispatchEvent(drop);
    await Promise.resolve();
    expect(app!.state.tasks.find((t) => t.id === "t1")!.due).toBe("2026-10-28");
  });
});

describe("work blocks and the range", () => {
  it("a to-do dragged onto the table becomes a linked 30-minute 「작업 시간」 box (5-minute steps) with the same number", async () => {
    const root = await mount(base());
    const ly = root.querySelector<HTMLElement>(".dtg .dly")!;
    ly.getBoundingClientRect = () => ({ top: 0, height: 540, left: 0, width: 360, right: 360, bottom: 540, x: 0, y: 0, toJSON: () => ({}) });
    document.elementFromPoint = () => null;
    const pe = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    root.querySelector<HTMLElement>('.tl .task[data-ev="t3"] .tn')!.dispatchEvent(pe("pointerdown", 600, 300));
    window.dispatchEvent(pe("pointermove", 200, 206)); // 07–18: 11 rows of 49px, row 4 (11시), 200/360 of the hour = 33분 → 35분
    window.dispatchEvent(pe("pointerup", 200, 206));
    await tick();
    const w = app!.state.events.find((e) => e.workFor === "t3")!;
    expect([w.title, w.start, w.end, w.date]).toEqual(["가정통신문", "11:35", "12:05", "2026-10-27"]);
    expect(w.reminders).toEqual(["2026-10-27T11:35"]); // rings when it starts
    expect(root.querySelector(`.dtg .sg.work[data-ev="${w.id}"] .no`)!.textContent).toBe("3");
    expect(JSON.stringify(sharedFrom(app!.state, "2026-10-27T10:40"))).not.toContain(w.id); // the phone does not get it
  });

  it("11-02 시안 13: a small check dragged onto the table gets its own 작업 칸; its check is the small check's", async () => {
    const st = base();
    st.tasks.find((t) => t.id === "t3")!.subs = [{ title: "초안 쓰기", done: false }, { title: "결재 올리기", done: false }];
    const root = await mount(st);
    root.querySelector<HTMLElement>('[data-subs="t3"]')!.click(); // open its steps
    await tick();
    const ly = root.querySelector<HTMLElement>(".dtg .dly")!;
    ly.getBoundingClientRect = () => ({ top: 0, height: 540, left: 0, width: 360, right: 360, bottom: 540, x: 0, y: 0, toJSON: () => ({}) });
    document.elementFromPoint = () => null;
    const pe = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    const step = root.querySelectorAll<HTMLElement>(".tl .step .s")[1];
    expect(step).toBeTruthy();
    step.dispatchEvent(pe("pointerdown", 600, 300));
    window.dispatchEvent(pe("pointermove", 200, 206));
    window.dispatchEvent(pe("pointerup", 200, 206));
    await tick();
    const w = app!.state.events.find((e) => e.workFor === "t3")!;
    expect([w.title, w.workSub, w.start]).toEqual(["결재 올리기", 1, "11:35"]);
    root.querySelector<HTMLElement>(".dhd")!.click(); // the click that ends a drag is swallowed (as in a browser)
    root.querySelector<HTMLElement>(`.dtg [data-ev="${w.id}"] .wck`)!.click();
    await tick();
    expect(app!.state.tasks.find((t) => t.id === "t3")!.subs[1].done).toBe(true);
    expect(root.querySelector(`.dtg [data-ev="${w.id}"]`)!.classList.contains("dn")).toBe(true);
  });

  it("11-02 시안 13: no time written inside the boxes (the place is the time), still on hover", async () => {
    const root = await mount(base());
    const box = root.querySelector<HTMLElement>(".dtg .sg.ev[data-ev]")!;
    expect(box.querySelector(".r")?.textContent ?? "").not.toMatch(/\d:\d\d/);
    expect(box.title).toMatch(/\d\d:\d\d/);
    expect(root.querySelector(".dtg .sg.fix .r")).toBeNull();
  });

  it("11-02 시안 13: words in a drawn box are read as in the chat, but keep the box's day and time", async () => {
    const root = await mount(base(), { analyze: async () => ({ ...sample, items: (sample as { items: unknown[] }).items.slice(0, 1) }) as never });
    const ly = root.querySelector<HTMLElement>(".dtg .dly")!;
    ly.insertAdjacentHTML("beforeend", '<div class="newev"><input data-newev="2026-10-27|900|950"></div>');
    const input = ly.querySelector<HTMLInputElement>(".newev input")!;
    input.value = "내일 오후 3시에 학부모 상담";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await tick();
    await tick();
    const ev = app!.state.events.filter((e) => !e.gone && e.source !== "t" && !e.workFor && e.title.includes("상담"));
    expect(ev).toHaveLength(1);
    expect([ev[0].date, ev[0].start, ev[0].end, ev[0].provisional]).toEqual(["2026-10-27", "15:00", "15:50", false]);
    expect(app!.state.chat.some((m) => m.who === "me" && m.text === "내일 오후 3시에 학부모 상담")).toBe(true);
  });

  it("업무 08–17 / 하루 전체: remembered", async () => {
    let root = await mount(base());
    expect(root.querySelector<HTMLElement>(".dtg")!.dataset.e).toBe(String(18 * 60));
    root.querySelector<HTMLButtonElement>('[data-dr="all"]')!.click();
    expect(root.querySelector<HTMLElement>(".dtg")!.dataset.e).toBe(String(21 * 60));
    app!.destroy();
    root = await mount(base());
    expect(root.querySelector<HTMLElement>(".dtg")!.dataset.e).toBe(String(21 * 60)); // remembered
  });
});

describe("month: this week always the second row", () => {
  it("six weeks from the week before; navigating keeps the shown day's week second", async () => {
    const root = await mount(base());
    app!.setView("month", "2026-10-27");
    const days = () => [...root.querySelectorAll<HTMLElement>(".fc-rolling-view .fc-daygrid-day[data-date]")].map((x) => x.dataset.date);
    expect(days()).toHaveLength(42);
    expect(days()[0]).toBe("2026-10-19"); // the week before (월요일 시작, 11-02)
    expect(days()[7]).toBe("2026-10-26"); // this week = second row
    // Six week rows (a days-long duration drew all 42 days on one line).
    expect(root.querySelectorAll(".fc-rolling-view .fc-daygrid-body tr[role=row]")).toHaveLength(6);
    // No school-period bands on the week grid any more.
    app!.setView("week", "2026-10-27");
    expect(root.querySelector(".fc .bh-pd")).toBeNull();
  });
});

describe("day view interactions", () => {
  it("preserves an unfinished task, caret and deadline across refreshes and resets after submit", async () => {
    const root = await mount(base());
    const draft = () => root.querySelector<HTMLInputElement>(".task-entry input")!;
    const due = () => root.querySelector<HTMLSelectElement>("[data-task-due]")!;
    draft().focus();
    draft().value = "자료 정리";
    draft().dispatchEvent(new Event("input", {bubbles:true}));
    draft().setSelectionRange(2, 2);
    const composing = draft();
    composing.dispatchEvent(new Event("compositionstart", { bubbles:true }));
    app!.setView("day", "2026-10-27");
    expect(draft()).toBe(composing);
    composing.dispatchEvent(new Event("compositionend", { bubbles:true }));
    await tick();
    due().value = "2026-10-28";
    due().dispatchEvent(new Event("input", {bubbles:true}));
    app!.setView("day", "2026-10-27");
    expect(draft().selectionStart).toBe(2);
    expect(due().value).toBe("2026-10-28");
    root.querySelector<HTMLButtonElement>(".task-entry [type=submit]")!.click();
    await tick();
    expect(app!.state.tasks.at(-1)).toMatchObject({ title:"자료 정리", due:"2026-10-28" });
    expect(due().value).toBe("2026-10-27");
    draft().value = "언젠가 읽기";
    due().value = "none";
    root.querySelector<HTMLButtonElement>(".task-entry [type=submit]")!.click();
    await tick();
    expect(app!.state.tasks.at(-1)?.noDue).toBe(true);
    expect(root.querySelector(".tl")?.textContent).toContain("날짜 없는 할 일");
  });

  it("links wrapped appointments and lets the header open and close completed tasks", async () => {
    const st = base();
    st.tasks[0].done = true;
    const root = await mount(st);
    const parts = root.querySelectorAll<HTMLElement>('[data-evbox="e1"]');
    expect(parts).toHaveLength(2);
    expect(parts[1].textContent).toContain("대의원회");
    expect(parts[1].tabIndex).toBe(-1);
    parts[0].dispatchEvent(new Event("pointerover", { bubbles:true }));
    expect(parts[1].classList.contains("linked-piece")).toBe(true);
    parts[0].dispatchEvent(new Event("pointerout", { bubbles:true }));
    expect(parts[1].classList.contains("linked-piece")).toBe(false);
    const complete = () => root.querySelector<HTMLButtonElement>("[data-show-done]")!;
    complete().click();
    await tick();
    expect(root.querySelector(".task.done")?.textContent).toContain("출석부 정리");
    complete().click();
    await tick();
    expect(root.querySelector(".task.done")).toBeNull();
  });
});

describe("학교 시간표", () => {
  it("설정한 수업 사이의 쉬는시간과 점심을 분리하고 겹치는 교시는 거부한다", () => {
    const st = {...base().settings, periods:["08:51-09:34","09:46-10:30","11:30-12:15"], lunch:"10:35-11:25"};
    expect(schoolSlots(st).slice(1).map(x=>[x.label,x.b-x.a])).toEqual([
      ["쉬는시간",1],["1교시",43],["쉬는시간",12],["2교시",44],["쉬는시간",5],["점심시간",50],["쉬는시간",5],["3교시",45]
    ]);
    expect(schoolSlots({...st,periods:["08:50-09:40","09:30-10:30"]})).toEqual([]);
  });
  it("현재 교시와 여러 구간에 걸친 일정을 표시하고 시간 보기로 돌아간다",async()=>{
    const root=await mount(base());
    root.querySelector<HTMLButtonElement>("[data-dr=school]")!.click();
    expect(root.querySelectorAll(".school-row.lesson")).toHaveLength(7);
    const firstLine = root.querySelector(".school-row.lesson")!.closest(".period-line")!;
    expect(firstLine.querySelectorAll(".lesson .period-cell")).toHaveLength(9);
    expect(firstLine.querySelectorAll(".recess .period-cell")).toHaveLength(2);
    expect(root.querySelectorAll(".school-row[data-a='740'] .period-cell")).toHaveLength(12);
    expect(root.querySelectorAll(".school-row[data-a='955'][data-b='980'] .period-cell")).toHaveLength(5);
    for (const cell of root.querySelectorAll<HTMLElement>(".period-cell")) {
      expect(Number(cell.dataset.to)-Number(cell.dataset.from)).toBe(5);
    }
    const press = (from: number, key: string, to: number) => {
      const el = root.querySelector<HTMLButtonElement>(`.period-cell[data-from="${from}"]`)!;
      el.focus();
      el.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true}));
      expect((document.activeElement as HTMLElement).dataset.from).toBe(String(to));
    };
    press(540,"ArrowDown",595);
    press(595,"ArrowUp",540);
    press(570,"ArrowRight",575);
    press(575,"ArrowLeft",570);
    expect(root.querySelector(".school-row[aria-current]")?.textContent).toContain("3교시");
    expect(root.querySelectorAll(".school-event[data-ev=e1]")).toHaveLength(2);
    expect(root.querySelector(".school-row[data-a='855']")?.closest(".period-line")?.textContent).toContain("계속");
    root.querySelector<HTMLButtonElement>("[data-dr=work]")!.click();
    expect(root.querySelector(".dtg")).toBeTruthy();
    expect(root.querySelector(".school-table")).toBeNull();
  });
});

it("교시별 5분 칸, 쉬는시간 전체 선택, 임의 분 단위 끝 시각", async () => {
  const st = base();
  st.settings.periods[0] = "08:50-09:33";
  const root = await mount(st);
  root.querySelector<HTMLButtonElement>("[data-dr=school]")!.click();
  const first = root.querySelector(".school-row.lesson")!;
  expect(first.querySelectorAll(".period-cell")).toHaveLength(9);
  expect(first.querySelector(".period-cell:last-child")?.getAttribute("data-to")).toBe("573");
  expect(root.querySelector(".school-row[data-a='573'] [data-school-add]")?.textContent).toContain("09:33–09:45");
  expect(root.querySelector(".period-cell[data-from='640']")?.getAttribute("aria-current")).toBe("time");
  expect(root.querySelector(".period-cell[data-from='820']")?.classList.contains("occupied")).toBe(true);
});
