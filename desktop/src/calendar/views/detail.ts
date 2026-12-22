/**
 * 상세 편집 패널 (2026-10-28 사용자 지적: 작은 카드의 단추가 글자를 덮고 고칠 수가 없음).
 * Hover = preview only (tipHTML). A click opens this panel where the chat panel sits (the
 * calendar and lists stay uncovered); every field saves when it changes, one ⌘Z each.
 */
import { linkName, type Entry } from "../model";
import { findEntry } from "../store";
import { tagsOf } from "../tags";
import { aiOffer, esc, ICON, linkIcon, type Ctx } from "./common";

/** 한 줄 요약, 누르면 그 줄만 열림 (12-22 시안: 「너무 복잡해서 눈에 안 들어와」). Which one is open: `ctx.open` "d:<key>". */
const isOpen = (ctx: Ctx, key: string) => !!ctx.open?.has(`d:${key}`);
function fold(ctx: Ctx, key: string, label: string, value: string, body: string, empty = false): string {
  return `<details class="dl ${empty ? "empty" : ""}" data-dk="${key}" ${isOpen(ctx, key) ? "open" : ""}><summary><span class="dk">${label}</span><span class="dv">${value}</span><i class="dch" aria-hidden="true"></i></summary><div class="dx">${body}</div></details>`;
}
const KIND = { event: "일정", task: "할 일", period: "기간", note: "기억" } as const;

/** Where it came from: the words the user put in (the chat line before the answer that made it). */
export function originText(ctx: Ctx, id: string): string {
  const i = ctx.s.chat.findIndex((m) => m.who === "ai" && m.refs?.includes(id));
  for (let j = i - 1; j >= 0 && i >= 0; j--) if (ctx.s.chat[j].who === "me") return ctx.s.chat[j].text;
  return "";
}

/** A reminder stamp said for the box: 「15:30」 on the entry's own day, else 「10/27 15:30」. */
function remLabel(r: string, day: string): string {
  return r.slice(0, 10) === day ? r.slice(11) : `${+r.slice(5, 7)}/${+r.slice(8, 10)} ${r.slice(11)}`;
}

/**
 * 「언제」·「알림」 두 줄 (12-22). 「언제」를 열면 말로 고치기, 오늘·내일·모레·다음 주 월·달력, 시각 칸 + 「교시 ▾」, 길이·종일이 나온다.
 * 알림은 「3분 전」처럼 읽고, 열면 고친다.
 */
