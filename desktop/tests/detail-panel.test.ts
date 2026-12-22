/**
 * 2026-10-28 사용자 지적: 작은 카드의 단추가 글자를 덮고 내용을 고칠 수 없음 →
 * 마우스 올리기 = 미리보기, 누르기 = 오른쪽 상세 편집 패널(바로 저장 · ⌘Z), 두 번 누르기 = 제목만 그 자리에서.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mountBlackhole, type BlackholeApp } from "../src/calendar/app";
import { memoryAdapter } from "../src/calendar/memory-adapter";
import { emptyState, type CalEvent, type Task } from "../src/calendar/model";

const NOW = new Date("2026-10-28T10:40:00");
let app: BlackholeApp | null = null;
afterEach(() => {
  app?.destroy();
  app = null;
});

async function mount() {
  const s = emptyState();
  s.settings.theme = "glass";
  s.events.push({ id: "e1", kind: "event", title: "학년 협의회", area: "school", source: "데스크톱", createdAt: "2026-10-27T09:00", date: "2026-10-28", start: "13:20", end: "14:05", provisional: true, reminders: [] } as CalEvent);
  s.tasks.push({ id: "t1", kind: "task", title: "방과후 코디 선정", area: "school", source: "음성", createdAt: "2026-10-27T09:00", due: "2026-10-28", dueTime: "16:00", done: false, reminders: [], subs: [{ title: "명단", done: false }, { title: "결재", done: false }] } as Task);
  const adapter = memoryAdapter();
  await adapter.save(s);
  document.body.innerHTML = '<div id="app" style="width:1200px;height:800px"></div>';
  const root = document.querySelector<HTMLElement>("#app")!;
  app = await mountBlackhole(root, adapter, { now: () => new Date(NOW) });
  app.setView("day", "2026-10-28");
  return root;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const undo = () => document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyZ", key: "z", metaKey: true, bubbles: true }));

describe("상세 편집 패널", () => {
  it("a click opens it (no small card), every field saves at once and ⌘Z puts it back; Esc closes", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"]')!.click();
    const panel = root.querySelector<HTMLElement>("#bhDetail")!;
    expect(panel.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>("#bhPop")!.hidden).toBe(true);
    // The buttons are on their own row under the fields.
    expect(panel.querySelector(".dacts [data-ok='e1']")).not.toBeNull();
    const title = panel.querySelector<HTMLTextAreaElement>('[data-df="title"]')!;
    title.value = "학년 협의회 (3층 회의실)";
    title.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    const e = app!.state.events.find((x) => x.id === "e1")!;
    expect(e.title).toBe("학년 협의회 (3층 회의실)");
    const rem = root.querySelector<HTMLInputElement>('#bhDetail [data-df="rem"]')!;
    rem.value = "30분 전";
    rem.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(e.reminders).toEqual(["2026-10-28T12:50"]);
    root.querySelector<HTMLElement>('#bhDetail [data-dstar="2"]')!.click();
    expect(e.star).toBe(2);
    root.querySelector<HTMLElement>('#bhDetail [data-dadd="area"]')!.click();
    root.querySelector<HTMLElement>('#bhDetail [data-darea="personal"]')!.click();
    expect(e.area).toBe("personal");
    undo();
    undo();
    undo();
    expect([e.area, e.star ?? 0, e.reminders.length]).toEqual(["school", 0, 0]);
    expect(e.title).toBe("학년 협의회 (3층 회의실)");
    root.querySelector<HTMLElement>('#bhDetail [data-df="title"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(true);
  });

  it("a to-do: time, sub-steps (add · up · delete), kind 일정 ↔ 할 일 keeps the panel on the new entry; outside click closes", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.tl [data-ev="t1"] .tn')!.click();
    const t = app!.state.tasks.find((x) => x.id === "t1")!;
    const time = root.querySelector<HTMLInputElement>('#bhDetail [data-df="time"]')!;
    time.value = "1620";
    time.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(t.dueTime).toBe("16:20");
    root.querySelector<HTMLElement>('#bhDetail [data-dsubup="1"]')!.click();
    expect(t.subs.map((x) => x.title)).toEqual(["결재", "명단"]);
    root.querySelector<HTMLElement>('#bhDetail [data-dsubdel="0"]')!.click();
    expect(t.subs.map((x) => x.title)).toEqual(["명단"]);
    root.querySelector<HTMLElement>('#bhDetail [data-dkind="event"]')!.click();
    await tick();
    const made = app!.state.events.find((x) => x.title === "방과후 코디 선정" && !x.gone)!;
    expect(made.start).toBe("16:20");
    expect(root.querySelector<HTMLElement>("#bhDetail")!.dataset.id).toBe(made.id);
    root.querySelector<HTMLElement>("#bhMain")!.click();
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(true);
  });

  it("double click: the title only, in place (Enter saves, Esc leaves it)", async () => {
    const root = await mount();
    const box = root.querySelector<HTMLElement>('.dtg [data-ev="e1"] .t')!;
    box.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    let inp = root.querySelector<HTMLInputElement>(".inlined")!;
    expect(inp.value).toBe("학년 협의회");
    inp.value = "학년 협의회 연기";
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(app!.state.events[0].title).toBe("학년 협의회");
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"] .t')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    inp = root.querySelector<HTMLInputElement>(".inlined")!;
    inp.value = "학년 협의회 연기";
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(app!.state.events[0].title).toBe("학년 협의회 연기");
    expect(root.querySelector(".inlined")).toBeNull();
  });

  it("the week and month open the same panel", async () => {
    const root = await mount();
    for (const v of ["week", "month"] as const) {
      app!.setView(v, "2026-10-28");
      root.querySelector<HTMLElement>('.fc [data-ev="e1"]')!.click();
      expect(root.querySelector<HTMLElement>("#bhDetail")!.dataset.id).toBe("e1");
      root.querySelector<HTMLElement>("#bhDetail [data-dclose]")!.click();
      expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(true);
    }
  });

  it("날짜·시각 고르기: 오늘·내일 단추, 작은 달력, 교시, 길이, 말로 쓰기, 날짜 없음 (각각 바로 저장)", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"]')!.click();
    const panel = root.querySelector<HTMLElement>("#bhDetail")!;
    const e = app!.state.events.find((x) => x.id === "e1")!;
    const click = (sel: string) => panel.querySelector<HTMLElement>(sel)!.click();
    expect(panel.querySelector('[data-dk="when"] .dv b')!.textContent).toContain("13:20–14:05");
    click('[data-dday="2026-10-29"]');
    expect(e.date).toBe("2026-10-29");
    // 11-02 시안 11: one line on top (D-n · 길이).
    expect(panel.querySelector('[data-dk="when"] .dv small')!.textContent).toBe("오늘 · 45분");
    // A 교시 for an appointment is the whole lesson (this school: 3교시 10:40–11:25), from the one 「교시 ▾」.
    const pick = (v: string) => {
      const sel = root.querySelector<HTMLSelectElement>("#bhDetail [data-dtimesel]")!;
      sel.value = v;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    };
    pick("10:40-11:25");
    expect([e.start, e.end]).toEqual(["10:40", "11:25"]);
    root.querySelector<HTMLElement>('#bhDetail [data-dlen="120"]')!.click();
    expect(e.end).toBe("12:40");
    // The month shows only after 「날짜 고르기 ▾」; then the next month, then a day in it.
    expect(root.querySelector("#bhDetail .pcal")).toBeNull();
    root.querySelector<HTMLElement>("#bhDetail [data-dcal]")!.click();
    click('[data-dmon="1"]');
    expect(panel.querySelector(".pch b")!.textContent).toBe("2026년 11월");
    click('[data-dday="2026-11-05"]');
    expect(e.date).toBe("2026-11-05");
    const when = panel.querySelector<HTMLInputElement>('[data-df="when"]')!;
    when.value = "내일 4시";
    when.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect([e.date, e.start]).toEqual(["2026-10-29", "16:00"]);
    click("[data-dnotime]");
    expect(e.start).toBeNull();
  });

  it("할 일: 교시는 그 시작 시각, 「날짜 없음」은 마감·알림을 비움", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.tl [data-ev="t1"] .tn')!.click();
    const panel = root.querySelector<HTMLElement>("#bhDetail")!;
    const t = app!.state.tasks.find((x) => x.id === "t1")!;
    expect(panel.querySelector('[data-dk="when"] .dv b')!.textContent).toContain("16:00까지");
    const sel = panel.querySelector<HTMLSelectElement>("[data-dtimesel]")!;
    sel.value = "13:20-14:05";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    expect(t.dueTime).toBe("13:20");
    panel.querySelector<HTMLElement>("[data-dnodue]")!.click();
    expect([t.noDue, t.dueTime]).toEqual([true, null]);
    await tick();
    expect(root.querySelector('#bhDetail [data-dk="when"] .dv b')!.textContent).toBe("날짜 없음");
    root.querySelector<HTMLElement>('#bhDetail [data-dday="2026-10-30"]')!.click();
    expect([t.noDue, t.due]).toEqual([false, "2026-10-30"]);
  });

  it("끝냄은 제목 옆 체크 상자(창은 그대로), 닫기는 왼쪽 위 단추 하나", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.tl [data-ev="t1"] .tn')!.click();
    const t = app!.state.tasks.find((x) => x.id === "t1")!;
    expect(root.querySelector("#bhDetail .dacts [data-tdone]")).toBeNull();
    root.querySelector<HTMLElement>("#bhDetail .dtitle .dchk")!.click();
    await tick();
    expect(t.done).toBe(true);
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(false);
    expect(root.querySelector("#bhDetail .dchk")!.getAttribute("aria-checked")).toBe("true");
    root.querySelector<HTMLElement>("#bhDetail .dback")!.click();
    await tick();
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(true);
  });
});

describe("편집 창은 한 줄 요약부터 (12-22)", () => {
  const $ = (root: Element, sel: string) => root.querySelector<HTMLElement>(`#bhDetail ${sel}`);
  const enter = (el: HTMLInputElement, v: string) => {
    el.value = v;
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };

  it("처음엔 모두 접혀 있고, 한 줄을 열면 다른 줄은 닫히며, 저장해도 열린 채 남는다", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"]')!.click();
    expect(root.querySelectorAll("#bhDetail .dl[open]")).toHaveLength(0);
    $(root, '[data-dk="when"] > summary')!.click();
    $(root, '[data-dday="2026-10-29"]')!.click();
    await tick();
    expect($(root, '[data-dk="when"]')!.hasAttribute("open")).toBe(true);
    $(root, '[data-dk="rem"] > summary')!.click();
    $(root, '[data-fast-rem="10"]')!.click();
    await tick();
    expect([...root.querySelectorAll<HTMLElement>("#bhDetail .dl[open]")].map((x) => x.dataset.dk)).toEqual(["rem"]);
    expect($(root, '[data-dk="rem"] .dv')!.textContent).toBe("10분 전");
    $(root, "[data-dclose]")!.click();
    root.querySelector<HTMLElement>('.tl [data-ev="t1"] .tn')!.click();
    expect(root.querySelectorAll("#bhDetail .dl[open]")).toHaveLength(0);
  });

  it("빈 항목은 「＋」로 열어 바로 쓰고, 입력칸에 커서가 있어도 줄의 글자가 바뀐다", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"]')!.click();
    expect($(root, '[data-df="short"]')).toBeNull();
    $(root, '[data-dadd="short"]')!.click();
    const box = $(root, '[data-df="short"]') as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    enter(box, "협의");
    await tick();
    expect(document.activeElement).toBe(box);
    expect($(root, '[data-dk="short"] .dv')!.textContent).toBe("협의");
  });

  it("줄에 커서를 두고 누른 Enter·Delete는 일정 자체를 여닫거나 지우지 않고, 하위 단계는 쓰는 대로 목록에 올라온다", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.tl [data-ev="t1"] .tn')!.click();
    const row = $(root, '[data-dk="when"] > summary')!;
    row.focus();
    for (const key of ["Enter", "Delete"]) {
      const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      row.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(app!.state.tasks[0].gone).toBeFalsy();
    const add = $(root, "[data-subadd]") as HTMLInputElement;
    add.focus();
    enter(add, "인쇄");
    await tick();
    expect([...root.querySelectorAll("#bhDetail .dsub .st")].map((x) => x.textContent)).toEqual(["명단", "결재", "인쇄"]);
    expect(document.activeElement).toBe($(root, "[data-subadd]"));
  });

  it("⋯에 날짜 옮기기·루틴으로·복제·지우기가 있고 Esc는 메뉴부터 닫는다", async () => {
    const root = await mount();
    root.querySelector<HTMLElement>('.dtg [data-ev="e1"]')!.click();
    const menu = $(root, ".dmenu") as HTMLDetailsElement;
    expect([...menu.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["날짜 옮기기", "루틴으로", "복제", "지우기"]);
    menu.open = true;
    menu.querySelector("summary")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu.open).toBe(false);
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(false);
  });
});

describe("일정 직접 추가", () => {
  async function openForm() {
    const root = await mount();
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new Event("close")); };
    root.querySelector<HTMLButtonElement>("[data-new-event]")!.click();
    const form = root.querySelector<HTMLFormElement>(".direct-event form")!;
    const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
    field("title").value = "내일 회의 취소";
    return { form, field };
  }

  it("선택한 날짜와 제목 그대로 확정하고 기본 알람을 붙인다", async () => {
    const { form, field } = await openForm();
    field("start").value = "14:00";
    field("start").dispatchEvent(new Event("input"));
    expect(field("end").value).toBe("14:30");
    field("end").value = "13:00";
    form.requestSubmit();
    expect(app!.state.events).toHaveLength(1);
    field("end").value = "14:50";
    field("end").dispatchEvent(new Event("input"));
    form.requestSubmit();
    await tick();
    expect(app!.state.events.at(-1)).toMatchObject({ title: "내일 회의 취소", date: "2026-10-28", start: "14:00", end: "14:50", provisional: false, reminders: ["2026-10-28T13:57"] });
    undo();
    await tick();
    expect(app!.state.events.at(-1)?.gone).toBe(true);
  });

  it("같은 시간에 서로 다른 일정 두 건을 만들고 함께 실행 취소한다", async () => {
    const { form, field } = await openForm();
    field("title").value = "회의";
    form.querySelector<HTMLButtonElement>("[data-pair]")!.click();
    field("secondTitle").value = "상담";
    field("start").value = "15:55";
    field("end").value = "16:20";
    form.requestSubmit();
    await tick();
    const pair = app!.state.events.slice(-2);
    expect(pair.map(x=>x.title)).toEqual(["회의","상담"]);
    expect(pair[0].id).not.toBe(pair[1].id);
    for (const item of pair) expect(item).toMatchObject({start:"15:55",end:"16:20", reminders:["2026-10-28T15:52"]});
    undo();
    await tick();
    expect(pair.every(x=>x.gone)).toBe(true);
  });

  it("종일 일정에는 시간이 없다", async () => {
    const { form, field } = await openForm();
    field("allDay").click();
    form.requestSubmit();
    await tick();
    expect(app!.state.events.at(-1)).toMatchObject({ start: null, end: null, reminders: [] });
  });

  it("종일 일정이 있어도 드래그 안내와 알림을 표시하고 시각 지정 후에도 당일 알림을 보존한다", async () => {
    const { form, field } = await openForm();
    field("allDay").click();
    expect(field("alarmTime").disabled).toBe(false);
    field("alarmTime").value = "2560";
    expect(field("alarmTime").checkValidity()).toBe(false);
    field("alarmTime").value = "1210";
    field("alarmTime").dispatchEvent(new Event("input", {bubbles:true}));
    expect(form.querySelector(".slot-notice")?.textContent).toContain("12:10");
    form.querySelector<HTMLButtonElement>("[data-week]")!.click();
    form.requestSubmit();
    await tick();
    const [first, next] = app!.state.events.slice(-2);
    expect(first.reminders).toEqual(["2026-10-28T12:10"]);
    expect(next.reminders).toEqual(["2026-11-04T12:10"]);
    const chip = document.querySelector<HTMLButtonElement>(".dta button.chip")!;
    expect(chip.textContent).toContain("알림 12:10");
    expect(document.querySelector(".slot-help")?.textContent).toContain("드래그");
    chip.click();
    expect(document.querySelector("[data-fast-rem]")).toBeNull();
    const time = document.querySelector<HTMLInputElement>('#bhDetail [data-df="time"]')!;
    time.value = "1220";
    time.dispatchEvent(new FocusEvent("focusout", { bubbles:true }));
    await tick();
    expect(first.start).toBe("12:20");
    expect(first.reminders).toEqual(["2026-10-28T12:10"]);
  });

  it("지난 알림은 등록 전 안내하고 종일 알림을 비워 둔다", async () => {
    const { form, field } = await openForm();
    field("allDay").click();
    field("alarmTime").value = "08:00";
    field("alarmTime").dispatchEvent(new Event("input",{bubbles:true}));
    expect(form.querySelector(".slot-notice")?.textContent).toContain("알림 없이");
    form.requestSubmit();
    await tick();
    expect(document.querySelector(".dta button.chip")?.textContent).toContain("알림 없음");
  });

  it("길이 유지 설정은 직접 입력과 네 자리 입력에서 똑같이 동작한다", async () => {
    const { field } = await openForm();
    const enter = (key:string, value:string) => {
      field(key).value = value;
      field(key).dispatchEvent(new Event("input",{bubbles:true}));
    };
    expect(field("keep").checked).toBe(true);
    enter("digits","1320");
    expect(field("end").value).toBe("13:50");
    field("keep").click();
    enter("digits","1330");
    expect(field("end").value).toBe("13:50");
    enter("start","13:35");
    expect(field("end").value).toBe("13:50");
  });

  it("명령 검색에서 일정 추가의 다른 이름도 검색되고 Esc 한 번으로 닫힌다", async () => {
    const { form } = await openForm();
    form.closest("dialog")!.close();
    document.dispatchEvent(new KeyboardEvent("keydown",{metaKey:true,code:"KeyK",bubbles:true}));
    const input = document.querySelector<HTMLInputElement>(".command-list")!.previousElementSibling as HTMLInputElement;
    for (const term of ["일정 추가","새일정","할일추가"]) {
      input.value = term;
      input.dispatchEvent(new Event("input",{bubbles:true}));
      expect(document.querySelector(".command-list button")?.textContent).toContain(term.startsWith("할") ? "할 일 추가" : "일정 추가");
    }
    input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("선택한 날짜와 비어 있는 필터에서 할 일 목록으로 복귀하는 경로를 표시한다", async () => {
    const root = await mount();
    app!.setView("day","2026-10-29");
    expect(root.querySelector(".tl .grp")?.textContent).not.toContain("오늘");
    expect(root.querySelector<HTMLInputElement>(".task-entry input")!.placeholder).toContain("10/29");
    root.querySelector<HTMLButtonElement>('[data-tf="imp"]')!.click();
    expect(root.querySelector(".empty-tasks")?.textContent).toContain("조건에 맞는");
    root.querySelector<HTMLButtonElement>(".empty-tasks button")!.click();
    expect(root.querySelector(".tl .task[data-task]")).not.toBeNull();
  });

  it("취소하면 저장하지 않는다", async () => {
    const { form } = await openForm();
    const dialog = form.closest("dialog")!;
    form.querySelector<HTMLButtonElement>("[data-cancel]")!.click();
    expect(dialog.open).toBe(false);
    expect(app!.state.events).toHaveLength(1);
  });
});

describe("하루표에서 시간 선택", () => {
  async function grid() {
    const root = await mount();
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new Event("close")); };
    const layer = root.querySelector<HTMLElement>(".dtg .dly")!;
    layer.getBoundingClientRect = () => new DOMRect(0, 0, 600, 660);
    const pointer = (type: string, x: number) => layer.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 330 }));
    return { root, pointer };
  }

  it("가리키기와 Esc는 저장하지 않고, 거꾸로 끌어도 선택한 시각 그대로 등록한다", async () => {
    const { root, pointer } = await grid();
    const chatBefore = app!.state.chat.length;
    pointer("pointermove", 400);
    expect(root.querySelector(".slot-cue")?.textContent).toContain("12:40");
    pointer("pointerdown", 400);
    pointer("pointermove", 100);
    expect(root.querySelector(".slot-cue")?.textContent).toContain("12:10–12:40");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    pointer("pointerup", 100);
    expect(root.querySelector(".slot-cue, .sg.ghost, dialog")).toBeNull();
    expect(app!.state.events).toHaveLength(1);
    pointer("pointerdown", 400);
    pointer("pointermove", 100);
    pointer("pointerup", 100);
    const form = root.querySelector<HTMLFormElement>(".quick-slot form")!;
    const title = form.querySelector<HTMLInputElement>("[name=title]")!;
    expect(document.activeElement).toBe(title);
    title.blur();
    window.dispatchEvent(new Event("focus"));
    expect(document.activeElement).toBe(title);
    title.value = "내일 회의 취소";
    form.requestSubmit();
    await tick();
    expect(app!.state.events.at(-1)).toMatchObject({ title: "내일 회의 취소", start: "12:10", end: "12:40", reminders: ["2026-10-28T12:07"] });
    expect(app!.state.chat).toHaveLength(chatBefore);
    undo();
    await tick();
    expect(app!.state.events.at(-1)?.gone).toBe(true);
  });

  it("클릭하면 기본 길이로 열고, 상세 설정에서 종료와 알림을 정한다", async () => {
    const { root, pointer } = await grid();
    pointer("pointerdown", 200);
    pointer("pointerup", 200);
    const form = root.querySelector<HTMLFormElement>(".quick-slot form")!;
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    expect(field("end").value).toBe("12:50");
    field("title").value = "점심 당번";
    form.querySelector<HTMLButtonElement>("[data-expand]")!.click();
    field("end").value = "13:10";
    field("end").dispatchEvent(new Event("input"));
    field("start").value = "12:25";
    field("start").dispatchEvent(new Event("input"));
    field("lead").value = "10";
    form.requestSubmit();
    await tick();
    expect(app!.state.events.at(-1)).toMatchObject({ start: "12:25", end: "13:10", reminders: ["2026-10-28T12:15"] });
  });
});

describe("하루 집중 모드와 제목 바로 수정", () => {
  const press = (el: Element, key: string, composing = false) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, isComposing: composing }));
  const click = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector)!.click();

  it("종일 일정도 F2로 고치고, 빈 제목과 한글 조합 중 Enter는 저장하지 않는다", async () => {
    const root = await mount();
    const entry = app!.state.events[0];
    entry.start = null;
    entry.end = null;
    app!.setView("day");
    press(root.querySelector(".dta .chip")!, "F2");
    const input = root.querySelector<HTMLInputElement>(".title-edit input")!;
    input.value = " ";
    press(input, "Enter");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    input.value = "제목 수정";
    press(input, "Enter", true);
    expect(entry.title).toBe("학년 협의회");
    click(root, '.title-edit [type="button"]');
    expect(entry.title).toBe("학년 협의회");
    root.querySelector(".dta .chip")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    root.querySelector<HTMLInputElement>(".title-edit input")!.value = " 종일 회의 ";
    click(root, ".title-edit [type=submit]");
    await tick();
    expect(entry.title).toBe("종일 회의");
    undo();
    await tick();
    expect(app!.state.events[0].title).toBe("학년 협의회");
  });

  it("종일 일정만 남으면 빈 화면 안내 없이 그 일정을 먼저 보여 준다", async () => {
    const root = await mount();
    const e = app!.state.events[0];
    e.start = e.end = null;
    click(root, "[data-focus-day]");
    expect(root.querySelector(".focus-current")!.textContent).toContain("종일 일정");
    expect(root.querySelector(".focus-current")!.textContent).toContain("학년 협의회");
    expect(root.querySelector(".focus-view")!.textContent).not.toContain("남은 일정이 없어요");
    expect(root.querySelectorAll(".focus-view [data-ev=e1]")).toHaveLength(1);
  });

  it("시작과 끝 경계 및 겹친 일정을 처리하고 다음 시작 시간이 같은 일정도 보여 준다", async () => {
    const root = await mount();
    const events = app!.state.events;
    for (const [id,start,end] of [["past","10:00","10:40"],["one","10:20","10:50"],["two","10:40","11:00"],["same","13:20","14:30"],["later","15:00","16:00"]]) {
      events.push({...events[0], id, start, end, title:id});
    }
    click(root, "[data-focus-day]");
    expect([...root.querySelectorAll(".focus-current [data-ev]")].map(el => el.getAttribute("data-ev"))).toEqual(["one","two"]);
    expect(root.querySelector(".focus-current")!.textContent).toContain("10분 남음");
    expect(root.querySelector(".focus-page [data-ev=same]")).toBeTruthy();
    expect(root.querySelector(".focus-page [data-ev=e1]")).toBeTruthy();
    expect(root.querySelector(".focus-page [data-ev=later]")).toBeNull();
    click(root, "[data-nav='1']");
    expect(root.querySelector(".focus-current")!.textContent).toContain("시간이 정해진 일정이 없어요");
    expect(root.querySelector(".focus-track")).toBeNull();
    press(document.body,"Escape");
    expect(root.querySelector(".dtg")).toBeTruthy();
  });

  it("집중 모드 안에서 할 일 완료와 취소, 상세창 닫기, 입력하던 할 일 복귀", async () => {
    const root = await mount();
    const draft = root.querySelector<HTMLInputElement>(".task-entry input")!;
    draft.value = "입력 중";
    draft.dispatchEvent(new Event("input",{bubbles:true}));
    click(root, "[data-focus-day]");
    expect(root.querySelector(".focus-current")!.textContent).toContain("2시간 40분");
    click(root, ".focus-done");
    await tick();
    expect(app!.state.tasks[0].done).toBe(true);
    expect(root.querySelector(".focus-done")).toBeNull();
    undo();
    await tick();
    expect(root.querySelector(".focus-done")).toBeTruthy();
    click(root, ".focus-item");
    expect(root.querySelector<HTMLElement>("#bhDetail")!.hidden).toBe(false);
    press(document.body,"Escape");
    expect(root.querySelector(".focus-page")).toBeTruthy();
    click(root, "[data-focus-day]");
    expect(root.querySelector<HTMLInputElement>(".task-entry input")!.value).toBe("입력 중");
  });
});