function whenHTML(ctx: Ctx, x: Entry & { kind: "event" | "task" }, month: string, today: string, fd: (k: string) => string, calOpen: boolean, alarm: string): string {
  const day = x.kind === "event" ? x.date : x.noDue ? "" : x.due;
  const time = x.kind === "event" ? x.start : x.dueTime;
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const at = (k: string) => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const add = (k: string, n: number) => ymd(new Date(at(k).getFullYear(), at(k).getMonth(), at(k).getDate() + n));
  const dow = at(today).getDay();
  const quick: [string, string][] = [[today, "오늘"], [add(today, 1), "내일"], [add(today, 2), "모레"], [add(today, ((8 - dow) % 7) || 7), "다음 주 월"]];
  const chip = (attr: string, label: string, on: boolean, title = "") => `<button type="button" class="pk ${on ? "on" : ""}" ${attr}${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;
  const quickRow = quick.map(([d, t]) => chip(`data-dday="${d}"`, t, d === day)).join("") + (x.kind === "task" ? chip("data-dnodue", "날짜 없음", !day) : "") + `<button type="button" class="pk ghost" data-dcal aria-expanded="${calOpen}">달력 ${calOpen ? "▴" : "▾"}</button>`;
  let cal = "";
  if (calOpen) {
    // The month: Monday first like the 월 view (11-02), the days of the other months faint; a dot count = entries already that day.
    const y = +month.slice(0, 4);
    const m = +month.slice(5, 7) - 1;
    const first = new Date(y, m, 1);
    const start = new Date(y, m, 1 - ((first.getDay() + 6) % 7));
    const busy = new Map<string, number>();
    for (const e of ctx.s.events) if (!e.gone && e.id !== x.id) busy.set(e.date, (busy.get(e.date) ?? 0) + 1);
    for (const t of ctx.s.tasks) if (!t.gone && !t.done && !t.noDue && t.id !== x.id) busy.set(t.due, (busy.get(t.due) ?? 0) + 1);
    const cells: string[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      if (i === 35 && d.getMonth() !== m) break;
      const k = ymd(d);
      const n = busy.get(k) ?? 0;
      cells.push(`<button type="button" class="pd ${d.getMonth() !== m ? "out" : ""} ${k === today ? "now" : ""} ${k === day ? "on" : ""} ${d.getDay() === 0 ? "sun" : d.getDay() === 6 ? "sat" : ""}" data-dday="${k}" title="${n ? `${n}개 있음` : "비어 있음"}">${d.getDate()}${n ? `<i>${n > 3 ? "•••" : "•".repeat(n)}</i>` : ""}</button>`);
    }
    cal = `<div class="pcal"><div class="pch"><button type="button" class="ib" data-dmon="-1" aria-label="이전 달">‹</button><b>${y}년 ${m + 1}월</b><button type="button" class="ib" data-dmon="1" aria-label="다음 달">›</button></div><div class="pgw">${"월화수목금토일".split("").map((c) => `<span>${c}</span>`).join("")}</div><div class="pgd">${cells.join("")}</div></div>`;
  }
  // This school's periods (설정), lunch and the end of the day: one 「교시 ▾」.
  const st = ctx.s.settings;
  const opts: [string, string][] = [...st.periods.map((p, i): [string, string] => [p, `${i + 1}교시 ${p.slice(0, 5)}`]), [st.lunch, "점심"], [st.offWork, "퇴근 전"]];
  const sel = `<select class="dper" data-dtimesel aria-label="교시"><option value="">교시 ▾</option>${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select>`;
  const timeIn = x.kind === "event"
    ? `<input class="ed-h" data-df="time" value="${x.start ? `${x.start}${x.end ? "~" + x.end : ""}` : ""}" placeholder="1320~1405 · 비우면 종일" title="1620, 16:20~17:30처럼 · ↑↓ 10분 · Shift 5분" autocomplete="off" spellcheck="false">`
    : `<input class="ed-h" data-df="time" value="${x.dueTime ?? ""}" placeholder="1620 · 비우면 시각 없음" title="1620처럼 · ↑↓ 10분 · Shift 5분" autocomplete="off" spellcheck="false">`;
  const lens = x.kind === "event" && x.start ? [[30, "30분"], [60, "1시간"], [120, "2시간"]].map(([n, t]) => chip(`data-dlen="${n}"`, String(t), !!x.end && mins(x.end) - mins(x.start!) === n)).join("") : "";
  const lenRow = `<span class="dl2"></span><span class="prow">${lens}${chip("data-dnotime", x.kind === "event" ? "종일" : "시각 없음", !time).replace('class="pk', 'class="pk ghost')}</span>`;
  // The line on top: what and when first (「11/8(일) 07:30–16:30 · D-6 · 9시간」).
  const dd = day ? Math.round((at(day).getTime() - at(today).getTime()) / 864e5) : null;
  const dtext = dd === null ? "" : dd === 0 ? "오늘" : dd > 0 ? `D-${dd}` : `${-dd}일 지남`;
  const len = x.kind === "event" && x.start && x.end ? mins(x.end) - mins(x.start) : 0;
  const ltext = len > 0 ? (len % 60 ? (len > 60 ? `${Math.floor(len / 60)}시간 ${len % 60}분` : `${len}분`) : `${len / 60}시간`) : "";
  const now = !day ? "날짜 없음" : `${fd(day)} ${x.kind === "event" ? (x.start ? `${x.start}${x.end ? "–" + x.end : ""}` : "종일") : x.dueTime ? `${x.dueTime}까지` : "까지"}`;
  const small = [dtext, ltext].filter(Boolean).join(" · ");
  const lead = (r: string) => {
    if (!day || !time || r.slice(0, 10) !== day) return esc(remLabel(r, day));
    const n = mins(time) - mins(r.slice(11));
    return n === 0 ? "정각" : n > 0 && n < 60 ? `${n}분 전` : n > 0 && n % 60 === 0 ? `${n / 60}시간 전` : r.slice(11);
  };
  const rems = x.reminders.map(lead).join(" · ");
  return fold(ctx, "when", x.kind === "event" ? "언제" : "마감", `<b>${esc(now)}</b>${small ? `<small>${esc(small)}</small>` : ""}`, `
    <input class="pwhen" data-df="when" placeholder="내일 3교시 · 다음 주 화 4시처럼 쓰기" autocomplete="off" spellcheck="false" aria-label="날짜와 시각을 말로">
    <div class="prow">${quickRow}</div>
    ${cal}
    <div class="drow">${timeIn}${sel}</div>
    <div class="prow">${lens}${chip("data-dnotime", x.kind === "event" ? "종일" : "시각 없음", !time)}</div>`) +
    fold(ctx, "rem", "알림", rems || "없음", `${alarm}
    <div class="prow">${!day ? "마감 날짜를 먼저 정하세요" : !time ? "" : [5,10,30,60].map(n => `<button type="button" class="pk" data-fast-rem="${n}">${n}분 전</button>`).join("")}</div>`, !rems);
}
const mins = (hm: string) => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);

export function detailHTML(ctx: Ctx, id: string, fd: (k: string) => string, month?: string, today?: string, side = false): string {
  const x = findEntry(ctx.s, id) as Entry | undefined;
  if (!x || x.gone) return "";
  const seg = (attr: string, opts: [string, string][], on: string) => `<span class="dseg" role="group">${opts.map(([v, t]) => `<button type="button" ${attr}="${v}" class="${v === on ? "on" : ""}" aria-pressed="${v === on}">${t}</button>`).join("")}</span>`;
  const rows: string[] = [];
  // 끝냄 is the box by the title (Todoist, Apple 미리 알림): never mistaken for closing the panel (2026-10-29).
  const box = x.kind === "task" ? `<button type="button" class="dchk ${x.done ? "on" : ""}" data-tdone="${x.id}" role="checkbox" aria-checked="${x.done}" title="${x.done ? "끝냄 취소" : "끝냄으로 체크"}" aria-label="끝냄">${x.done ? "✓" : ""}</button>` : "";
  rows.push(`<div class="dtitle">${box}<textarea class="d-title" data-df="title" rows="2" aria-label="제목" spellcheck="false">${esc(x.title)}</textarea></div>`);
  if (x.review?.length) rows.push(`<div class="dwarn">※ ${esc(x.review.join(" · "))}</div>`);
  if (x.suggest?.length) rows.push(`<div class="doffer">${aiOffer(x, fd)}</div>`);
  if (x.kind === "event" || x.kind === "task") {
    const day = x.kind === "event" ? x.date : x.due;
    const alarm = `<span class="drem">${x.reminders.map((r, i) => `<span class="dchip">${esc(remLabel(r, day))}<button type="button" data-drem="${i}" title="이 알림 지우기" aria-label="알림 지우기">×</button></span>`).join("")}<input data-df="rem" placeholder="${(x.kind === "event" ? x.start : x.dueTime) ? "+ 15:30 · 30분 전 · 하루 전" : "+ 알림 시각"}" autocomplete="off" spellcheck="false" aria-label="알림 더하기"></span>`;
    const t = today ?? day;
    rows.push(whenHTML(ctx, x, month ?? (x.kind === "task" && x.noDue ? t : day).slice(0, 7), t, fd, !!ctx.open?.has("dcal"), alarm));
  } else if (x.kind === "period") {
    rows.push(`<div class="dl flat"><span class="dk">기간</span><span class="drow"><input type="date" data-df="from" value="${x.from}" aria-label="시작"><span>~</span><input type="date" data-df="to" value="${x.to}" aria-label="끝"></span></div>`);
  }
  const star = x.star ?? 0;
  const AREA = { school: "학교", outside: "외부", personal: "개인" } as const;
  const kept: string[] = [];   // 값이 있는 줄
  const more: string[] = [];   // 비어 있는 것: 아래 「더하기」
  const put = (key: string, label: string, value: string, body: string) => {
    if (value || isOpen(ctx, key)) kept.push(fold(ctx, key, label, value || "없음", body, !value));
    else more.push(`<button type="button" class="dadd" data-dadd="${key}">＋ ${label}</button>`);
  };
  if (x.kind === "note") {
    const tags = tagsOf(x);
    kept.push(`<div class="dl flat"><span class="dk">태그</span><span class="drem">${tags.map((t) => `<span class="dchip">#${esc(t)}<button type="button" data-dtagdel="${esc(t)}" title="태그 지우기" aria-label="태그 지우기">×</button></span>`).join("")}<input data-df="tag" placeholder="+ 태그" autocomplete="off" spellcheck="false" aria-label="태그 더하기"></span></div>`);
  }
  kept.push(`<div class="dl flat"><span class="dk">중요</span><span class="dstars" role="group">${[0, 1, 2].map((n) => `<button type="button" data-dstar="${n}" class="${n === star ? "on" : ""} s${n}" aria-pressed="${n === star}">${["보통", "★ 중요", "★ 아주 중요"][n]}</button>`).join("")}</span></div>`);
  if (x.kind === "task") kept.push(`<div class="dl flat subs">${`<div class="df col"><span class="dl2">하위 단계 ${x.subs.length ? `${x.subs.filter((t) => t.done).length}/${x.subs.length}` : ""}</span><div class="dsubs">${x.subs.map((t, i) => `<div class="dsub ${t.done ? "done" : ""}"><span class="bx" data-sub="${x.id}:${i}" role="checkbox" aria-checked="${t.done}" tabindex="0">${t.done ? "✓" : ""}</span><span class="st">${esc(t.title)}${t.ai ? '<span class="aisug">AI 제안</span>' : ""}</span>${i ? `<button type="button" data-dsubup="${i}" title="위로" aria-label="위로">↑</button>` : ""}<button type="button" data-dsubdel="${i}" title="지우기" aria-label="하위 단계 지우기">×</button></div>`).join("")}<input class="subadd on" data-subadd="${x.id}" placeholder="+ 하위 단계" aria-label="하위 단계 추가">${x.subs.some((t) => t.ai) ? '<button type="button" class="mini" data-dsubai>제안 단계 모두 지우기</button>' : ""}</div></div>`}</div>`);
  kept.push(`<div class="dl flat memo"><span class="dk">메모</span><textarea data-df="details" rows="${Math.min(6, Math.max(1, (x.details ?? "").split("\n").length))}" placeholder="메모 쓰기" spellcheck="false">${esc(x.details ?? "")}</textarea></div>`);
  put("area", "영역", x.area !== "school" ? AREA[x.area] : "", seg("data-darea", [["school", "학교"], ["outside", "외부"], ["personal", "개인"]], x.area));
  if (x.kind !== "note") {
    const ls = x.links ?? [];
    put("link", "링크·파일", ls.length ? esc(linkName(ls[0])) + (ls.length > 1 ? ` 외 ${ls.length - 1}` : "") : "", `<div class="dlinks"><div class="dlk">${ls.map((l, i) => `<span class="dchip dlc"><button type="button" class="dlo" data-lopen="${i}" title="${esc(l.href)} · 누르면 열림">${linkIcon(l.href)}<span>${esc(linkName(l))}</span></button><button type="button" data-ldel="${i}" title="떼기" aria-label="떼기">×</button></span>`).join("")}<span class="dladd"><input data-df="link" placeholder="링크 붙여넣기 · 파일을 끌어 놓기" autocomplete="off" spellcheck="false" aria-label="링크·파일 붙이기">${ctx.canPick ? '<button type="button" class="mini" data-lpick>파일 고르기</button>' : ""}</span></div></div>`);
  }
  if (x.kind === "task") put("wait", "기다림", esc(x.wait ?? ""), `<input data-df="wait" value="${esc(x.wait ?? "")}" placeholder="먼저 있어야 할 일" autocomplete="off" spellcheck="false">`);
  if (x.kind !== "note") put("short", "띠 이름", esc(x.short ?? ""), `<input class="d-short" data-df="short" value="${esc(x.short ?? "")}" maxlength="10" placeholder="비우면 제목 앞 6글자" aria-label="띠 이름" spellcheck="false">`);
  rows.push(...kept, `<div class="dmore">${more.join("")}</div>`);
  // 출처: folded to one line (the words said open under it).
  const said = originText(ctx, x.id);
  const from = `출처 · ${esc(x.source)} · ${esc(fd(x.createdAt.slice(0, 10)))} ${esc(x.createdAt.slice(11, 16))}`;
  rows.push(said && said !== x.title ? `<details class="dsrc"><summary>${from}</summary><div class="dsaid">「${esc(said)}」</div></details>` : `<div class="dsrc">${from}</div>`);
  const b = (attr: string, label: string, icon: string) => `<button type="button" class="ib" ${attr} title="${label}" aria-label="${label}">${icon}<span>${label}</span></button>`;
  const acts = [
    x.kind !== "note" ? b(`data-moveto="${x.id}"`, "날짜 옮기기", ICON.move) : b(`data-convert="event|d|${x.id}"`, "일정으로", ICON.cal) + b(`data-convert="task|d|${x.id}"`, "할 일로", ICON.todo),
    (x.kind === "event" && x.start) || (x.kind === "task" && x.dueTime) ? b(`data-droutine="${x.id}"`, "루틴으로", ICON.swap) : "",
    b(`data-ddup="${x.id}"`, "복제", ICON.copy),
    b(`data-no="${x.id}"`, "지우기", ICON.x)
  ].filter(Boolean);
  // 종류 (일정 · 할 일) sits in the top line; 기간 · 기억 just say what they are.
  const kind = x.kind === "event" || x.kind === "task" ? seg("data-dkind", [["event", "일정"], ["task", "할 일"]], x.kind) : `<b>${KIND[x.kind]}</b>`;
  // Over the chat panel, closing it brings the chat back (11-02 사용자: 「어떻게 해야 다시 대화창으로」).
  const ok = x.kind === "event" && x.provisional;
  return `<div class="dph"><button type="button" class="dback" data-dclose title="닫기 (Esc)">${side ? "← 대화로" : "닫기"}</button>${kind}${x.draft ? '<span class="dr">초안</span>' : ""}
      <details class="dmenu"><summary aria-label="더보기" title="더보기">⋯</summary><div>${acts.join("")}</div></details></div>
    <div class="dbody">${rows.join("")}<div class="dfoot">✓ 자동 저장 · ⌘Z로 되돌리기</div></div>
    ${ok ? `<div class="dacts"><button type="button" class="dok" data-ok="${x.id}">이 일정으로 확정</button></div>` : ""}`;
}
