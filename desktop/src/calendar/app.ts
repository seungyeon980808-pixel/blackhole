import { alarmSummary, requestedDays, explicitAlarm } from "./intake-check";
import { captureRedo, dayOf, insertCopy, place, plusWeek, restoreRow, type Timed } from "./edit-operations";
/**
 * mountBlackhole: the calendar app (month · week · day, composer, chat, alarms, print).
 * Platform work goes through the adapter, so this module runs unchanged in the desktop
 * window, a browser and the phone WebView.
 */
import { AnalyzeError, type AnalyzeInput, type BlackholeAdapter, type RoutePart, type BoardOptions, type AiProvider, type ClaudeStatus, type DeskStatus, type GoogleCalendars, type InboxStatus, type MessengerStatus, type PutItem } from "./adapter";
import { looksSecret } from "./secret";
import { answer as answerQuestion, AskIndex, checkLines, classify, docsOf, gather, keepInSpan, KIND_LABEL, lineOf, wantsAll, wantsRoute, whenOf, WINDOWS, type AskDoc, type AskHit, type AskSources } from "./ask";
import { addDays, DOW_MON, fromStamp, hm, mins, mon0, nowHM, pad, parseDay, stamp, ymd } from "./dates";
import { FcHost } from "./fc";
import { asLink, linkName, normalizeState, sharedFrom, TEXT_SIZES, type CalEvent, type CalendarState, type Routine, type ChatKind, type ChatMessage, type Entry, type Memo, type Period, type Task, type SharedCalendar, type SpokenSetting, type ThemeName, type UserAction } from "./model";
import { startRecording, type Recording } from "./recorder";
import { isFiller, isSimpleCertain, memoDraft, needsAi, parseDraft, parseRule, singleTime, spokenDays, timeRange, timeWords } from "./rules";
import { seedState } from "./samples";
import {
  anchorRelativeDates, applyAction, cancelEntry, describe, type Applied, draftFromText, draftsOf, findEntry, log, markFired, missedAlarms, newId, refineDrafts, rekey, retimeReminders, upcomingAlarms, type Alarm,
  liveEvents,
} from "./store";
import { focusView } from "./views/focus";
import { EFFORTS, effortOf, hourPieces, isUrgent, phoneToday, priorityView, rowBox, todayView, type TodayOpts } from "./views/today";
import { checksBar, dictationFixes, duplicates, ICON, linkIcon, memoList, memoRows, resultCard, tipHTML, type Ctx, type ThemeView, type ViewName } from "./views/common";
import { detailHTML } from "./views/detail";
import { cleanTag, isClassTag, liveNotes, ruleTags, tagsOf, untaggedLines } from "./tags";
import { doc, printSheet } from "./views/doc";
import { glass } from "./views/glass";

export interface MountOptions {
  now?: () => Date;
  /** Seed fake data when nothing is stored (default true). */
  seed?: boolean;
}

export interface BlackholeApp {
  readonly state: CalendarState;
  /** Milliseconds from the last 「넣기」 to its draft being on screen. */
  readonly lastDraftMs: number | null;
  submitText(text: string, src?: string): Promise<void>;
  submitFile(name: string, bytes: Uint8Array, kind?: ChatKind): Promise<void>;
  setView(view: ViewName, day?: string): void;
  setTheme(theme: ThemeName, mode?: "dark" | "light"): void;
  fireAlarm(alarm: Alarm): void;
  /** Run the inbox/draft/phone pulls now (they also run on timers). */
  poll(): Promise<void>;
  render(): void;
  destroy(): void;
}

const THEMES: Record<ThemeName, ThemeView> = { glass, doc };
const COMPACT = 760;
/** The calendar keeps at least this width beside the chat panel; narrower, the chat becomes a drawer from the right. */
export const CONTENT_MIN = 850;
const PANEL_MIN = 280;
const PANEL_MAX = 560;
const CHAT_NOISE = /^(?:초안 \d+건을 AI가 다듬었어요\.?\s*|\d+건 (?:더 )?넣었어요\.?\s*)+/;
/** Messages drawn in the chat (older ones stay saved). */
const CHAT_SHOWN = 200;
/** Worker codes that mean 「the analyzer is not available now」, not 「this input failed」. */
const WAITING_CODES = ["API_KEY_MISSING", "API_BILLING", "RUNNER_UNAVAILABLE", "MODEL_MISSING", "STT_UNAVAILABLE"];
/** Minimum time between two writes of the Drive 「달력.json」. */
export const SHARE_GAP_MS = 10_000;

/**
 * A failure shown to the user as one Korean line, 「원인 · 할 일」. Messages that are already Korean
 * stay; raw OS / network errors (English) are explained; anything else gets a short detail.
 */
export function friendlyError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  if (/[가-힣]/.test(raw)) return raw;
  if (/permission denied|operation not permitted|not authorized|os error (1|13)\b/i.test(raw)) return "권한이 없음 · 시스템 설정 › 개인정보 보호 및 보안에서 블랙홀을 허용해 주세요";
  if (/no space left|os error 28\b/i.test(raw)) return "디스크 공간이 부족함 · 공간을 비우고 다시 해 주세요";
  if (/no such file|not found|os error 2\b/i.test(raw)) return "파일이나 폴더를 찾지 못함 · 설정에서 폴더를 다시 골라 주세요";
  if (/dns|resolve|network|offline|timed out|timeout|connection (refused|reset)|failed to fetch/i.test(raw)) return "인터넷 연결 없음 · 연결되면 자동으로 다시 합니다";
  const detail = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
  return `처리하지 못함 · 다시 해 보고, 계속되면 블랙홀을 다시 열어 주세요${detail ? ` (${detail})` : ""}`;
}

/** 은/는 after a Korean word (「화면은」 「글자 크기는」). */
const topic = (w: string) => {
  const c = w.charCodeAt(w.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0 ? "은" : "는";
};
/** 「크게」 for 115 (설정 names), else 「120%」. */
const sizeName = (n: number) => TEXT_SIZES.find(([x]) => x === n)?.[1] ?? `${n}%`;

const MOVE_RE = /^(.+?)\s*(?:을|를|은|는|도)?\s*((?:다음\s*주\s*)?[월화수목금토일]요일|내일|모레|글피|다음\s*주|\d{1,2}월\s*\d{1,2}일|\d{1,2}일|\d{1,2}\/\d{1,2})\s*(?:로|으로|에)\s*(?:옮겨|옮기기|옮겨\s*줘|미뤄|미뤄\s*줘|미루기|바꿔|변경|이동)/;
// 「학년 협의회 4시로 변경」 「치과 내일 3시 반으로 옮겨」: a time too (the AI made a second 「시간 변경」 event).
const RETIME_RE = /^(.+?)\s*(?:을|를|은|는|도)?\s*(?:((?:다음\s*주\s*)?[월화수목금토일]요일|내일|모레|글피|\d{1,2}월\s*\d{1,2}일|\d{1,2}일|\d{1,2}\/\d{1,2})\s*)?((?:오전|오후|아침|저녁|밤)?\s*\d{1,2}\s*시(?:\s*\d{1,2}\s*분|\s*반)?|\d{1,2}:\d{2})\s*(?:로|으로)\s*(?:옮겨|옮기기|미뤄|미루기|바꿔|변경|이동|당겨)/;

export async function mountBlackhole(root: HTMLElement, adapter: BlackholeAdapter, options: MountOptions = {}): Promise<BlackholeApp> {
  const clock = options.now ?? (() => new Date());
  // Not read (a disk error) or not a calendar: start empty but never save over the file
  // (an empty save would replace everything); the line at the top says so.
  let unreadable: string | null = null;
  const raw = await adapter.load().catch((e: unknown) => ((unreadable = friendlyError(e)), null));
  const stored = normalizeState(raw);
  if (raw !== null && raw !== undefined && !stored) unreadable = "달력 파일을 읽지 못함";
  /** 「깨진 달력 파일을 백업(달력-2026-10-31.json)으로 되살림」 (Mac). */
  const restoredFrom = typeof (raw as { restoredFrom?: unknown } | null)?.restoredFrom === "string" ? (raw as { restoredFrom: string }).restoredFrom : null;
  // Sample data only for a browser preview that asks for it (seed: true); the app starts empty.
  const s: CalendarState = stored ?? (options.seed === true ? seedState(clock()) : normalizeState({ schemaVersion: 1 })!);
  // 「대의원회 일주일 전」 to-dos that came in before their appointment did: count them now.
  anchorRelativeDates(s, clock());

  let view: ViewName = "day";
  try {
    const v = localStorage.getItem("bh-view");
    if (v === "month" || v === "week" || v === "day" || v === "memo" || v === "pri") view = v;
  } catch {
    /* private storage: start on the day view */
  }
  let cur = parseDay(ymd(clock()));
  let chatOpen = false;
  let settingsOpen = false;
  let busy = 0;
  let recording: Recording | null = null;
  let inbox: InboxStatus = { available: false, enabled: false, root: "", lastScanAt: null, lastError: null, running: false };
  const alarmQueue: Alarm[] = [];
  let alarmOn: Alarm | null = null;
  let selfRing = false;
  let ringTimer: number | undefined;
  let audio: AudioContext | null = null;
  let lastNowMinute = -1;
  let lastDraftMs: number | null = null;
  /** The day view last drawn: lists keep their scroll only while it stays the same day. */
  let lastRendered = "";
  /** Right-hand chat panel (desktop): open unless the user folded it; width in px. Remembered. */
  const sideCapable = adapter.origin !== "휴대폰";
  let sidePref = true;
  const recommendedPanel = () => Math.min(410, Math.max(290, Math.round(root.clientWidth * .21)));
  let autoPanel = true;
  let panelW = recommendedPanel();
  try {
    sidePref = localStorage.getItem("bh-panel") !== "closed";
    const savedWidth = Number(localStorage.getItem("bh-panel-w"));
    autoPanel = !savedWidth;
    if (savedWidth) panelW = Math.max(PANEL_MIN, Math.min(PANEL_MAX, savedWidth));
  } catch {
    /* defaults */
  }
  let side = false;
  let editing: string | null = null;
  let chatDrawn = -1;
  /** Local answer index: rebuilt when the calendar changed (dataVer) or the sources were re-read. */
  let dataVer = 0;
  let sources: AskSources | null = null;
  let sourcesAt = 0;
  let askCache: { ver: number; idx: AskIndex } | null = null;
  /** 「그대로 두기」 on the dictation-fix question (this device only). */
  const fixSkip = new Set<string>();
  try {
    for (const id of JSON.parse(localStorage.getItem("bh-fixskip") ?? "[]") as string[]) fixSkip.add(id);
  } catch {
    /* none kept */
  }
  /** Lazy folds the user opened (「N개 더」, 「오래 지난 것」); kept for this session. */
  const openFolds = new Set<string>();
  const fcHost = new FcHost();
  const timers: number[] = [];

  const theme = () => THEMES[s.settings.theme];

  // The A4 sheet lives outside the themed root so theme styles never leak into it.
  const printRoot = document.createElement("div");
  printRoot.className = "bh-print";
  printRoot.id = "bhPrint";
  printRoot.hidden = true;
  printRoot.innerHTML = '<div class="mwrap"><div class="mbar"><button class="pbtn" data-doprint>인쇄</button><button class="pbtn" data-closeprint>닫기</button></div><div class="sheet" id="bhSheet"></div></div>';
  document.body.appendChild(printRoot);
  printRoot.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest("[data-doprint]")) void adapter.print();
    else if (t.closest("[data-closeprint]") || t === printRoot) printRoot.hidden = true;
  });

  let shareLine = "";
  let gcal: GoogleCalendars | null = null;
  let board: BoardOptions | null = null;
  let messenger: MessengerStatus | null = null;
  /** The last words pasted into the input box (see ownWords). */
  let pastedText = "";
  let claude: ClaudeStatus | null = null;
  let claudeLine = "";
  let providerDraft: AiProvider | null = null;
  let aiBusy = false;
  let checkingProvider: AiProvider | null = null;
  const aiChecks = new Map<string, { ok: boolean; message: string; time: string }>();
  function showService() {
    const button = root.querySelector<HTMLButtonElement>("[data-service]");
    if (!button) return;
    const provider = claude?.analyzer ?? "";
    const check = aiChecks.get(provider);
    const name = provider === "local" ? "로컬" : services[provider as AiProvider]?.label ?? "AI";
    const offline = navigator.onLine === false;
    const spent = !!claude?.budgetUsd && claude.monthUsd >= claude.budgetUsd;
    const label = !claude ? "상태 확인" : provider === "local" ? "사용 중" :
      offline ? "오프라인" : !claude.hasKey ? "키 필요" : spent ? "예산 소진" :
      checkingProvider === provider ? "확인 중" : !check ? "키 저장됨" :
      check.ok ? `확인 ${check.time}` : "확인 필요";
    button.textContent = `${name} · ${label}`;
    button.setAttribute("aria-label",button.textContent+" · AI 설정");
    button.title = [button.textContent, claude?.model, check?.message, "AI 서비스 선택 및 연결 확인"].filter(Boolean).join(" · ");
    button.dataset.state = !claude || provider === "local" ? "idle" :
      offline || !claude.hasKey || spent || check?.ok === false ? "warn" :
      check?.ok ? "ok" : "idle";
  }
  function openService() {
    if (!adapter.claude) return;
    closeFind();
    if (settingsOpen && setGroup === "ai") {
      root.querySelector<HTMLElement>('[data-setg="ai"]')?.focus();
      return;
    }
    resetAiPanel();
    settingsOpen = true;
    setGroup = "ai";
    renderSettings();
    root.querySelector<HTMLElement>('[data-setg="ai"]')?.focus();
    if (!claude) void loadCalendars();
  }
  let aiConfirmClear = false;
  const services = {
    claude: { label: "Claude", model: "Claude", url: "https://console.anthropic.com/settings/keys" },
    deepseek: { label: "DeepSeek", model: "DeepSeek Flash", url: "https://platform.deepseek.com/api_keys" },
    gemini: { label: "Gemini", model: "Gemini 3.5 Flash-Lite", url: "https://aistudio.google.com/apikey" }
  };
  const chosenProvider = (): AiProvider => providerDraft ?? (claude?.analyzer === "deepseek" || claude?.analyzer === "gemini" ? claude.analyzer : "claude");
  function resetAiPanel() {
    const input = root.querySelector<HTMLInputElement>("[data-claude-key]");
    if (input) input.value = "";
    providerDraft = null;
    aiConfirmClear = false;
    claudeLine = "";
  }
  let desk: DeskStatus | null = null;
  let deskLine = "";
  let guideOpen = false;
  /** The open group in 설정 (only one at a time). */
  let setGroup: string | null = null;
  /** The card shown over the day band. */
  let popId: { id: string; x: number; y: number } | null = null;
  /** The entry open in the 상세 편집 panel (where the chat panel sits). */
  let detailId: string | null = null;
  /** The month the 상세 편집 date picker shows (null: the entry's own month). */
  let detailMonth: string | null = null;
  /** 오늘 화면: 업무 08–17 / 하루 전체, and the to-do filter chip (both remembered). */
  let focusedDay = false;
  const today: TodayOpts = { range: "work", filter: "all", upRange: 60 };
  try { today.usedGrid = localStorage.getItem("bh-grid-used")==="1"; } catch {}
  try {
    today.school = !adapter.recordAction && localStorage.getItem("bh-school") === "on";
    if (localStorage.getItem("bh-dayrange") === "all") today.range = "all";
    const ur = Number(localStorage.getItem("bh-uprange"));
    if (ur === 30 || ur === 120) today.upRange = ur;
    const us = localStorage.getItem("bh-upstars");
    if (us === "1" || us === "2") today.upStars = Number(us) as 1 | 2;
  } catch {
    /* default */
  }
  /** The entry last clicked or hovered (⌥←/⌥→ move it a day). */
  let picked: string | null = null;
  /** 할 일 묶기: to-dos picked with ⌘-click (11-02). */
  const mergeSel = new Set<string>();
  /** The 「기억」 find box. */
  let memoQuery = "";
  /** 기억 보기: 날짜별/주제별 (remembered), the tags chosen to filter, the tag being renamed. */
  const memo: { mode: "date" | "topic"; tags: string[]; edit: string | null; ai: boolean; busy: boolean } = { mode: "date", tags: [], edit: null, ai: !!adapter.tagMemos, busy: false };
  try {
    if (localStorage.getItem("bh-memomode") === "topic") memo.mode = "topic";
  } catch {
    /* private storage */
  }
  let guideLines: Record<string, string> = {};
  let toastTimer: number | undefined;
  /** ⌘Z: the last hand-made changes, newest last (check · uncheck · cancel · a new entry). */
  type Change = { label: string; run: () => void };
  const undoStack: Change[] = [];
  const redoStack: { undo: Change; apply: () => void }[] = [];
  function record(change: Change): void {
    redoStack.length = 0;
    undoStack.push(change);
    if (undoStack.length > 30) undoStack.shift();
  }
  /** A sentence waiting for 「비밀로 저장할까요?」. */
  let secretAsk: string | null = null;
  /** 「알람 시험」 alarms, scheduled with the real ones. */
  const testAlarms: Alarm[] = [];
  const loadCalendars = () =>
    Promise.all([adapter.googleCalendars?.(), adapter.board?.(), adapter.messenger?.(), adapter.claude?.().catch(() => null), adapter.desk?.().catch(() => null)]).then(([g, b, m, c, d]) => {
      gcal = g ?? null;
      board = b ?? null;
      messenger = m ?? null;
      if (c && claude && (c.model !== claude.model || c.hasKey !== claude.hasKey)) aiChecks.delete(c.analyzer);
      claude = c ?? null;
      showService();
      desk = d ?? desk;
      if (settingsOpen) refreshSettings();
      if (guideOpen) renderGuide();
    });
  (window as unknown as { blackholeCalendars?: () => void }).blackholeCalendars = () => void loadCalendars();
  let shareTimer: number | undefined;
  let lastShared = "";
  let lastSharedAt = 0;
  /**
   * The Drive copy is written only when its content (not exportedAt) changed, and at most once
   * per SHARE_GAP_MS: every write makes Google Drive re-sync the file (CPU on the Mac).
   */
  const publishNow = () => {
    shareTimer = undefined;
    if (saveProblem || pendingWrites) return;
    const shared = sharedFrom(s, stamp(clock()));
    const body = JSON.stringify({ ...shared, exportedAt: "" });
    if (body === lastShared) return;
    lastShared = body;
    lastSharedAt = Date.now();
    void adapter.publishShared!(shared).then((line) => (shareLine = line), (e: unknown) => {
      shareLine = friendlyError(e);
      lastShared = "";
    });
  };
  // Serialize writes. Keep the working copy and the last durable alarms after a failure.
  let writeTail = Promise.resolve();
  let pendingWrites = 0;
  let savedTimer = 0;
  let alarmsPending = false;
  let saveProblem = "";
  function showSaveProblem(): void {
    const banner = root.querySelector<HTMLElement>("#bhUnsaved");
    if (!banner) return;
    banner.hidden = !saveProblem;
    banner.querySelector("span")!.textContent = saveProblem;
    banner.querySelector("button")!.hidden = !!unreadable;
  }
  function persist(): Promise<void> {
    pendingWrites++;
    writeTail = writeTail.then(async () => {
      try {
        if (unreadable) throw new Error(unreadable);
        await adapter.save(s);
        saveProblem = "";
        const saved = root.querySelector<HTMLElement>("[data-save-state]");
        if (saved && pendingWrites === 1) {
          saved.textContent = "저장됨";
          window.clearTimeout(savedTimer);
          savedTimer = window.setTimeout(() => { saved.textContent = ""; },1800);
        }
      } catch (e) {
        saveProblem = unreadable ? "저장 중지 · 파일을 확인하고 앱을 다시 열어 주세요" :
          "저장 실패 · 변경 내용이 이 창에만 있어요. 닫기 전에 다시 저장하세요. " + friendlyError(e);
        const saved = root.querySelector<HTMLElement>("[data-save-state]");
        if (saved) saved.textContent = "";
        const box = root.querySelector<HTMLElement>("#bhToast");
        if (box) box.hidden = true;
      } finally {
        pendingWrites--;
        showSaveProblem();
        if (alarmsPending && !pendingWrites && !saveProblem) syncAlarms();
      }
    });
    return writeTail;
  }
  const save = async () => {
    dataVer++;
    await persist();
    if (saveProblem || pendingWrites) return;
    if (adapter.publishShared && s.settings.sharePhone && shareTimer === undefined) {
      const wait = Math.max(1500, lastSharedAt + SHARE_GAP_MS - Date.now());
      shareTimer = window.setTimeout(publishNow, wait);
    }
  };

  function ctx(): Ctx {
    const now = clock();
    return {
      s, cur, view, now,
      today: ymd(now),
      nowM: now.getHours() * 60 + now.getMinutes(),
      connection: adapter.connection,
      inboxLine: inbox.available ? (inbox.enabled ? `인박스 처리 켜짐${inbox.lastError ? " · 오류" : ""}` : "인박스 처리 꺼짐") : "",
      recording: !!recording,
      busy: busy > 0,
      open: openFolds,
      canPick: !!adapter.pickFile,
      sel: mergeSel,
      fixSkip,
      editing,
      canEdit: !adapter.recordAction,
      side,
      memo,
      hint: adapter.origin === "휴대폰" ? "쓰고 보내기 — 「내일 3시 치과」" : adapter.onPut ? (side ? "넣기·묻기 · Enter" : "넣기·묻기 — 「내일 3시 치과」, 「치과 언제야?」 · 파일은 끌어 놓기, 사진은 ⌘V") : "넣기·묻기 — 「내일 3시 치과」, 「치과 언제야?」"
    };
  }

  /* ---------- shell ---------- */

  function buildShell(): void {
    fcHost.destroy();
    const c = ctx();
    root.className = `bh ${s.settings.theme}`;
    root.dataset.mode = s.settings.theme === "glass" ? s.settings.mode : "light";
    applyLook();
    applyZoom();
    void adapter.setLook?.(s.settings.theme, s.settings.mode).catch(() => undefined);
    root.innerHTML = `${theme().shell(c)}
      <section class="chatsheet" id="bhChat" aria-label="대화 기록"><div class="resizer" data-resize role="separator" aria-orientation="vertical" aria-label="대화 패널 폭" tabindex="0"></div><div class="grab" data-drag="close" role="button" tabindex="0" aria-label="대화 기록 닫기"><i></i></div><div class="sheethead">대화 기록</div><div class="panelbar"><b>대화</b><span class="sp"></span>${adapter.claude && !adapter.recordAction ? '<button type="button" data-service aria-haspopup="dialog">AI 설정</button>' : ""}<button class="ib" data-panel="close" title="대화 접기 (⌘L)" aria-label="대화 패널 접기">${ICON.fold}</button></div><div id="bhChecks"></div><div class="thread" id="bhThread" aria-live="polite"></div><div class="sheetcomp" id="bhChatComp"></div></section>
      <div class="settings" id="bhSettings" role="dialog" aria-label="설정" hidden></div>
      <div class="settings guide" id="bhGuide" role="dialog" aria-label="처음 쓰기" hidden></div>
      <div class="alarm" id="bhAlarm" aria-live="assertive"></div>
      <div id="bhUnsaved" role="alert" hidden><span></span><button data-retry-save>다시 저장</button></div>
      <div class="toast" id="bhToast" role="status" aria-live="polite" hidden></div>
      <div class="pop" id="bhPop" role="dialog" aria-label="항목" hidden></div>
      <aside class="dpanel" id="bhDetail" role="dialog" aria-label="상세 편집" hidden></aside>
      <div class="tip" id="bhTip" role="tooltip" hidden></div>
      <div class="ctxm" id="bhCtx" role="menu" aria-label="날짜 옮기기" hidden></div>
      <div class="ctxm pick" id="bhPick" role="dialog" aria-label="날짜 고르기" hidden></div>
      <div class="findres" id="bhFindRes" role="listbox" aria-label="찾은 것" hidden></div>
      <input type="file" id="bhFile" hidden accept="image/*,.heic,.pdf,.hwp,.hwpx,.docx,.xlsx,.txt,.md,.csv,.wav">`;
    if (!adapter.recordAction) {
      root.querySelector("[data-print]")?.insertAdjacentHTML("beforebegin",
        `<button class="${s.settings.theme === "glass" ? "nb" : "btn"}" data-new-event aria-haspopup="dialog" aria-label="일정 추가" title="일정 추가 (⇧⌘N)">＋<span>일정</span></button>`);
    }
    if (!adapter.recordAction) {
      const print = root.querySelector<HTMLButtonElement>("[data-print]")!;
      print.insertAdjacentHTML("beforebegin", `<button type="button" class="more-trigger ${print.className}" data-more aria-expanded="false" aria-controls="bhMore" title="더보기 · 인쇄 및 명령" aria-label="더보기">⋯</button>`);
      root.insertAdjacentHTML("beforeend", `<div id="bhMore" role="group" aria-label="더보기" hidden>
        <button data-focus-day>집중 모드</button>
        <button data-school-settings>학교 시간 설정</button>
        <button data-commands>명령 검색 <kbd>⌘K</kbd></button>
        ${adapter.claude ? '<button data-ai-settings>AI 설정 및 연결 확인</button>' : ""}
        <button data-rebalance>대화창 추천 너비 복원</button>
      </div>`);
      root.querySelector(".find")?.insertAdjacentHTML("afterend", '<span data-save-state role="status"></span>');
      print.className = "";
      print.innerHTML = "인쇄 <kbd>⌘P</kbd>";
      root.querySelector("#bhMore")!.prepend(print);
    }
    if (sideCapable) {
      // 「대화」 in the header: shows the folded panel again (the panel has 「접기」 itself).
      const set = root.querySelector<HTMLElement>("[data-settings]");
      set?.insertAdjacentHTML("beforebegin", `<button class="${set.className}" data-panel="open" title="대화 펴기 (⌘L)" aria-label="대화 펴기">${set.classList.contains("ibn") ? ICON.chat : "대화"}</button>`);
    }
    side = sideOn();
    renderComposer();
    render();
    // The calendar box changes width with the panel (open, fold, drag): FullCalendar follows.
    mainObserver?.disconnect();
    const main = root.querySelector<HTMLElement>("#bhMain");
    if (main && typeof ResizeObserver !== "undefined") {
      mainObserver = new ResizeObserver(() => { fcHost.resize(); if (dayFits() !== today.even) render(); });
      mainObserver.observe(main);
    }
  }
  let mainObserver: ResizeObserver | undefined;
  /** Equal hours whenever the most crowded one still shows its words (25px a box); else the rows follow what they hold. */
  function dayFits(): boolean | undefined {
    const grid = root.querySelector<HTMLElement>(".dtgw > .dtg");
    if (!grid || grid.querySelector(".newev, .ghost, .drag")) return today.even;
    return (grid.parentElement!.clientHeight - 38) / grid.dataset.w!.split(",").length / Number(grid.dataset.crowd) >= 25;
  }

  /** The chat panel is on the right when the window is wide enough and the user did not fold it. */
  /** Room for the panel beside a calendar of at least CONTENT_MIN. */
  function wideEnough(): boolean {
    return root.clientWidth - panelW >= CONTENT_MIN;
  }

  function sideOn(): boolean {
    // The 상세 편집 panel takes the chat panel's place: a folded chat makes room for it while it is open.
    return sideCapable && !focusedDay && (sidePref || detailId !== null) && wideEnough();
  }

  /** Opens (id) or closes (null) the 상세 편집 panel; a folded chat panel's room opens and closes with it. */
  let compactAt: DOMRect | null = null;
  /** One row of the panel is open at a time (「언제」, 「알림」 …). */
  function openDetailRow(key: string | null): void {
    for (const k of [...openFolds]) if (k.startsWith("d:")) openFolds.delete(k);
    if (key) openFolds.add(`d:${key}`);
  }
  function setDetail(id: string | null): void {
    if (!id) compactAt = null;
    if (id !== detailId) {
      detailMonth = null;
      openDetailRow(null);
    }
    detailId = id;
    if (sideCapable && !sidePref && !focusedDay) relayout();
    else renderDetail();
  }

  function setSidePref(open: boolean): void {
    sidePref = open;
    try {
      localStorage.setItem("bh-panel", open ? "open" : "closed");
    } catch {
      /* not kept */
    }
    relayout();
    if (side) root.querySelector<HTMLInputElement>("#bhIn")?.focus();
  }

  /** Side or bottom: the input moves with it (same id, same text). */
  function relayout(): void {
    const next = sideOn();
    if (next === side) return render();
    side = next;
    chatDrawn = -1;
    renderComposer();
    render();
  }

  /** 글자 크기: the whole page zooms (Mac), so the layout reflows as at a narrower window. */
  function applyZoom(): void {
    if (!adapter.setZoom) return;
    void adapter.setZoom((s.settings.textSize ?? 100) / 100).then(() => window.setTimeout(() => (sideOn() !== side ? relayout() : render()), 50), () => undefined);
  }
  /** The next step up (1) or down (-1) from the size now; it stays at the ends. */
  function stepSize(dir: 1 | -1): number {
    const now = s.settings.textSize ?? 100;
    const sizes = TEXT_SIZES.map(([n]) => n);
    const next = dir > 0 ? sizes.find((n) => n > now) : [...sizes].reverse().find((n) => n < now);
    return next ?? now;
  }
  async function changeSize(dir: 1 | -1 | 0): Promise<void> {
    const n = dir === 0 ? 100 : stepSize(dir);
    if (n === (s.settings.textSize ?? 100)) return toast(dir > 0 ? "이미 가장 큰 글자예요" : dir < 0 ? "이미 가장 작은 글자예요" : "이미 보통 크기예요");
    s.settings.textSize = n;
    applyZoom();
    toast(`글자 ${sizeName(n)}`);
    await save();
    if (settingsOpen) renderSettings();
  }

  /** Glass blur and brightness from 설정 (CSS variables; the 공문서 theme does not use them). */
  function applyLook(): void {
    const { glassBlur, glassBright } = s.settings;
    root.style.setProperty("--bh-blur", `${Math.max(0, Math.min(40, glassBlur))}px`);
    const b = Math.max(-50, Math.min(50, glassBright));
    root.style.setProperty("--bh-veil", b >= 0 ? `rgba(255,255,255,${((b / 50) * 0.35).toFixed(3)})` : `rgba(0,0,0,${((-b / 50) * 0.55).toFixed(3)})`);
  }

  /** The input box grows with what is typed: 1–6 lines, then it scrolls. */
  function growBox(el: HTMLElement): void {
    if (!(el instanceof HTMLTextAreaElement)) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight || line, line * 6 + 10)}px`;
  }

  let drawerDraft = "";
  function renderComposer(): void {
    const c = ctx();
    const comp = root.querySelector<HTMLElement>("#bhComp");
    const chatComp = root.querySelector<HTMLElement>("#bhChatComp");
    const keep = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`)?.value ?? "";
    const v1 = keep("bhIn");
    const v2 = root.querySelector("#bhChatIn") ? keep("bhChatIn") : drawerDraft;
    // Returning from focus or widening the window removes the drawer's second input.
    drawerDraft = side && v1 ? v2 : "";
    // Typing goes on where it was: redrawing the box (busy, a voice button) must not drop the cursor.
    const was = document.activeElement instanceof HTMLTextAreaElement && root.contains(document.activeElement) ? document.activeElement : null;
    const focused = was && (was.id === "bhIn" || was.id === "bhChatIn") ? { id: was.id, at: was.selectionStart, to: was.selectionEnd } : null;
    if (side) {
      // The panel holds the one input; the bottom bar is empty (and hidden).
      if (comp) comp.innerHTML = "";
      if (chatComp) chatComp.innerHTML = theme().composer(c, "bhIn", true);
    } else {
      if (comp) comp.innerHTML = theme().composer(c, "bhIn", false);
      if (chatComp) chatComp.innerHTML = theme().composer(c, "bhChatIn", true);
    }
    const i1 = root.querySelector<HTMLInputElement>("#bhIn");
    const i2 = root.querySelector<HTMLInputElement>("#bhChatIn");
    if (i1) i1.value = side && !v1 ? v2 : v1;
    if (i2) i2.value = v2;
    if (i1) growBox(i1);
    if (i2) growBox(i2);
    const back = focused && root.querySelector<HTMLTextAreaElement>(`#${side && !v1 ? "bhIn" : focused.id}`);
    if (back) {
      back.focus();
      back.setSelectionRange(focused.at, focused.to);
    }
    renderLast();
  }

  /** Quiet but clear: offline, no key, budget used up, inbox trouble (no pop-ups). */
  function quietState(): string {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return adapter.origin === "휴대폰" ? "오프라인 · 연결되면 자동으로 보냄" : "오프라인 · 초안만";
    if (claude && claude.analyzer !== "local") {
      if (!claude.hasKey) return "AI 키 없음 · 초안만";
      if ((claude.budgetUsd ?? 0) > 0 && claude.monthUsd >= (claude.budgetUsd ?? 0)) return "AI 예산 다 씀 · 초안만";
    }
    if (inbox.enabled && inbox.lastError) return "인박스 오류(설정에서 보기)";
    return "";
  }

  function redo(): void {
    const change = redoStack.pop();
    if (!change) return toast("다시 실행할 변경이 없어요");
    change.apply();
    undoStack.push(change.undo);
    void act(() => undefined);
    toast(`다시 실행했어요 · ${change.undo.label}`, undefined, true);
  }

  function undo(): void {
    const u = undoStack.pop();
    if (!u) return toast("되돌릴 것이 없어요");
    redoStack.push({ undo: u, apply: captureRedo(s, u.run) });
    toast(`되돌렸어요: ${u.label}`);
  }

  /**
   * The short note at the bottom (snackbar). With `canUndo` it carries 「되돌리기」 for the newest
   * entry on the undo stack; `undoRef` first puts 「넣기」 of that entry on the stack.
   */
  function toast(msg: string, undoRef?: string, canUndo = !!undoRef): void {
    if (undoRef) {
      const x = findEntry(s, undoRef);
      if (x) record({ label: `「${x.title}」 넣기`, run: () => userAction({ type: "cancel", ref: undoRef }, true, false) });
      else canUndo = false;
      // The chat card (panel) or the line above the input already says it, with its buttons: no second copy.
      const inPanel = side && s.chat.slice(-3).some((m) => m.refs?.includes(undoRef));
      if (x && (inPanel || (!side && !chatOpen && s.log[s.log.length - 1]?.ref === undoRef && root.querySelector("#bhLast")))) {
        renderLast();
        return;
      }
    }
    const el = root.querySelector<HTMLElement>("#bhToast");
    if (!el) return;
    const key = adapter.origin === "휴대폰" ? "" : " ⌘Z";
    el.innerHTML = `<span>${escapeHtml(msg)}</span>${canUndo ? `<a data-undo role="button" tabindex="0">되돌리기${key}</a>` : ""}`;
    el.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (el.hidden = true), canUndo ? 6000 : 3500);
  }

  function renderLast(): void {
    const el = root.querySelector<HTMLElement>("#bhLast");
    if (!el) return;
    if (secretAsk !== null) {
      el.innerHTML = '<b>비밀번호 같아요</b> 키체인에만 둘까요? <a data-secret="yes" role="button" tabindex="0">비밀로 저장</a><a data-secret="no" role="button" tabindex="0">그냥 넣기</a>';
      return;
    }
    const l = s.log[s.log.length - 1];
    if (!l) {
      el.innerHTML = "";
      return;
    }
    const x = l.ref ? findEntry(s, l.ref) : undefined;
    const act = x && !x.gone ? (x.kind === "event" && x.provisional ? `<a data-ok="${x.id}" role="button" tabindex="0">확정</a><a data-no="${x.id}" role="button" tabindex="0">취소</a>` : `<a data-no="${x.id}" role="button" tabindex="0">되돌리기</a>`) : "";
    el.innerHTML = `<b>${escapeHtml(l.label)}</b> ${escapeHtml(l.msg)}${act}`;
  }

  /**
   * Lines the chat no longer says (older versions saved them): a local search that found
   * nothing, and 「초안 N건을 AI가 다듬었어요」 / 「N건 넣었어요」 over cards that already show it.
   */
  function shownMsg(m: ChatMessage): ChatMessage | null {
    if (m.who !== "ai") return m;
    if (!m.hits?.length && !m.refs?.length && /기록을 찾지 못했어요|기록이 없어요$|무엇을 찾을지/.test(m.text)) return null;
    const text = m.text.replace(CHAT_NOISE, "").trim();
    return text === m.text ? m : { ...m, text };
  }

  function intakeInfo(m: ChatMessage) {
    const source = s.chat.find(x => x.id === m.intake?.sourceId);
    if (!source || source.kind === "file" || !m.intake) return;
    const at = fromStamp(source.at);
    const days = requestedDays(source.text,at);
    const parsed = parseDraft(source.text,at,s.settings);
    const alarm = explicitAlarm(source.text);
    const rows = collect([...(m.refs ?? []), ...(m.intake.repaired ?? [])]);
    const missing = days.filter(d => !rows.some(x => dayOf(x) === d && !(x.kind === "task" && x.noDue)));
    const time = rows.find(x => x.kind === "event" && x.start);
    // Do not spread a misread AI time to the other days.
    const starts = source.text.match(/(?:오전|오후)?\s*\d{1,2}(?:시(?:\s*\d{1,2}분)?|:\d{2})(?!\s*에?\s*알[람림])/g) ?? [];
    const stated = starts.length === 1 && parsed.hasTime ? parsed.time : null;
    const start = stated ?? (time?.kind === "event" ? time.start : parsed.hasTime ? parsed.time : null);
    const lead = parsed.remindBefore ?? (alarm && start && mins(start) >= mins(alarm) ? mins(start) - mins(alarm) : undefined);
    return {rows,days,missing,parsed,source,alarm,start,lead,stated};
  }
  function checkIntake(m: ChatMessage): string {
    if (!m.intake || adapter.recordAction) return "";
    const info = intakeInfo(m);
    if (!info) return "";
    const {rows,days,missing,parsed} = info;
    const multi = days.length >= 2;
    if (!multi && !m.intake.failed && rows.length < 2 && parsed.remindBefore === undefined && !info.alarm) return "";
    const id = escapeHtml(m.id);
    const result = rows.map(x => {
      const time = x.kind === "event" ? x.start ?? "종일" : x.dueTime ?? "시각 없음";
      const day = x.kind === "task" && x.noDue ? "날짜 없음" : theme().fd(dayOf(x));
      const mismatch = info.stated && info.stated !== time ? ` · 요청 시각 ${info.stated} 확인 필요` : "";
      const alarm = alarmSummary(x,parsed.remindBefore,info.alarm) + mismatch;
      return `<button class="check-row" data-go-result="${escapeHtml(x.id)}">${escapeHtml(day)} ${escapeHtml(time)} · ${escapeHtml(x.title)}<small>${escapeHtml(alarm)}</small></button>`;
    }).join("");
    const count = multi ? `요청 날짜 ${days.length}개 · 일치 ${days.length-missing.length}개` : `일정·할 일 ${rows.length}건`;
    const alert = missing.length ? `<p>날짜 확인 필요 · ${missing.map(theme().fd).join(", ")}</p>` : "";
    const repair = missing.length || (m.intake.failed && !rows.length);
    const own = rows.filter(x => x.srcKey === m.intake!.key || m.intake?.repaired?.includes(x.id));
    return `<section class="check-intake" data-intake="${id}"><strong>${count}</strong>${result}${alert}
      <div>${rows.length ? '<button data-review="edit">전체 수정</button>' : ""}
      ${repair ? `<button data-review="repair">${missing.length ? "누락 수정" : "직접 등록"}</button>` : ""}
      ${m.intake.failed ? '<button data-review="source">원문 편집</button>' : ""}
      ${own.length ? '<button data-review="undo">이번 등록 취소</button>' : ""}</div></section>`;
  }
  function reviewIntake(id:string, action:string): void {
    const m = s.chat.find(x => x.id === id);
    if (!m?.intake) return;
    const info = intakeInfo(m);
    if (!info) return;
    const { rows,source,parsed,missing } = info;
    if (action === "edit") return bulkEdit(rows);
    if (action === "undo") {
      const own = rows.filter(x => x.srcKey === m.intake!.key || m.intake?.repaired?.includes(x.id));
      if (own.length) changeRows(own,"등록 취소", x => { x.gone = true; });
      return;
    }
    if (action === "source") {
      const box = sheet("원문 편집",`<textarea aria-label="원문" rows="6">${escapeHtml(source.text)}</textarea><p>기존 항목은 유지되며, 선택한 내용을 새 일정의 제목으로 가져옵니다.</p><footer><button>제목으로 사용</button></footer>`);
      box.querySelector<HTMLButtonElement>("footer button")!.onclick = () => {
        const input = box.querySelector("textarea")!;
        const title = input.value.slice(input.selectionStart,input.selectionEnd) || input.value;
        if (!title.trim()) return;
        box.close();
        newEventDialog(undefined,{title,days:missing,message:m,lead:info.lead,at:info.start});
      };
      return;
    }
    newEventDialog(undefined,{title:rows[0]?.title ?? parsed.title,days:missing,message:m,lead:info.lead,at:info.start});
  }
  function renderChat(): void {
    const el = root.querySelector<HTMLElement>("#bhThread");
    if (!el) return;
    const c = ctx();
    let day = "";
    let h = "";
    root.classList.toggle("chat-used",s.chat.some(m=>m.who!=="ai"));
    const shown = s.chat.slice(-CHAT_SHOWN).map(shownMsg).filter((m): m is ChatMessage => !!m);
    // Same speaker in the same minute: one group (tighter, the time and source once under the last).
    const same = (a?: ChatMessage, b?: ChatMessage) => !!a && !!b && a.who === b.who && a.at.slice(0, 16) === b.at.slice(0, 16);
    shown.forEach((m, i) => {
      const d = m.at.slice(0, 10);
      if (d !== day) {
        day = d;
        h += `<div class="daysep">${d === c.today ? "오늘" : theme().fd(d)}</div>`;
      }
      let b = theme().bubble(c, m);
      // Same speaker, same minute: tighter, and the time only on the first of them.
      if (same(shown[i - 1], m) && shown[i - 1].at.slice(0, 10) === d) b = b.replace('class="bub ', 'class="bub cont ').replace(/<span class="btime"[^>]*>[^<]*<\/span>/, '<span class="btime"></span>');
      if (!document.documentElement.classList.contains("phone") && m.who==="ai" && (m.error || m.text.startsWith("AI로 정리하지 못했어요")) &&
          i < shown.length-1 && !m.choice && !m.intake && !m.refs?.length && !m.hits?.length && !m.undo)
        b = `<details class="chat-error"><summary>이전 오류 보기 · ${escapeHtml(m.at.slice(11,16))}</summary>${b}</details>`;
      if (i && shown[i-1].at.slice(0,16) === m.at.slice(0,16) && m.who==="me")
        b = b.replace('class="btime"', 'class="btime repeat"');
      h += b + checkIntake(m);
    });
    // Nothing yet (안 A): three grey lines of what one can type.
    if (!s.chat.length) h = `<div class="chat-empty"><div>「내일 3시 치과」 → 일정</div><div>「치과 언제야?」 → 답</div><div>「메모 차 번호 …」 → 기억</div></div>`;
    // A draft card already says 「다듬는 중」; the typing line is only for what has no card yet.
    if (busy && s.chat[s.chat.length - 1]?.who !== "ai") h += '<div class="bub ai typing">찾는 중…</div>';
    // Keep the reader's place unless they were at the bottom or something new arrived.
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    const top = el.scrollTop;
    el.innerHTML = h;
    el.scrollTop = atBottom || chatDrawn !== s.chat.length ? el.scrollHeight : top;
    chatDrawn = s.chat.length;
  }

  /** 「지금 14:27 · 다음 15:00 시행 기안」: the next appointment or deadline today. */
  function nowLine(c: Ctx): string {
    const now = `${pad(c.now.getHours())}:${pad(c.now.getMinutes())}`;
    const next = [
      ...s.events.filter((e) => !e.gone && !e.workFor && e.date === c.today && e.start && e.start > now).map((e) => ({ at: e.start!, title: e.title })),
      ...s.tasks.filter((x) => !x.gone && !x.done && x.due === c.today && x.dueTime && x.dueTime > now).map((x) => ({ at: x.dueTime!, title: x.title }))
    ].sort((a, b) => a.at.localeCompare(b.at))[0];
    return next ? `지금 ${now} · 다음 ${next.at} ${next.title}` : `지금 ${now}`;
  }

  // Do not replace the click target when blur triggers a save during a pointer press.
  let holdingControl = false;
  let queuedDraw = false;
  let composingTask = false;
  root.addEventListener("compositionstart", e => {
    if ((e.target as Element).matches(".task-entry input")) composingTask = true;
  });
  root.addEventListener("compositionend", () => {
    composingTask = false;
    if (queuedDraw) window.setTimeout(() => { if (queuedDraw) render(); }, 0);
  });
  const releaseControl = () => {
    holdingControl = false;
    if (queuedDraw) window.setTimeout(() => { if (queuedDraw) render(); }, 0);
  };
  root.addEventListener("pointerdown", (e) => {
    holdingControl = e.button === 0 && !!(e.target as Element).closest("#bhDetail, #bhMain, .bar, .tool");
  }, true);
  window.addEventListener("pointerup", releaseControl);
  window.addEventListener("pointercancel", releaseControl);
  window.addEventListener("blur", releaseControl);
  // Keep one transition per element. A fast second navigation supersedes the first.
  const moving = new WeakMap<Element, Animation>();
  const motion = (el: Element | null, frames: Keyframe[], duration: number) => {
    if (!el?.animate) return;
    moving.get(el)?.cancel();
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const anim = el.animate(frames, { duration, easing: "cubic-bezier(.18,.8,.25,1)" });
    moving.set(el, anim);
    return anim;
  };
  const reveal = (el: Element | null, transform: string, duration = 170) =>
    motion(el, [{ transform, opacity:.72 }, { transform:"none", opacity:1 }], duration);
  let shownView: ViewName | undefined;
  let shownDay = "";
  let shownFocus = false;
  let shownSide = false;
  let highlight = "";
  function transitions(main: HTMLElement): void {
    const day = ymd(cur);
    const depth = (name: ViewName) => name === "day" ? 2 : name === "week" ? 1 : 0;
    if (shownView) {
      if (shownView !== view || shownFocus !== focusedDay) {
        const zoom = depth(view) + Number(focusedDay) - depth(shownView) - Number(shownFocus);
        reveal(main, zoom ? `scale(${zoom > 0 ? .982 : 1.014})` : "translateY(6px)", 200);
      } else if (shownDay !== day) {
        const dir = shownDay < day ? 1 : -1;
        reveal(main, `translateX(${dir*15}px)`, 180);
        reveal(root.querySelector("#bhTitle"), `translateX(${dir*5}px)`, 145);
      } else if (shownSide !== side && !side) {
        reveal(main, "translateX(-6px)");
      }
      if (side && !shownSide && !detailId) reveal(root.querySelector("#bhChat .thread"), "translateX(10px)");
    }
    shownView = view;
    shownDay = day;
    shownFocus = focusedDay;
    shownSide = side;
    if (highlight) {
      main.querySelectorAll<HTMLElement>("[data-ev]").forEach(el => {
        if (el.dataset.ev === highlight) motion(el,[
          { outline:"2px solid var(--slot-line)", filter:"brightness(1.3)", transform:"translateY(-2px)" },
          { outline:"2px solid transparent",filter:"brightness(1)",transform:"none" }],600);
      });
      highlight = "";
    }
  }
  function render(): void {
    if (holdingControl || composingTask) { queuedDraw = true; return; }
    queuedDraw = false;
    if (view !== "day" && focusedDay) return dayFocus(false);
    showSaveProblem();
    if (cue.isConnected && !dt) clearGhost();
    const c = ctx();
    const t = theme();
    const nNotes = s.notes.filter((n) => !n.gone && (s.settings.showSamples || !n.sample)).length;
    const head = view === "pri" ? { title: "우선순위", summary: "★ 중요도 × 마감까지 6시간(자동) · 끌어서 칸을 옮기면 ★·마감이 바뀜" } : view === "memo" ? { title: `기억 ${nNotes}개`, summary: "날짜·시간 없이 넣은 것과 「메모 …」 · 지우지 않고 계속 보관 · 대화창에 물으면 찾아 줌" } : t.head(c);
    const title = root.querySelector<HTMLElement>("#bhTitle");
    if (title) title.textContent = head.title;
    const nowEl = root.querySelector<HTMLElement>("#bhNowLine");
    if (nowEl) nowEl.textContent = view === "day" && !focusedDay && ymd(cur) === c.today && !adapter.recordAction ? "" : nowLine(c);
    const sum = root.querySelector<HTMLElement>("#bhSum");
    if (sum) sum.textContent = head.summary ?? "";
    root.querySelectorAll<HTMLButtonElement>("[data-v]").forEach((b) => {
      b.classList.toggle("on", b.dataset.v === view);
      b.setAttribute("aria-pressed", String(b.dataset.v === view));
    });
    const main = root.querySelector<HTMLElement>("#bhMain")!;
    // The day is the 「오늘」 layout (user-approved plan) in both themes; the phone stacks it.
    // The phone: 시안 가 — one scrolling 「오늘」 (now·next → to-dos → today's list → upcoming; the table on request).
    const phone = document.documentElement.classList.contains("phone");
    const custom = view === "day" && phone ? checksBar(c, t.fd) + phoneToday(c, today, t.fd) : focusedDay ? focusView(c, t.fd) : view === "day" ? todayView(c, today, t.fd, side ? "" : checksBar(c, t.fd)) : view === "pri" ? priorityView(c, t.fd) : view === "week" ? t.week(c) : view === "memo" ? memoList(c, t.fd, memoQuery) : null;
    if (custom === null) {
      let host = main.querySelector<HTMLElement>(":scope > .fchost");
      if (!host) {
        main.innerHTML = '<div class="fchost"></div>';
        host = main.querySelector<HTMLElement>(".fchost")!;
      }
      host.classList.toggle("g", s.settings.theme === "glass");
      fcHost.show(host, c, s.settings.theme, t, { openDay, addSlot: adapter.recordAction ? undefined : (day, a, b) => {
        const start = a ?? 540;
        newEventDialog({ day, a: start, b: b ?? Math.min(1439, start + s.settings.eventMinutes) });
      }, openEntry: adapter.recordAction ? undefined : openDetail, onMove: fcMoved }, root.clientWidth > 0 && root.clientWidth < COMPACT, today.range);
    } else {
      fcHost.destroy();
      const previousTable = main.querySelector<HTMLElement>(".dtgw, .ttwrap, .colx");
      const scroll = previousTable?.classList.contains("school-table") === !!today.school ? previousTable.scrollTop : undefined;
      // Folds the user opened (「N개 더」, 「오늘 정리한 것」) stay open across re-renders (checks, the minute tick).
      const opened = new Set([...main.querySelectorAll("details[open] > summary")].map((x) => x.textContent?.replace(/\d+/g, "#")));
      const colScroll = [...main.querySelectorAll<HTMLElement>(".box.grow, .col2")].map((x) => x.scrollTop);
      const here = `${view}|${ymd(cur)}|${s.settings.theme}`;
      const focusedTask = main.querySelector<HTMLInputElement>(".task-entry input:focus");
      const taskCaret = focusedTask && [focusedTask.selectionStart, focusedTask.selectionEnd];
      const dueFocused = !!main.querySelector("[data-task-due]:focus");
      const taskScroll = main.querySelector(".tl")?.scrollTop;
      const focusScroll = main.querySelector(".focus-view")?.scrollTop;
      const focused = main.querySelector<HTMLElement>(".focus-view :focus")?.dataset;
      main.innerHTML = custom;
      if (view === "day" && !phone && !focusedDay && dayFits() !== today.even) {
        today.even = !today.even;
        main.innerHTML = todayView(c, today, t.fd, side ? "" : checksBar(c, t.fd));
      }
      if (focusedDay) {
        if (focused && here === lastRendered) {
          const key = focused.ev ? "ev" : focused.tdone ? "tdone" : "focusDay";
          const target = [...main.querySelectorAll<HTMLButtonElement>("button")].find(b => key in b.dataset && b.dataset[key] === focused[key]);
          (target ?? main.querySelector("button"))?.focus({preventScroll:true});
        }
      }
      const taskInput = main.querySelector<HTMLInputElement>(".task-entry input");
      if (taskInput) {
        taskInput.value = taskDraft;
        if (lastTask && main.querySelector(`.tl [data-task="${lastTask}"]`)) taskInput.placeholder = "＋ 다음 할 일 · Tab으로 하위 단계";
        if (taskScroll && here === lastRendered) main.querySelector(".tl")!.scrollTop = taskScroll;
        const due = main.querySelector<HTMLSelectElement>("[data-task-due]");
        if (due && taskDue && (taskDraft || here === lastRendered)) {
          if (![...due.options].some(x => x.value === taskDue)) due.add(new Option(t.fd(taskDue) + "까지", taskDue));
          due.value = taskDue;
        } else taskDue = "";
        if (dueFocused) due?.focus({ preventScroll: true });
        if (taskCaret) {
          taskInput.focus({ preventScroll: true });
          taskInput.setSelectionRange(taskCaret[0], taskCaret[1]);
        }
      }
      main.querySelectorAll("details > summary").forEach((x) => {
        if (opened.has(x.textContent?.replace(/\d+/g, "#"))) x.parentElement!.setAttribute("open", "");
      });

      if (focusScroll && here === lastRendered) main.querySelector(".focus-view")!.scrollTop = focusScroll;
      if (here === lastRendered) main.querySelectorAll<HTMLElement>(".box.grow, .col2").forEach((x, i) => (x.scrollTop = colScroll[i] ?? 0));
      lastRendered = here;
      if (view === "day") {
        const tt = main.querySelector<HTMLElement>(".dtgw, .ttwrap, .colx");
        if (tt && scroll !== undefined) tt.scrollTop = scroll;
        else if (tt && today.school) {
          const current = tt.querySelector('.school-row[aria-current="time"]')?.closest(".period-line");
          if (current && current.getBoundingClientRect().bottom > tt.getBoundingClientRect().bottom)
            tt.scrollTop = current.getBoundingClientRect().top - tt.getBoundingClientRect().top - tt.clientHeight / 3;
        } else if (tt) scrollToNow(tt, c.nowM);
        // 주요 일정 띠: the names fit the band's real width (drawn again once when it changed).
        const band = main.querySelector<HTMLElement>(".ups .band");
        if (band && band.clientWidth > 0 && Math.abs((today.bandW ?? 560) - band.clientWidth) > 24) {
          today.bandW = band.clientWidth;
          return render();
        }
      }
    }
    root.classList.toggle("side", side);
    root.dataset.view = view;
    const timeless = view === "memo" || view === "pri";
    root.querySelectorAll<HTMLButtonElement>(".barin .dctl button, .tool [data-nav]").forEach(b => { b.disabled = timeless && b.dataset.nav !== "0"; });
    root.querySelectorAll<HTMLElement>(".today[data-nav]").forEach(b => { b.hidden = !!adapter.recordAction; });
    root.classList.toggle("panel-closed", sideCapable && (!sidePref || focusedDay) && wideEnough());
    // Desktop, too narrow for the panel: the chat slides in from the right (takes no width).
    root.classList.toggle("drawer", sideCapable && !side);
    root.style.setProperty("--panel-w", `${panelW}px`);
    root.classList.toggle("chat-open", chatOpen && !side);
    root.querySelector("#bhChat")?.classList.toggle("open", chatOpen || side);
    try {
      localStorage.setItem("bh-view", view);
    } catch {
      /* not kept */
    }
    const conn = root.querySelector<HTMLElement>("[data-testid=connection]");
    showService();
    const state = quietState();
    if (conn) {
      conn.textContent = adapter.connection.label + (state ? ` · ${state}` : "");
      conn.classList.toggle("warn", !!state);
    }
    drawSelection();
    transitions(main);
    renderLast();
    if (chatOpen || side) renderChat();
    renderPop();
    renderDetail();
    const checks = root.querySelector<HTMLElement>("#bhChecks");
    if (checks) checks.innerHTML = side ? checksBar(c, t.fd) : "";
    if (settingsOpen) refreshSettings();
  }

  const resultCardFor = (id: string) => resultCard(ctx(), id, theme().fd, false, "pop").replace('<div class="ra">', '<div class="ra on">');

  /** A bar on the day band (or a row in the 공문서 table) was clicked: its card, with all its buttons. */
  function renderPop(): void {
    const el = root.querySelector<HTMLElement>("#bhPop");
    if (!el) return;
    const x = popId ? findEntry(s, popId.id) : undefined;
    if (!x || x.gone) {
      popId = null;
      el.hidden = true;
      return;
    }
    el.innerHTML = resultCardFor(x.id);
    el.style.left = `${Math.max(8, Math.min(popId!.x, root.clientWidth - 300))}px`;
    el.style.top = `${popId!.y}px`;
    el.hidden = false;
  }

  /**
   * 상세 편집 panel: over the chat panel when it is on the right (nothing else is covered), else a
   * panel sliding in at the right edge under the header. Not redrawn while a field in it is being typed in.
   */
  function renderDetail(): void {
    const el = root.querySelector<HTMLElement>("#bhDetail");
    if (!el) return;
    const x = detailId ? findEntry(s, detailId) : undefined;
    if (!x || x.gone) {
      if (!el.hidden && side && !el.classList.contains("compact-edit"))
        reveal(root.querySelector("#bhChat .thread"), "translateX(-8px)");
      detailId = null;
      el.hidden = true;
      el.dataset.id = "";
      return;
    }
    const switched = el.dataset.id !== x.id;
    const at = document.activeElement as HTMLInputElement | null;
    const inField = el.dataset.id === x.id && el.contains(at) && !!at?.matches("input, textarea");
    // A box that adds to a list and was just emptied: the list is drawn anew and the cursor goes back in.
    const adder = inField && !at!.value ? ['[data-df="link"]', '[data-df="tag"]', "[data-subadd]"].find((k) => at!.matches(k)) : undefined;
    const typing = inField && !adder;
    const html = detailHTML(ctx(), x.id, theme().fd, detailMonth ?? undefined, ymd(clock()), root.classList.contains("side") && !(x.kind === "event" && compactAt));
    if (typing) {
      // The field keeps its cursor; only the one-line summaries follow what was saved.
      const fresh = document.createElement("template");
      fresh.innerHTML = html;
      el.querySelectorAll<HTMLElement>(".dl[data-dk]").forEach((row) => {
        const now = fresh.content.querySelector<HTMLElement>(`.dl[data-dk="${row.dataset.dk}"]`);
        if (!now) return;
        row.classList.toggle("empty", now.classList.contains("empty"));
        row.querySelector(".dv")!.innerHTML = now.querySelector(".dv")!.innerHTML;
      });
    } else {
      const scroll = el.querySelector(".dbody")?.scrollTop ?? 0;
      el.innerHTML = html;
      if (adder) el.querySelector<HTMLElement>(adder)?.focus({ preventScroll: true });
      el.querySelector(".dbody")!.scrollTop = el.dataset.id === x.id ? scroll : 0;
    }
    el.dataset.id = x.id;
    const base = root.getBoundingClientRect();
    const sheet = root.classList.contains("side") ? root.querySelector<HTMLElement>(".chatsheet") : null;
    const bar = root.querySelector<HTMLElement>(".bar, .tool")?.getBoundingClientRect();
    const r = sheet?.getBoundingClientRect();
    const top = r ? r.top - base.top : (bar ? bar.bottom - base.top : 0) + 4;
    const w = r ? r.width : Math.min(360, Math.max(280, base.width * 0.36));
    el.style.top = `${top}px`;
    el.style.height = `${(r ? r.bottom - base.top : base.height - 6) - top}px`;
    el.style.width = `${w}px`;
    el.style.right = r ? `${base.right - r.right}px` : "6px";
    const anchor = x.kind === "event" && compactAt;
    el.classList.toggle("compact-edit", !!anchor);
    el.classList.toggle("over", !r || !!anchor);
    if (anchor) {
      const width = Math.min(352, base.width - 16);
      const height = Math.min(394, base.height - 16);
      const left = anchor.right - base.left + 10;
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      el.style.top = `${Math.max(8, Math.min(anchor.top - base.top, base.height - height - 8))}px`;
      el.style.right = `${Math.max(8, base.width - width - (left + width < base.width ? left : Math.max(8, anchor.left - base.left - width - 10)))}px`;
    }
    el.style.maxHeight = "";
    if (anchor) {
      el.style.height = "auto";
      el.style.maxHeight = `${base.height - 16}px`;
    }
    const opening = el.hidden;
    el.hidden = false;
    // As tall as its rows: an opened row that would pass the window's edge lifts the window up.
    if (anchor) el.style.top = `${Math.max(8, Math.min(parseFloat(el.style.top), base.height - el.offsetHeight - 8))}px`;
    if (opening) reveal(el, "translateX(10px)", 180);
    else if (switched) reveal(el.querySelector(".dbody"), "translateY(5px)", 140);
  }

  function openDetail(id: string, anchor?: HTMLElement): void {
    compactAt = anchor?.getBoundingClientRect() ?? null;
    picked = id;
    hideTip();
    popId = null;
    renderPop();
    setDetail(detailId === id ? null : id);
  }

  /** One change in the panel: kept with one ⌘Z (the whole entry as it was). */
  function editEntry(id: string, label: string, fn: (x: Entry) => string | void): void {
    const x = findEntry(s, id);
    if (!x) return;
    const before = structuredClone(x);
    const put = (y: Entry) => {
      for (const k of Object.keys(y)) delete (y as unknown as Record<string, unknown>)[k];
      Object.assign(y, structuredClone(before));
    };
    const err = fn(x);
    if (err) {
      put(x);
      toast(err);
      return render();
    }
    x.touched = true;
    x.draft = false;
    log(s, { label, msg: x.title, src: adapter.origin, ref: x.id }, clock());
    record({ label: `「${before.title}」 ${label}`, run: () => {
      const y = findEntry(s, id);
      if (y) put(y);
      void act(() => undefined);
    } });
    void act(() => undefined);
  }

  /**
   * 「남은 시간」 칸을 누르면 (11-02): 기한 다시 정하기 — 오늘 퇴근 전 · 내일 · 금요일 · 다음 주 월요일, 말로 쓰기,
   * 걸리는 시간 6단계, 날짜 고르기(상세 창), 기한 없애기. ⌘Z로 되돌림.
   */
  function openRemPop(id: string, at: HTMLElement): void {
    const x = findEntry(s, id);
    root.querySelector(".rempop")?.remove();
    if (!x || x.kind !== "task") return;
    const off = s.settings.offWork;
    const today = clock();
    const day = (n: number) => ymd(addDays(today, n));
    const wd = today.getDay();
    const fri = day(wd < 5 ? 5 - wd : 12 - wd);
    const mon = day(((8 - wd) % 7) || 7);
    const fd = theme().fd;
    const opts: [string, string][] = [["오늘 퇴근 전", day(0)], ["내일", day(1)], ["금요일", fri], ["다음 주 월요일", mon]];
    const ef = effortOf(x);
    const r = at.getBoundingClientRect();
    root.insertAdjacentHTML("beforeend", `<div class="rempop" data-remfor="${id}" role="dialog" aria-label="기한 다시 정하기" style="left:${Math.max(8, Math.min(r.right - 248, window.innerWidth - 256))}px;top:${Math.min(r.bottom + 6, window.innerHeight - 250)}px">
      <div class="hd">${escapeHtml(x.title)}</div>
      <div class="sub">${x.noDue ? "기한 없음" : `지금 기한 ${fd(x.due)} ${x.dueTime ?? off}`}</div>
      <div class="rq">${opts.map(([n, d]) => `<button data-remset="${d}|${off}">${n}<small>${fd(d)} ${off}</small></button>`).join("")}</div>
      <input data-remsay placeholder="말로 쓰기 — 「목요일 3시」 · Enter" aria-label="기한을 말로">
      <div class="lbl">걸리는 시간 ${x.effort === undefined ? "(제목으로 짐작함)" : ""}</div>
      <div class="ef">${EFFORTS.map(([m, n]) => `<button data-effort="${m}" class="${m === ef ? "on" : ""}">${n}</button>`).join("")}</div>
      <div class="ft"><button data-remcal>날짜 고르기 ▸</button>${x.noDue ? "" : "<button data-remnone>기한 없애기</button>"}</div>
    </div>`);
    root.querySelector<HTMLInputElement>(".rempop [data-remsay]")?.focus();
  }

  /**
   * 할 일 묶기 (11-02 시안 6): pick the 대표 이름 (one of them, or a new one); the others become its 하위 체크.
   * 기한 = the earliest, ★ = the highest, 걸리는 시간 = the sum, 작업 시간 go to the merged one. One ⌘Z.
   */
  /**
   * 하나로 묶기 창. From words (「…랑 … 묶어」, 11-04 시안 17) it says what it found and the boxes can be
   * unticked; on the Mac the AI's short name comes in as the first 대표 이름 (one small call, never needed).
   */
  function openMerge(ids: string[], from?: { said: string; missing: string[] }): void {
    root.querySelector(".mergepop")?.remove();
    const all = ids.map((id) => findEntry(s, id)).filter((x): x is Task => x?.kind === "task" && !x.gone && !x.done);
    if (all.length < 2) return toast("묶을 할 일을 두 개 이상 골라 주세요");
    let ts = all;
    const fd = theme().fd;
    const found = from
      ? `<div class="lbl">묶을 할 일 ${all.length}개 — 「${escapeHtml(from.said.slice(0, 40))}」에서 찾음</div>${all.map((x) => `<label><input type="checkbox" data-mpick value="${x.id}" checked>${escapeHtml(x.title)}<span class="dd">${x.noDue ? "날짜 없음" : fd(x.due)}</span></label>`).join("")}${from.missing.length ? `<div class="miss">못 찾음: ${from.missing.map((m) => `「${escapeHtml(m)}」`).join(" ")}</div>` : ""}`
      : "";
    const ai = adapter.nameTasks ? `<label class="aiq"><input type="radio" name="mhead" value="ai" disabled><span class="an">이름 짓는 중…</span><span class="tag">AI 제안</span></label>` : "";
    root.insertAdjacentHTML("beforeend", `<div class="mergepop" role="dialog" aria-label="하나로 묶기" style="left:${Math.max(12, window.innerWidth / 2 - 170)}px;top:${Math.max(12, window.innerHeight / 2 - 220)}px">
      <h4>하나로 묶기</h4>
      ${found}
      <div class="lbl">대표 이름</div>
      ${ai}
      ${all.map((x, i) => `<label class="hd"><input type="radio" name="mhead" value="${x.id}" ${i === 0 ? "checked" : ""}>${escapeHtml(x.title)}</label>`).join("")}
      <label><input type="radio" name="mhead" value=""><input type="text" data-mnew placeholder="새 이름 — 예: 방한용품 구매"></label>
      <div class="lbl">묶은 뒤</div><div class="pv"></div>
      <div class="ft"><button data-mcancel>취소</button><button class="pri" data-mok>묶기</button></div>
    </div>`);
    const pop = root.querySelector<HTMLElement>(".mergepop")!;
    pop.dataset.ids = all.map((x) => x.id).join(",");
    let touched = false;
    const preview = () => {
      const head = pop.querySelector<HTMLInputElement>("input[name=mhead]:checked")?.value ?? "";
      const name = head === "ai" ? pop.dataset.ai ?? "" : head ? findEntry(s, head)!.title : pop.querySelector<HTMLInputElement>("[data-mnew]")!.value.trim() || "새 이름";
      const subs = ts.flatMap((x) => (x.id === head ? x.subs.map((y) => y.title) : [x.title, ...x.subs.map((y) => y.title)]));
      const dated = ts.filter((x) => !x.noDue).sort((a, b) => (a.due + (a.dueTime ?? "99")).localeCompare(b.due + (b.dueTime ?? "99")))[0];
      pop.querySelector(".pv")!.innerHTML = `<b>${escapeHtml(name)}</b> · ${dated ? `기한 ${fd(dated.due)}${dated.dueTime ? " " + dated.dueTime : ""}` : "날짜 없음"} · 하위 ${subs.length}개<div class="sb">${subs.map((x) => `☐ ${escapeHtml(x)}`).join("<br>")}</div>`;
    };
    pop.addEventListener("change", (e) => {
      const t = e.target as HTMLInputElement;
      if (t.matches("[data-mpick]")) {
        // Unticked: out of this 묶기 (and out of the 대표 이름 list).
        ts = all.filter((x) => pop.querySelector<HTMLInputElement>(`[data-mpick][value="${x.id}"]`)?.checked !== false);
        pop.dataset.ids = ts.map((x) => x.id).join(",");
        pop.querySelectorAll<HTMLInputElement>("label.hd input").forEach((r) => {
          const on = ts.some((x) => x.id === r.value);
          r.closest("label")!.hidden = !on;
          if (!on && r.checked) pop.querySelector<HTMLInputElement>(`label.hd input[value="${ts[0]?.id}"]`)!.checked = true;
        });
      } else touched = true;
      preview();
    });
    pop.addEventListener("input", (e) => {
      if ((e.target as HTMLElement).matches("[data-mnew]")) pop.querySelector<HTMLInputElement>('input[name=mhead][value=""]')!.checked = true;
      touched = true;
      preview();
    });
    preview();
    if (adapter.nameTasks) {
      const ids0 = pop.dataset.ids;
      adapter.nameTasks(all.map((x) => x.title)).then((name) => {
        const row = pop.querySelector<HTMLElement>("label.aiq");
        if (!row || !pop.isConnected) return;
        if (!name.trim() || all.some((x) => x.title === name.trim())) return row.remove();
        pop.dataset.ai = name.trim().slice(0, 80);
        row.querySelector(".an")!.textContent = pop.dataset.ai;
        const r = row.querySelector<HTMLInputElement>("input")!;
        r.disabled = false;
        // The AI's name first, unless the user already chose (or the picks changed).
        if (!touched && pop.dataset.ids === ids0) r.checked = true;
        preview();
      }).catch(() => pop.querySelector("label.aiq")?.remove());
    }
  }

  /**
   * 「대의원회 사전 안내랑 기안 올리기 하나로 묶어」 (11-04 시안 17): the to-dos named in the words open the
   * 묶기 창 (never merged at once). Two found at least, else it is not a 묶기 sentence.
   */
  function mergeBySentence(v: string, src: string): boolean {
    if (!/(묶어|묶자|묶기|합쳐|합치자|합치기)/.test(v)) return false;
    const body = v.replace(/\s*(?:을|를)?\s*(?:다\s*)?(?:하나로|한\s*개로|한꺼번에)?\s*(?:묶어|묶자|묶기|합쳐|합치자|합치기)\s*(?:줘|주세요|줄래|라|요)?\s*[.!?~]*\s*$/, "").replace(/\s*(?:하나로|한\s*개로)\s*$/, "");
    const parts = body.split(/\s*(?:,|，|\/|이랑\s|랑\s|하고\s|그리고\s|및\s)\s*/).map((x) => x.trim().replace(/(?:이랑|랑|하고|을|를|도)$/, "").trim()).filter((x) => x.length >= 2);
    if (parts.length < 2) return false;
    const norm = (x: string) => x.replace(/\s+/g, "");
    const open = s.tasks.filter((t) => !t.gone && !t.done);
    const picked: Task[] = [];
    const missing: string[] = [];
    for (const p of parts) {
      const n = norm(p);
      const left = open.filter((t) => !picked.includes(t));
      const best = left.find((t) => norm(t.title) === n) ?? left.filter((t) => norm(t.title).includes(n)).sort((a, b) => a.title.length - b.title.length)[0] ?? left.filter((t) => n.includes(norm(t.title)) && norm(t.title).length >= 2).sort((a, b) => b.title.length - a.title.length)[0];
      if (best) picked.push(best);
      else missing.push(p);
    }
    if (picked.length < 2) return false;
    const now = clock();
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src }, { id: newId(s, "c"), at: stamp(now), who: "ai", text: `할 일 ${picked.length}개를 찾아 묶기 창을 열었어요${missing.length ? ` · 못 찾음 ${missing.length}` : ""}` });
    void save();
    render();
    openMerge(picked.map((t) => t.id), { said: v, missing });
    return true;
  }

  function mergeTasks(ids: string[], headId: string, newTitle: string): void {
    root.querySelector(".mergepop")?.remove();
    const ts = ids.map((id) => findEntry(s, id)).filter((x): x is Task => x?.kind === "task" && !x.gone);
    if (ts.length < 2) return;
    const head = ts.find((x) => x.id === headId) ?? ts[0];
    const title = headId ? head.title : newTitle.trim().slice(0, 80);
    if (!title) return toast("새 이름을 적어 주세요");
    const before = ts.map((x) => structuredClone(x));
    const works = s.events.filter((e) => e.workFor && ts.some((x) => x.id === e.workFor && x.id !== head.id)).map((e) => [e, e.workFor!] as const);
    const effort = ts.reduce((n, x) => n + effortOf(x), 0);
    const dated = ts.filter((x) => !x.noDue).sort((a, b) => (a.due + (a.dueTime ?? "99")).localeCompare(b.due + (b.dueTime ?? "99")))[0];
    const subs = [
      ...(headId ? head.subs : [{ title: head.title, done: head.done }, ...head.subs]),
      ...ts.filter((x) => x.id !== head.id).flatMap((x) => [{ title: x.title, done: x.done }, ...x.subs])
    ];
    head.title = title;
    head.subs = subs;
    head.star = Math.max(...ts.map((x) => x.star ?? 0)) as 0 | 1 | 2;
    head.effort = EFFORTS.reduce((best, [m]) => (Math.abs(m - effort) < Math.abs(best - effort) ? m : best), EFFORTS[0][0]);
    if (dated) {
      head.due = dated.due;
      head.dueTime = dated.dueTime;
      head.noDue = false;
      head.reminders = dated.reminders.slice();
    }
    head.touched = true;
    for (const x of ts) if (x !== head) x.gone = true;
    for (const [e] of works) e.workFor = head.id;
    mergeSel.clear();
    openFolds.add(`subs:${head.id}`);
    log(s, { label: "묶음", msg: `${title} ← ${ts.filter((x) => x !== head).map((x) => x.title).join(", ")}`, src: adapter.origin, ref: head.id }, clock());
    record({ label: `「${title}」 묶기`, run: () => {
      for (const b of before) {
        const y = findEntry(s, b.id);
        if (y) {
          for (const k of Object.keys(y)) delete (y as unknown as Record<string, unknown>)[k];
          Object.assign(y, b);
        }
      }
      for (const [e, w] of works) e.workFor = w;
      void act(() => undefined);
    } });
    toast(`「${title}」으로 묶었어요 · 하위 ${subs.length}개`, undefined, true);
    void act(() => undefined);
  }

  /** 「따로 떼기」: a 하위 체크 becomes a to-do of its own (same 기한). */
  function splitSub(id: string, j: number): void {
    const x = findEntry(s, id);
    if (x?.kind !== "task" || !x.subs[j]) return;
    const sub = x.subs[j];
    const t: Task = { id: newId(s, "t"), kind: "task", title: sub.title, area: x.area, source: "하루표", createdAt: stamp(clock()), due: x.due, dueTime: x.dueTime, done: sub.done, reminders: x.reminders.slice(), subs: [], ...(x.noDue ? { noDue: true } : {}), touched: true };
    x.subs.splice(j, 1);
    s.tasks.push(t);
    record({ label: `「${sub.title}」 떼기`, run: () => {
      x.subs.splice(j, 0, sub);
      t.gone = true;
      void act(() => undefined);
    } });
    toast(`「${sub.title}」을 따로 떼었어요`, undefined, true);
    void act(() => undefined);
  }

  /** A new deadline from the pop-up: its reminder is 30 minutes before (11-02 알람 기본값). */
  function setDue(id: string, day: string | null, time: string | null, label = "기한"): void {
    root.querySelector(".rempop")?.remove();
    editEntry(id, label, (y) => {
      if (y.kind !== "task") return;
      if (!day) {
        y.noDue = true;
        y.reminders = [];
        return;
      }
      y.due = day;
      y.dueTime = time;
      y.noDue = false;
      const at = new Date(fromStamp(`${day}T${time ?? s.settings.offWork}`).getTime() - 30 * 60e3);
      y.reminders = at.getTime() > clock().getTime() ? [stamp(at)] : [];
    });
    const y = findEntry(s, id);
    if (y?.kind === "task") toast(day ? `「${y.title}」 기한 → ${theme().fd(day)}${time ? " " + time : ""}` : `「${y.title}」 날짜 없는 할 일로`, undefined, true);
  }

  /** 「15:30」 「30분 전」 「1시간 전」 「하루 전」 → a reminder stamp for the entry. */
  function reminderFrom(x: Entry, v: string): string | null {
    if (x.kind !== "event" && x.kind !== "task") return null;
    const day = x.kind === "event" ? x.date : x.due;
    const at = x.kind === "event" ? x.start : x.dueTime;
    const rel = /^(\d+)\s*(분|시간)\s*전$|^(하루|이틀|\d+일)\s*전$/.exec(v.replace(/\s+/g, " ").trim());
    if (rel) {
      if (!at && rel[2]) return null;
      const base = fromStamp(`${day}T${at ?? "09:00"}`).getTime();
      const m = rel[1] ? Number(rel[1]) * (rel[2] === "시간" ? 60 : 1) : (rel[3] === "하루" ? 1 : rel[3] === "이틀" ? 2 : parseInt(rel[3])) * 1440;
      return stamp(new Date(base - m * 60e3));
    }
    const t = timeField(v);
    return t ? `${day}T${t.start}` : null;
  }

  /** A field in the panel lost focus or took Enter: saved if it changed. */
  /** 링크·파일 붙이기 (11-11 시안 19): one ⌘Z; the same one twice stays once. */
  function addLink(id: string, href: string, name?: string): void {
    const x = findEntry(s, id);
    if (!x || x.kind === "note" || (x.links ?? []).some((l) => l.href === href)) return;
    editEntry(id, "링크·파일", (y) => void (y.links = [...(y.links ?? []), { href, ...(name ? { name } : {}) }]));
    toast(`붙였어요: ${linkName({ href, name })}`, undefined, true);
  }
  /** Open one: the browser or the file's own app (Mac); the phone opens web links only. */
  function openLink(href: string): void {
    if (adapter.openTarget) return void adapter.openTarget(href).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
    if (/^https?:/i.test(href)) return void window.open(href, "_blank", "noopener");
    toast("Mac의 파일은 Mac에서 열 수 있어요");
  }
  /** The ring on a box or a row: one link opens at once, more give a small list. */
  function openLinks(id: string, at: HTMLElement): void {
    const x = findEntry(s, id);
    const ls = x?.links ?? [];
    root.querySelector(".lkmenu")?.remove();
    if (!ls.length) return;
    if (ls.length === 1) return openLink(ls[0].href);
    const r = at.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    root.insertAdjacentHTML("beforeend", `<div class="lkmenu" role="menu" style="left:${Math.max(8, Math.min(r.left - base.left, base.width - 250))}px;top:${r.bottom - base.top + 4}px">${ls.map((l, i) => `<button type="button" role="menuitem" data-lkopen="${id}|${i}">${linkIcon(l.href)}<span>${escapeHtml(linkName(l))}</span></button>`).join("")}</div>`);
  }

  function detailField(el: HTMLInputElement | HTMLTextAreaElement): void {
    const id = detailId;
    const x = id ? findEntry(s, id) : undefined;
    if (!x || !id) return;
    const v = el.value.trim();
    const f = el.dataset.df!;
    if (f === "title") {
      if (!v || v === x.title) return void (el.value = x.title);
      return editEntry(id, "제목", (y) => void (y.title = v.slice(0, 200)));
    }
    if (f === "short") {
      if (v === (x.short ?? "")) return;
      return editEntry(id, "짧은 이름", (y) => void (v ? (y.short = v.slice(0, 10)) : delete y.short));
    }
    if (f === "tag") {
      const t = cleanTag(v);
      if (!t || x.kind !== "note") return;
      el.value = "";
      if (tagsOf(x).includes(t)) return;
      return editEntry(id, "태그", (y) => void (y.kind === "note" && (y.tags = [...tagsOf(y), t])));
    }
    if (f === "wait") {
      if (x.kind !== "task" || v === (x.wait ?? "")) return;
      return editEntry(id, "기다림", (y) => void (y.kind === "task" && (v ? (y.wait = v.slice(0, 80)) : delete y.wait)));
    }
    if (f === "link") {
      if (!v) return;
      const href = asLink(v);
      if (!href) return toast("https:// 링크나 파일 경로(/Users/…)를 붙여 주세요 · 파일은 끌어 놓거나 「파일 고르기」");
      el.value = "";
      return addLink(id, href);
    }
    if (f === "details") {
      if (v === (x.details ?? "")) return;
      return editEntry(id, "메모", (y) => void (y.details = v || undefined));
    }
    if (f === "rem") {
      if (!v) return;
      if (x.kind === "task" && x.noDue) return toast("먼저 마감 날짜를 정하세요");
      if (x.kind === "event" && !x.start && /(?:분|시간)\s*전$/.test(v))
        return toast("종일 일정은 알림 시각을 직접 입력하세요. 예를 들어 12:10");
      const r = reminderFrom(x, v);
      if (!r) return toast("알림을 알아보지 못했어요 · 예: 15:30, 30분 전, 하루 전");
      if (fromStamp(r) <= clock()) return toast("이미 지난 알림이라 추가하지 않았어요");
      el.value = "";
      if (document.activeElement === el) el.blur();
      return editEntry(id, "알림", (y) => {
        if (y.kind === "event" || y.kind === "task") y.reminders = [...new Set([...y.reminders, r])].sort();
      });
    }
    if (f === "from" || f === "to") {
      if (x.kind !== "period" || !v || v === x[f]) return;
      return editEntry(id, "기간", (y) => {
        if (y.kind !== "period") return;
        y[f] = v;
        if (y.from > y.to) return "시작이 끝보다 늦어요";
      });
    }
    if (x.kind !== "event" && x.kind !== "task") return;
    if (f === "date") {
      const now = x.kind === "event" ? x.date : x.noDue ? "" : x.due;
      if (!v || v === now) return;
      return retime(id, v, false, "", "옮김");
    }
    if (f === "when") {
      if (!v) return;
      const r = parseDraft(v, clock(), s.settings);
      el.value = "";
      if (!r.date && !r.hasTime) return toast("날짜·시각을 알아보지 못했어요 · 예: 내일 3교시, 다음 주 화 4시, 1105 1530");
      detailMonth = null;
      return retime(id, r.date, r.hasTime && r.time ? { start: r.time, end: r.end } : false, "", r.date ? "옮김" : "시각");
    }
    if (f === "time") {
      const t = timeField(v);
      if (t === undefined) {
        el.value = x.kind === "event" ? [x.start, x.end].filter(Boolean).join("~") : x.dueTime ?? "";
        return toast("시간을 확인하세요 · 종료는 시작보다 늦어야 해요");
      }
      const now = x.kind === "event" ? (x.start ? `${x.start}${x.end ? "~" + x.end : ""}` : "") : x.dueTime ?? "";
      const said = t ? (x.kind === "event" && t.end ? `${t.start}~${t.end}` : t.start) : "";
      if (said === now || (x.kind === "event" && t && !t.end && t.start === x.start)) return;
      return retime(id, null, t, "", "시각");
    }
  }

  function scrollToNow(el: HTMLElement, nowM: number): void {
    const row = el.querySelectorAll<HTMLElement>(".tt .h")[Math.max(0, Math.floor(nowM / 60) - 8)];
    if (row && el.scrollHeight > el.clientHeight) el.scrollTop = row.offsetTop - 4;
  }

  /** Week/month drag: a new day and time (or all day) for an appointment or a deadline. */
  function fcMoved(id: string, start: Date, end: Date | null, allDay: boolean): void {
    const x = findEntry(s, id);
    if (!x || (x.kind !== "event" && x.kind !== "task")) return;
    const t = allDay ? false : { start: nowHM(start), end: x.kind === "event" && end ? nowHM(end) : undefined };
    retime(id, ymd(start), t);
  }

  let returnTable: { day: string; top: number; tasks: number } | undefined;
  function dayFocus(on: boolean): void {
    if (adapter.recordAction) return;
    clearSelection();
    if (on && view === "day") {
      returnTable = {
        day: ymd(cur),
        top: root.querySelector(".dtgw, .ttwrap, .colx")?.scrollTop ?? 0,
        tasks: root.querySelector(".tl")?.scrollTop ?? 0,
      };
    }
    hideTip();
    picked = null;
    detailId = null;
    compactAt = null;
    popId = null;
    pickMonth = null;
    renderPick();
    chatOpen = false;
    focusedDay = on;
    if (on) view = "day";
    relayout();
    if (!on) {
      if (view === "day" && returnTable?.day === ymd(cur)) {
        const table = root.querySelector(".dtgw, .ttwrap, .colx");
        const tasks = root.querySelector(".tl");
        if (table) table.scrollTop = returnTable.top;
        if (tasks) tasks.scrollTop = returnTable.tasks;
      }
      returnTable = undefined;
    }
    root.querySelector<HTMLButtonElement>(on ? ".focus-view [data-focus-day]" : "[data-more]")?.focus({preventScroll:true});
  }

  function openDay(k: string): void {
    if (focusedDay) dayFocus(false);
    cur = parseDay(k);
    view = "day";
    render();
  }

  /* ---------- settings ---------- */

  /**
   * 설정 (정리안, 사용자 선택): group names with a one-line summary; only the clicked group opens.
   * Explanations sit behind ⓘ (hover); warnings stay visible in the open group.
   */
  /** 설정 → 루틴: 이름 · 시간 · 반복(매일/평일/요일), 지우기; 맨 아래 한 줄로 추가. */
  function routineRows(): string {
    const DAYS = "일월화수목금토";
    const row = (r: Routine) => {
      const kind = r.repeat === "daily" ? "daily" : r.repeat === "weekdays" ? "weekdays" : "days";
      const days = Array.isArray(r.repeat) ? r.repeat : [];
      return `<div class="set-row rtset"><input class="tin w2" data-rtf="${r.id}|title" value="${escapeHtml(r.title)}" aria-label="루틴 이름"><input class="tin${r.end ? " w2" : ""}" data-rtf="${r.id}|at" value="${r.at}${r.end ? `-${r.end}` : ""}" aria-label="시간">
        <select data-rtf="${r.id}|repeat" aria-label="반복"><option value="daily" ${kind === "daily" ? "selected" : ""}>매일</option><option value="weekdays" ${kind === "weekdays" ? "selected" : ""}>평일</option><option value="days" ${kind === "days" ? "selected" : ""}>요일 고르기</option></select>
        ${kind === "days" ? `<span class="rtdays">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button class="${days.includes(d) ? "on" : ""}" data-rtday="${r.id}|${d}" aria-pressed="${days.includes(d)}">${DAYS[d]}</button>`).join("")}</span>` : ""}
        <button class="ib" data-rtdel="${r.id}" title="지우기" aria-label="${escapeHtml(r.title)} 지우기">${ICON.x}</button></div>`;
    };
    return `${s.routines.filter((r) => !r.gone).sort((a, b) => a.at.localeCompare(b.at)).map(row).join("")}
      <div class="set-row rtset"><input class="tin w2" data-rtnew placeholder="+ 「매일 8시 20분 메일 확인」 · Enter" aria-label="새 루틴"></div>
      <div class="set-note">대화창에 「평일 16시 10분 업무일지 루틴」처럼 써도 됩니다. 오늘 화면 오른쪽에서 체크하면 연속 일수가 쌓입니다.</div>`;
  }

  // Inbox polling and the calendar clock must not replace a live password field.
  // Keep the original node, never copy the unsaved key into app state or markup.
  function refreshSettings(): void {
    const key = root.querySelector<HTMLInputElement>("#bhSettings [data-claude-key]");
    if (key && (key.value || document.activeElement === key)) return;
    renderSettings();
  }

  function renderSettings(): void {
    const el = root.querySelector<HTMLElement>("#bhSettings")!;
    const st = s.settings;
    const look = `${adapter.setZoom ? `<label class="set-row">글자 크기 <select data-set="textSize">${TEXT_SIZES.map(([n, name]) => `<option value="${n}" ${(st.textSize ?? 100) === n ? "selected" : ""}>${name}</option>`).join("")}</select></label><div class="set-note">⌘+ 크게 · ⌘- 작게 · 「글씨 크게 해 줘」라고 말해도 됩니다.</div>` : ""}<label class="set-row">테마 <select data-set="theme"><option value="glass" ${st.theme === "glass" ? "selected" : ""}>유리</option><option value="doc" ${st.theme === "doc" ? "selected" : ""}>공문서</option></select></label>
      ${st.theme === "glass" ? `<label class="set-row">밝기 <select data-set="mode"><option value="dark" ${st.mode === "dark" ? "selected" : ""}>어둡게</option><option value="light" ${st.mode === "light" ? "selected" : ""}>밝게</option></select></label>
      <label class="set-row">흐림 <input type="range" min="0" max="40" step="1" value="${st.glassBlur}" data-set="glassBlur" aria-label="유리 흐림 정도"><span class="set-v">${st.glassBlur}</span></label>
      <label class="set-row">배경 밝기 <input type="range" min="-50" max="50" step="5" value="${st.glassBright}" data-set="glassBright" aria-label="배경·카드 밝기"><span class="set-v">${st.glassBright > 0 ? "+" : ""}${st.glassBright}</span></label>
      ${st.glassBlur !== 26 || st.glassBright !== 0 ? '<div class="set-row"><button class="mini" data-lookreset>처음 모습으로</button></div>' : ""}` : ""}`;
    const inboxPart = `${inbox.available ? `<label class="set-row"><input type="checkbox" data-set="inbox" ${inbox.enabled ? "checked" : ""}> 인박스 처리(휴대폰·드라이브에서 온 것 정리)</label>` : ""}
      ${inbox.available ? `<label class="set-row">폴더 <select data-set="inboxRoot"><option value="" ${st.inboxRoot ? "" : "selected"}>시험 폴더</option>${inbox.driveRoot ? `<option value="drive" ${st.inboxRoot ? "selected" : ""}>드라이브 「블랙홀」</option>` : ""}</select></label>` : ""}
      ${inbox.available ? `<div class="set-note">${st.inboxRoot ? "드라이브 「블랙홀」 폴더 · 넣은 원본은 지우지 않음" : "시험 폴더(이 Mac 안)"} · ${escapeHtml(inbox.root)}</div>${inbox.lastError ? `<div class="set-note"><span class="warn">${escapeHtml(inbox.lastError)}</span></div>` : ""}` : ""}
      ${adapter.publishShared ? `<label class="set-row"><input type="checkbox" data-set="sharePhone" ${st.sharePhone ? "checked" : ""} ${inbox.driveRoot ? "" : "disabled"}> 휴대폰과 달력 공유</label>
      <div class="set-note">${inbox.driveRoot ? `드라이브 「블랙홀/달력.json」에 일정 사본을 쓰고, 휴대폰에서 바꾼 것을 받아 반영합니다.${shareLine ? ` ${escapeHtml(shareLine)}` : ""}` : "드라이브 「블랙홀」 폴더가 없어 쓸 수 없습니다."}</div>` : ""}
      ${adapter.messenger && messenger?.configured ? `<label class="set-row"><input type="checkbox" data-set="messenger" ${st.messengerEnabled ? "checked" : ""}> 디스코드·슬랙 입력</label>
      <div class="set-note">지정한 채널의 내 메시지를 30초마다 인박스로 가져옵니다. 지금까지 ${messenger.written}개${messenger.lastError ? `</div><div class="set-note"><span class="warn">${escapeHtml(messenger.lastError)}</span>` : ""}</div>` : ""}
      ${adapter.googleCalendars ? gcalBlock() : ""}
      ${adapter.board && board ? `<label class="set-row"><input type="checkbox" data-board="lock" ${board.lock ? "checked" : ""}> 잠금화면 배경을 블랙홀 달력으로</label>
      <label class="set-row"><input type="checkbox" data-board="hideSchool" ${board.hideSchool ? "checked" : ""}> 위젯·잠금화면에서 학교 일정 제목 가리기</label>
      ${adapter.setBoardLook ? `<label class="set-row">위젯·잠금화면 밝기 <input type="range" min="-50" max="50" step="5" value="${board.bright ?? 0}" data-board="bright" aria-label="위젯·잠금화면 밝기"><span class="set-v">${board.bright ?? 0}</span></label>
      <label class="set-row">판 불투명도 <input type="range" min="0" max="150" step="10" value="${board.opacity ?? 100}" data-board="opacity" aria-label="위젯·잠금화면 판 불투명도"><span class="set-v">${board.opacity ?? 100}%</span></label>` : ""}
      ${adapter.setLockTasks ? `<label class="set-row"><input type="checkbox" data-board="lockTasks" ${board.lockTasks !== false ? "checked" : ""}> 잠금화면 알림에 오늘 할 일·마감(「완료」 체크)</label>
      <label class="set-row"><input type="checkbox" data-board="lockHideTitles" ${board.lockHideTitles ? "checked" : ""}> 잠금화면 알림에서 할 일 제목 가리기</label>` : ""}
      ${adapter.pinWidget ? '<div class="set-row"><button class="mini" data-pinwidget>홈 화면에 블랙홀 위젯 추가</button></div>' : ""}
      ${adapter.openRecording ? '<div class="set-g">휴대폰에서 넣기</div><div class="set-row">녹음 대기 · 녹음 기록 · Google 연결 <button class="mini" data-openrec>열기</button></div><div class="set-note">음량 단추·잠금 화면에서 바로 녹음하는 설정입니다(예전 첫 화면).</div>' : ""}
      <div class="set-note">잠금화면 배경은 켜면 지금 배경을 바꿉니다. 잠금 상태에서는 「완료」 체크와 「적기」까지만 됩니다.</div>${board.status ? `<div class="set-note"><span class="warn">${escapeHtml(board.status)}</span></div>` : ""}` : ""}`;
    const strip = (h: string) => h.replace(/<div class="set-sep"><\/div>/g, "").replace(/<div class="set-g">[^<]*<\/div>/g, "");
    const desk2 = adapter.desk ? strip(deskBlock()) : "";
    // The alarm sound row moves to 「알람」.
    const soundRow = /<label class="set-row">알람 소리[\s\S]*?<\/label>/.exec(desk2)?.[0] ?? "";
    const groups = [
      { id: "look", name: "화면", sum: `${st.theme === "glass" ? `유리 · ${st.mode === "dark" ? "어둡게" : "밝게"}` : "공문서"}${(st.textSize ?? 100) !== 100 ? ` · 글자 ${sizeName(st.textSize)}` : ""}`, body: look },
      ...(adapter.claude ? [{ id: "ai", name: "AI", sum: claude ? (claude.analyzer === "local" ? "로컬 모델" : `${modelName(claude.model)} · ${claude.hasKey ? `이번 달 ${Math.round(claude.monthUsd * 1400).toLocaleString("ko-KR")}원` : "키 없음"}`) : "", body: strip(claudeBlock()) }] : []),
      ...(inbox.available || adapter.publishShared || adapter.board || adapter.googleCalendars ? [{ id: "inbox", name: adapter.board ? "휴대폰" : "인박스 · 휴대폰", sum: inbox.available ? `${inbox.enabled ? "켜짐" : "꺼짐"}${inbox.lastScanAt ? ` · ${inbox.lastScanAt.slice(11, 16)} 확인` : ""}${st.sharePhone ? " · 공유" : ""}` : "", body: inboxPart }] : []),
      ...(adapter.desk ? [{ id: "mac", name: "단축키 · 시작", sum: desk ? (desk.settings.shortcuts.quick ? desk.pretty.quick : "단축키 끔") : "", body: desk2.replace(soundRow, "") }] : []),
      ...(adapter.desk ? [{ id: "widget", name: "위젯", sum: desk ? `${desk.settings.board ? (desk.settings.boardSize === "large" ? "큰 위젯" : "작은 위젯") : "꺼짐"}${desk.settings.mainWidget ? " · 전체 창도" : ""} · ${{ desktop: "바탕화면에", top: "항상 위", peek: "단축키로 잠깐" }[desk.settings.boardMode ?? "desktop"]}` : "", body: desk ? `<label class="set-row"><input type="checkbox" data-desk="board" ${desk.settings.board ? "checked" : ""}> 위젯 켜기</label>
        <label class="set-row">크기 <select data-desk="boardSize"><option value="small" ${desk.settings.boardSize !== "large" ? "selected" : ""}>작게(320×400)</option><option value="large" ${desk.settings.boardSize === "large" ? "selected" : ""}>크게(820 · 칸 네 개 · 타이머)</option></select></label>
        <label class="set-row"><input type="checkbox" data-desk="mainWidget" ${desk.settings.mainWidget ? "checked" : ""}> 프로그램 큰 화면도 위젯처럼(바탕화면에 붙이기)</label>
        <label class="set-row">표시 방식 <select data-desk="boardMode"><option value="desktop" ${(desk.settings.boardMode ?? "desktop") === "desktop" ? "selected" : ""}>바탕화면에(다른 창 아래)</option><option value="top" ${desk.settings.boardMode === "top" ? "selected" : ""}>항상 위</option><option value="peek" ${desk.settings.boardMode === "peek" ? "selected" : ""}>단축키로 잠깐 앞으로</option></select></label>
        <div class="set-note">모든 데스크톱에 보입니다. 위치·크기는 기억합니다. ${escapeHtml(desk.pretty.widget || "⌃⌥⌘W")}를 누르면 위젯이 잠깐 맨 앞으로 옵니다(단축키는 「단축키 · 시작」에서 바꿈).</div>` : "" }] : []),
      { id: "school", name: "학교 시간", sum: `${st.onWork}–${st.offWork} · 점심 ${st.lunch.replace("-", "–")} · 조회 ${st.assembly.replace("-", "–")}`, body: `<div class="set-row">출근 <input class="tin" data-time="onWork" value="${st.onWork}"> 퇴근 <input class="tin" data-time="offWork" value="${st.offWork}"></div>
        <div class="set-row">점심 <input class="tin w2" data-time="lunch" value="${st.lunch}"> 조회 <input class="tin w2" data-time="assembly" value="${st.assembly}"></div>
        <div class="set-row">출근길 <input class="tin w2" data-time="commuteIn" value="${st.commuteIn}"> 퇴근길 <input class="tin w2" data-time="commuteOut" value="${st.commuteOut}"></div>
        <div class="pgrid">${st.periods.map((p, i) => `<label>${i + 1}교시 <input class="tin w2" data-period="${i}" value="${p}"></label>`).join("")}</div>
        <div class="set-row">끝 없는 일정 기본 길이 <input class="tin" data-time="eventMinutes" value="${st.eventMinutes}" style="width:44px">분</div>
        <div class="set-row">알림 일정 <input class="tin" data-time="remindMinutes" value="${st.remindMinutes ?? 3}" style="width:44px">분 전 <span class="set-note" style="display:inline">· 기한은 30분 전, 작업 시간은 시작할 때</span></div>
        <label class="set-row"><input type="checkbox" data-set="showPeriods" ${st.showPeriods ? "checked" : ""}> 하루표에 교시 구간 옅게</label>
        <label class="set-row"><input type="checkbox" data-set="brief" ${st.brief !== false ? "checked" : ""}> 출근 때 오늘 할 일 한눈에 · 퇴근 전 못 끝낸 할 일 알려 주기</label>
        <div class="set-note">「퇴근 전」 「출근 전」 「점심시간에」 「3교시 전/에/끝나고」를 이 시간으로 읽습니다. 24시간(예: 08:50-09:35).</div>` },
      { id: "routine", name: "루틴", sum: `${s.routines.filter((r) => !r.gone).length}개`, body: routineRows() },
      { id: "alarm", name: "알람", sum: desk?.settings.alarmSound ?? "", body: `${soundRow}<div class="set-row"><button class="mini" data-testalarm>알람 시험 (1분 뒤)</button>${adapter.desk ? '<button class="mini" data-guide>처음 쓰기 안내</button>' : ""}</div>` }
    ];
    const info = (body: string) => {
      // Plain explanations go behind ⓘ; warnings stay in the body.
      const notes: string[] = [];
      const rest = body.replace(/<div class="set-note"[^>]*>([\s\S]*?)<\/div>/g, (m, inner: string) => {
        // Warnings and live numbers (이번 달 사용량, 연결 확인 결과) stay in sight.
        if (inner.includes('class="warn"') || /이번 달|확인 중|연결됨|저장했습니다|지웠습니다/.test(inner)) return m;
        const text = inner.replace(/<br>/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        if (text) notes.push(text.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
        return "";
      });
      return { rest, notes };
    };
    el.innerHTML = `<div class="set-h">설정 <span class="set-i" title="${escapeHtml(adapter.connection.detail)}" aria-label="${escapeHtml(adapter.connection.detail)}">ⓘ</span><span class="sp"></span><button class="ib" data-settings title="닫기 (Esc)" aria-label="설정 닫기">${ICON.x}</button></div>
      ${groups.map((g) => {
        const open = setGroup === g.id;
        const { rest, notes } = info(g.body);
        return `<div class="set-gr ${open ? "open" : ""}"><button class="set-gh" data-setg="${g.id}" aria-expanded="${open}"><span>${g.name}</span><span class="set-sum">${escapeHtml(g.sum)}</span><span class="chev">${open ? "▾" : "▸"}</span></button>${open ? `<div class="set-gb">${notes.length ? `<div class="set-row"><span class="set-i" title="${escapeHtml(notes.join("\n"))}" aria-label="${escapeHtml(notes.join(" "))}">ⓘ 설명</span></div>` : ""}${rest}</div>` : ""}</div>`;
      }).join("")}`;
    if (el.hidden) reveal(el, "translateY(-6px)");
    el.hidden = false;
  }

  /** Selecting a service previews it. Only an explicit save or switch changes the destination. */
  function claudeBlock(): string {
    if (!claude) return '<div class="set-note">AI 상태를 확인할 수 없어요. <button class="mini" data-refresh-service>다시 확인</button></div>';
    const usd = claude.monthUsd;
    const won = Math.round(usd * 1400);
    const local = claude.analyzer === "local";
    const selected = chosenProvider();
    const active = selected === claude.analyzer;
    const { label, model } = services[selected];
    const saved = active ? claude.hasKey : claude.savedProviders?.includes(selected);
    const disabled = aiBusy ? "disabled" : "";
    const action = (what: string, text: string) => `<button class="mini" data-claude="${what}" ${disabled}>${text}</button>`;
    return `<div class="ai-choice" role="group" aria-label="AI 서비스 선택">
        ${(Object.keys(services) as AiProvider[]).map(id => `<button class="mini" data-ai-provider="${id}" aria-pressed="${id === selected}" ${disabled}>${services[id].label}</button>`).join("")}
      </div>
      <div class="ai-info">${escapeHtml(active ? modelName(claude.model) : model)}${active && saved ? " · 사용 중" : ""}${!active ? ` · 현재 ${local ? "로컬 모델" : escapeHtml(modelName(claude.model))}${claude.hasKey ? " 사용 중" : ""}` : ""}</div>
      ${saved
        ? `<div class="set-row ai-actions">키 저장됨 ${active ? "" : action("use", "이 키로 전환")}${action("check", "연결 확인")}${action("clear", aiConfirmClear ? "삭제 확정" : "키 지우기")}${aiConfirmClear ? action("cancel", "취소") : ""}</div>`
        : `<label class="set-row">${label} API 키 <input type="password" data-claude-key autocomplete="off" spellcheck="false" placeholder="키 붙여넣기" aria-label="${label} API 키 붙여넣기" ${disabled}></label>
           <div class="set-row ai-actions">${action("save", "키 저장 후 사용")}${action("issue", "키 발급 ↗")}</div>`}
      ${claudeLine || aiChecks.has(selected) ? `<div class="ai-info" role="status">${escapeHtml(claudeLine || aiChecks.get(selected)!.message)}</div>` : ""}
      <div class="ai-info">키는 이 Mac의 키체인에 따로 저장합니다. 사용을 시작하면 AI 정리에 필요한 글·사진·문서와 질문 관련 기록을 ${label}에 보냅니다.${selected === "deepseek" ? " PDF는 Mac에서 추출한 글만 보냅니다." : ""}</div>
      ${local || !adapter.setClaudeOptions ? "" : `<label class="set-row">월 예산 $<input type="number" min="0" max="100" step="0.5" value="${claude.budgetUsd ?? 3}" data-claude-opt="budget" aria-label="이번 달 AI 예산(달러)" style="width:64px"></label>
      <label class="set-row"><input type="checkbox" data-claude-opt="skip" ${claude.skipSimple !== false ? "checked" : ""}> 간단한 문장은 AI 생략(날짜·시각·제목이 분명한 약속 하나)</label>`}
      <div class="set-note">이번 달 ${claude.monthRequests}회 · 전체 서비스 합계 약 $${usd.toFixed(usd < 1 ? 3 : 2)} (약 ${won.toLocaleString("ko-KR")}원)${claude.month ? ` · 생략 ${claude.month.skippedRule + claude.month.skippedCache + claude.month.skippedShort + claude.month.skippedBudget}회` : ""}<br>유료 단가 기준 추정액입니다. 예산에 도달하면 초안만 넣습니다. 0은 제한 없음입니다.</div>`;
  }

  async function claudeAction(what: string): Promise<void> {
    if (aiBusy) return;
    const provider = chosenProvider();
    const service = services[provider];
    if (what === "issue") return openLink(service.url);
    if (what === "cancel" || (what === "clear" && !aiConfirmClear)) {
      aiConfirmClear = what === "clear";
      claudeLine = aiConfirmClear ? `이 Mac에서 ${service.label} 키를 지울까요?` : "";
      return renderSettings();
    }
    aiConfirmClear = false;
    aiBusy = true;
    try {
      if (what === "save" || what === "use") {
        const el = root.querySelector<HTMLInputElement>("[data-claude-key]");
        const key = el?.value.trim() ?? "";
        if (el) el.value = "";
        if (what === "save" && !key) {
          claudeLine = `${service.label} API 키를 붙여넣어 주세요.`;
          return;
        }
        claude = await adapter.setClaudeKey!(key, provider);
        if (what === "save") aiChecks.delete(provider);
        providerDraft = null;
        claudeLine = `${service.label} 사용을 시작했습니다. 「연결 확인」으로 키를 확인하세요.`;
      } else if (what === "clear") {
        claude = await adapter.clearClaudeKey!(provider);
        aiChecks.delete(provider);
        claudeLine = `${service.label} 키를 지웠습니다.`;
      } else if (what === "check") {
        checkingProvider = provider;
        showService();
        claudeLine = "확인 중…";
        renderSettings();
        claudeLine = await adapter.checkClaude!(provider);
        aiChecks.set(provider,{ok:true,message:claudeLine,time:nowHM(clock())});
      }
    } catch (e) {
      claudeLine = friendlyError(e);
      if (what === "check") aiChecks.set(provider,{ok:false,message:claudeLine,time:nowHM(clock())});
    } finally {
      aiBusy = false;
      checkingProvider = null;
      showService();
      if (settingsOpen && chosenProvider() === provider) {
        renderSettings();
        if (what === "save") root.querySelector<HTMLInputElement>("[data-claude-key]")?.focus();
      } else claudeLine = "";
    }
  }

  /** Mac: login item, shortcuts, alarm sound. */
  function deskBlock(): string {
    if (!desk) return '<div class="set-sep"></div><div class="set-note">Mac 설정을 읽는 중…</div>';
    const d = desk.settings;
    // A key field like System Settings: click it, press the new keys; Delete turns it off.
    const sc = (k: "quick" | "clipboard" | "capture" | "widget", label: string) =>
      `<label class="set-row">${label} <input class="kbd push" data-desk-sc="${k}" value="${escapeHtml(d.shortcuts[k] ? desk!.pretty[k] ?? "" : "끔")}" readonly aria-label="${label} 단축키. 누른 뒤 새 키를 누르면 바뀌고, Delete는 끄기" title="눌러서 새 단축키 누르기 · Delete 끄기"></label>`;
    return `<div class="set-sep"></div><div class="set-g">Mac</div>
      <label class="set-row"><input type="checkbox" data-desk="autostart" ${desk.autostartOn ? "checked" : ""}> 로그인하면 블랙홀 켜기(메뉴 막대에만)</label>
      <label class="set-row"><input type="checkbox" data-desk="rightCmd" ${d.rightCmdTwice ? "checked" : ""}> 오른쪽 ⌘ 두 번: 빠른 입력·찾기${d.rightCmdTwice && !desk.accessibility ? ' <button class="mini" data-perm="accessibility">손쉬운 사용 허용</button>' : ""}</label>
      ${sc("quick", "빠른 입력·찾기")}${sc("clipboard", "클립보드 보내기")}${sc("capture", "화면 캡처해 넣기")}${sc("widget", "위젯 잠깐 앞으로")}
      <label class="set-row">알람 소리 <select data-desk="sound">${desk.sounds.map((x) => `<option ${x === d.alarmSound ? "selected" : ""}>${x}</option>`).join("")}</select><button class="mini" data-desk-try>들어 보기</button></label>
      <div class="set-row">Raycast <button class="mini" data-raycast>스크립트 만들기</button></div>
      <div class="set-note">Raycast 설정 → Extensions → Script Commands → Add Directories에서 만든 폴더를 고르면 「블랙홀 넣기·찾기·기억·클립보드」가 생깁니다.<br>창을 닫아도 메뉴 막대의 블랙홀이 인박스·알람을 계속 돌립니다.${desk.problems.length || deskLine ? `<br><span class="warn">${escapeHtml([...desk.problems, deskLine].filter(Boolean).join(" · "))}</span>` : ""}</div>`;
  }

  /** The key field in 설정: the pressed combination becomes the shortcut (Tauri form, by key code). */
  function recordShortcut(e: KeyboardEvent, el: HTMLInputElement): void {
    if (e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    const k = el.dataset.deskSc as "quick" | "clipboard" | "capture" | "widget";
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean) as string[];
    const glyph = [e.ctrlKey && "⌃", e.altKey && "⌥", e.shiftKey && "⇧", e.metaKey && "⌘"].filter(Boolean).join("");
    if (e.key === "Escape") return el.blur();
    if (!mods.length && (e.key === "Backspace" || e.key === "Delete")) {
      el.blur();
      return void saveDesk((d) => (d.shortcuts[k] = ""));
    }
    const key = shortcutKey(e.code);
    if (!key) {
      el.value = glyph ? `${glyph}…` : "키를 누르세요";
      return;
    }
    if (!mods.some((m) => m !== "Shift")) {
      el.value = "⌃·⌥·⌘ 중 하나와 함께";
      return;
    }
    el.blur();
    void saveDesk((d) => (d.shortcuts[k] = [...mods, key].join("+")));
  }

  async function saveDesk(change: (d: DeskStatus["settings"]) => void): Promise<void> {
    if (!desk || !adapter.setDesk) return;
    const next = structuredClone(desk.settings);
    change(next);
    try {
      desk = await adapter.setDesk(next);
      deskLine = "";
    } catch (e) {
      deskLine = friendlyError(e);
    }
    if (settingsOpen) renderSettings();
    if (guideOpen) renderGuide();
  }

  /** First start (Mac): everything that may stop the user, once, in one place. */
  function renderGuide(): void {
    const el = root.querySelector<HTMLElement>("#bhGuide");
    if (!el) return;
    if (!guideOpen) {
      el.hidden = true;
      return;
    }
    const p = desk?.pretty;
    const line = (k: string) => (guideLines[k] ? `<span class="set-v">${escapeHtml(guideLines[k])}</span>` : "");
    const keyOk = claude ? (claude.hasKey ? "AI 키 있음" : "AI 키 없음 — 설정에서 넣으면 AI 다듬기가 켜집니다(없어도 초안은 들어감)") : "";
    el.innerHTML = `<div class="set-h">처음 쓰기 <button class="mini" data-guide-close>다 봤어요</button></div>
      <div class="set-row"><b>넣는 법</b></div>
      <div class="set-note">입력칸에 쓰고 Enter · 파일을 창이나 Dock 아이콘에 끌어 놓기 · 사진은 입력칸에 ⌘V${p ? `<br>어디서든 오른쪽 ⌘ 두 번(또는 ${escapeHtml(p.quick)}) 빠른 입력·찾기 · ${escapeHtml(p.clipboard)} 클립보드 보내기 · ${escapeHtml(p.capture)} 화면 일부 캡처` : ""}<br>빠른 입력창: Enter 넣기 · ⌘Enter 기억으로 저장 · ⇧Enter 내 기록에 묻기 · 비밀번호는 키체인에만 저장됩니다.<br>메뉴 막대의 블랙홀 아이콘을 눌러도 열립니다.<br>글자가 작거나 크면 ⌘+ · ⌘- (설정 → 화면에서도).</div>
      <div class="set-sep"></div>
      <div class="set-row"><b>허용할 것</b></div>
      <div class="set-row">알림 <button class="mini" data-perm="notify">시험 알림 보내기</button><button class="mini" data-perm="notifications">설정 열기</button>${line("notify")}</div>
      <div class="set-row">마이크(말하기) <button class="mini" data-perm="mic">허용 묻기</button>${line("mic")}</div>
      <div class="set-row">음성 인식(녹음 받아쓰기) <button class="mini" data-perm="speech">허용 묻기</button>${line("speech")}</div>
      <div class="set-row">화면 기록(캡처해 넣기) <button class="mini" data-perm="screen">설정 열기</button></div>
      <div class="set-row">손쉬운 사용(오른쪽 ⌘ 두 번) ${desk?.accessibility ? '<span class="set-v">허용됨</span>' : '<button class="mini" data-perm="accessibility">설정 열기</button>'}</div>
      <div class="set-note">거절했거나 나중에 바꾸려면 시스템 설정 → 개인정보 보호 및 보안에서 블랙홀을 켜면 됩니다(이 안내는 설정 → 「처음 쓰기 안내」로 다시 열 수 있음). 손쉬운 사용은 오른쪽 ⌘ 두 번에만 필요하고, 다른 단축키는 권한 없이 동작합니다.</div>
      <div class="set-sep"></div>
      <label class="set-row"><input type="checkbox" data-desk="autostart" ${desk?.autostartOn ? "checked" : ""}> 로그인하면 블랙홀 켜기(메뉴 막대에만)</label>
      <div class="set-row"><button class="mini" data-testalarm>알람 시험 (1분 뒤)</button></div>
      <div class="set-note">${escapeHtml(keyOk)}${inbox.available && !inbox.enabled ? "<br>휴대폰에서 보낸 것을 받으려면 설정 → 인박스 처리를 켜고 폴더를 「드라이브 블랙홀」로 고르세요." : ""}</div>`;
    el.hidden = false;
  }

  async function permission(what: string): Promise<void> {
    try {
      if (what === "notify") {
        adapter.notifyTest?.();
        guideLines.notify = "알림이 안 보이면 「설정 열기」에서 블랙홀 알림을 켜 주세요";
      } else if (what === "mic") {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        guideLines.mic = "허용됨";
      } else if (what === "speech") {
        guideLines.speech = "묻는 중…";
        renderGuide();
        guideLines.speech = (await adapter.speechPermission?.()) ?? "";
      } else if (what === "notifications" || what === "screen" || what === "accessibility") {
        adapter.openPrivacy?.(what);
      }
    } catch (e) {
      guideLines[what] = friendlyError(e);
      if (what === "mic") adapter.openPrivacy?.("microphone");
    }
    renderGuide();
  }

  /** Stage 4 on the phone: mirror into a provisional and a main Google calendar. */
  function gcalBlock(): string {
    if (!gcal) return '<div class="set-sep"></div><div class="set-note">캘린더 목록을 읽는 중…</div>';
    const opts = (sel: string) => `<option value="">고르기</option>${gcal!.calendars.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === sel ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}`;
    return `<div class="set-sep"></div>
      <label class="set-row"><input type="checkbox" data-gcal="enabled" ${gcal.enabled ? "checked" : ""}> 구글 캘린더에 반영</label>
      <label class="set-row">가승인 <select data-gcal="provisional">${opts(gcal.provisional)}</select></label>
      <label class="set-row">본 캘린더 <select data-gcal="main">${opts(gcal.main)}</select></label>
      <div class="set-note">가승인 일정은 가승인 캘린더에, 확정한 일정과 기간은 본 캘린더에 넣습니다. 블랙홀이 넣은 일정만 고치거나 지웁니다.${gcal.permission ? "" : "<br>켜면 캘린더 권한을 묻습니다."}${gcal.status ? `<br>${escapeHtml(gcal.status)}` : ""}</div>`;
  }

  async function refreshInbox(): Promise<void> {
    if (adapter.setMessenger && s.settings.messengerEnabled) void adapter.setMessenger(true).catch(() => undefined);
    inbox = await adapter.inboxStatus().catch(() => inbox);
    const wantRoot = s.settings.inboxRoot ?? inbox.testRoot ?? inbox.root;
    if (inbox.available && (inbox.enabled !== s.settings.inboxEnabled || inbox.root !== wantRoot) && !inbox.running) {
      inbox = await adapter.setInbox(s.settings.inboxEnabled, s.settings.inboxRoot).catch(() => inbox);
    }
  }

  async function pullPhoneActions(): Promise<void> {
    if (!adapter.phoneActions || !s.settings.sharePhone) return;
    const actions = await adapter.phoneActions().catch(() => []);
    const now = clock();
    let n = 0;
    for (const a of actions) if (applyAction(s, a, now)) n++;
    if (n) {
      log(s, { label: "휴대폰", msg: `휴대폰에서 바꾼 것 ${n}건 반영`, src: "휴대폰" }, now);
      await save();
      syncAlarms();
      render();
    }
  }

  async function pullInbox(): Promise<void> {
    if (!inbox.available) return;
    const before = inbox.lastScanAt;
    inbox = await adapter.inboxStatus().catch(() => inbox);
    const results = await adapter.inboxResults().catch(() => []);
    // A finished scan alone changes nothing to save (only the status line).
    if (before !== inbox.lastScanAt && settingsOpen) refreshSettings();
    let changed = false;
    for (const r of results) {
      if (s.ingestedJobs.includes(r.jobId)) continue;
      s.ingestedJobs.push(r.jobId);
      const now = clock();
      if (r.proposal) {
        const drafted = s.draftedJobs.includes(r.jobId);
        // Phone text the user typed is their own: its appointments are 확정. Speech is not typed (11-02: 가승인).
        const spoken = s.events.some((x) => x.srcKey === r.jobId && x.provisional) || s.chat.some((m) => m.kind === "voice" && !!r.proposal!.sourceText && m.text === r.proposal!.sourceText);
        const applied = refineDrafts(s, r.jobId, r.proposal, "인박스", now, drafted && !spoken);
        if (applied.duplicate) {
          changed = true;
          continue;
        }
        afterApplied(applied.refs, applied.missing, "인박스", now, applied.updated, applied.suggested, applied.done, applied.changed);
        s.inbox.push({ at: stamp(now), title: r.fileName, src: "인박스", state: r.proposal.needsReview ? "검토 필요" : "완료", out: `${applied.refs.length}건` });
        if (!drafted) s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: "", kind: "file", fileName: r.fileName, src: "인박스" });
        card(withDone(aiText(applied.refs.length, applied.missing.length, r.proposal.reviewReasons, applied), applied.done, applied), applied.refs.length ? applied.refs : applied.suggested);
      } else {
        s.inbox.push({ at: stamp(now), title: r.fileName, src: "인박스", state: "실패", out: r.error ?? "" });
      }
      changed = true;
    }
    if (changed) {
      await save();
      syncAlarms();
      render();
    }
  }

  /** Mac: inbox files whose words are known (phone text, phone transcript) become drafts at once. */
  async function pullDrafts(): Promise<void> {
    if (!adapter.inboxDrafts || !inbox.available || !s.settings.inboxEnabled) return;
    const list = await adapter.inboxDrafts().catch(() => []);
    let n = 0;
    const skip: string[] = [];
    const routed: string[] = [];
    for (const d of list) {
      if (s.draftedJobs.includes(d.jobId) || s.ingestedJobs.includes(d.jobId) || !d.text.trim()) continue;
      s.draftedJobs.push(d.jobId);
      if (s.draftedJobs.length > 2000) s.draftedJobs.splice(0, s.draftedJobs.length - 2000);
      // A pocket recording (「음...」): nothing goes in, and it never reaches the AI.
      if (isFiller(d.text)) {
        skip.push(d.jobId);
        n++;
        continue;
      }
      // A question or a setting order from the phone: answered here (no draft, the worker never gets the job).
      if (routeReady() && wantsRoute(d.text)) {
        skip.push(d.jobId);
        void adapter.inboxDrafted?.([d.jobId]).catch(() => undefined);
        routed.push(d.text);
        n++;
        continue;
      }
      const now = clock();
      const src = "휴대폰";
      const at = d.at ? new Date(d.at) : now;
      const x = draftFromText(s, d.text, src, at, d.jobId, d.kind !== "voice");
      const memo = x.kind === "note" && !x.draft;
      const simple = memo || skipsAi(d.text, at);
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: d.text, kind: d.kind === "voice" ? "voice" : "text", src });
      const line = describe(s, x.id, theme().fd);
      if (simple) {
        // The rule draft is final: the Mac never sends this job to the API.
        x.draft = false;
        skip.push(d.jobId);
        log(s, { label: line.label, msg: line.msg, src, ref: x.id }, now);
        s.inbox.push({ at: stamp(now), title: d.text.slice(0, 40), src, state: "완료", out: "1건" });
        card("", [x.id]);
        if (memo) void adapter.writeMemo?.(d.text, src, ruleTags(d.text)).catch(() => undefined);
      } else {
        log(s, { label: "초안", msg: line.msg, src, ref: x.id }, now);
        card("다듬는 중…", [x.id]);
      }
      n++;
    }
    if (n) void adapter.inboxDrafted?.(skip).catch(() => undefined);
    if (n) {
      await save();
      syncAlarms();
      render();
    }
    for (const v of routed) await routeWords(v, "휴대폰", true);
  }

  /* ---------- input ---------- */

  /**
   * B-6: a result identical to an entry already there (same kind, title, day, time) is not put in
   * twice — the new copy is marked gone and the existing one is shown. Returns the dropped ids.
   */
  function dropDuplicates(refs: string[]): { gone: string[]; kept: string[] } {
    const mine = new Set(refs);
    const gone: string[] = [];
    const kept: string[] = [];
    for (const d of duplicates(s)) {
      if (mine.has(d.x.id) && !mine.has(d.of.id)) {
        d.x.gone = true;
        gone.push(d.x.id);
        kept.push(d.of.id);
      }
    }
    return { gone, kept };
  }


  /**
   * The chat card for these entries: the draft's card is updated in place when the AI result (or
   * a failure) arrives, so one put-in is one card. Otherwise a new AI message.
   */
  function card(text: string, refs: string[], extra: Partial<ChatMessage> = {}): ChatMessage {
    for (let i = s.chat.length - 1; i >= Math.max(0, s.chat.length - 30) && refs.length; i--) {
      const m = s.chat[i];
      if (m.who === "ai" && !m.hits && m.refs?.some((r) => refs.includes(r))) {
        m.text = text;
        m.refs = [...new Set([...m.refs, ...refs])];
        Object.assign(m, extra);
        return m;
      }
    }
    const m: ChatMessage = { id: newId(s, "c"), at: stamp(clock()), who: "ai", text, refs, ...extra };
    s.chat.push(m);
    return m;
  }

  /** 「완료로 체크함: 3반 수행평가 점수 확인」 after what the card already says. */
  function withDone(text: string, done: string[] = [], a?: Pick<Applied, "changed" | "unmatched">): string {
    const parts = [text];
    if (done.length) parts.push(`완료로 체크함: ${done.map((id) => `「${findEntry(s, id)?.title ?? ""}」`).join(" ")}`);
    for (const c of a?.changed ?? []) parts.push(`${c.what} (⌘Z 되돌리기)`);
    if (a?.unmatched?.length) parts.push(`바꿀 일정을 못 찾음: ${a.unmatched.map((t) => `「${t}」`).join(" ")}`);
    // 「찾은 것이 없어요」 is not true when something was changed or checked.
    if ((done.length || a?.changed?.length) && /^찾은 것이 없어요/.test(text)) parts.shift();
    return parts.filter(Boolean).join(" · ");
  }

  function aiText(n: number, miss: number, reasons: string[] = [], r?: { updated: string[]; suggested: string[] }): string {
    if (r?.suggested.length && !n) return "손댄 항목이라 그대로 두고 AI 제안만 붙였어요.";
    if (!n && reasons.length) return `넣은 것이 없어요. ※ ${reasons.join(" · ")}`;
    if (!n) return "찾은 것이 없어요. 언제인지 같이 보내 주세요.";
    // Results speak as cards; words only for what the cards cannot say.
    return miss ? `${miss}건은 날짜를 못 찾아 기억으로 두었어요.` : "";
  }

  function afterApplied(refs: string[], missing: string[], src: string, now: Date, updated: string[] = [], suggested: string[] = [], done: string[] = [], changed: Applied["changed"] = []): void {
    // 「3반 수행평가 점수 확인함」 checked the open to-do it finished.
    for (const id of done) log(s, { label: "완료", msg: findEntry(s, id)?.title ?? "", src, ref: id }, now);
    // 「치과 4시로 바뀜」 「협의회 취소됨」: changed in place, one ⌘Z each puts it back.
    for (const c of changed ?? []) {
      log(s, { label: c.what.startsWith("취소") ? "취소" : "바꿈", msg: c.what.replace(/^[^:]+:\s*/, ""), src, ref: c.id }, now);
      record({ label: c.what, run: () => {
        const y = findEntry(s, c.id);
        if (y) {
          for (const k of Object.keys(y)) delete (y as unknown as Record<string, unknown>)[k];
          Object.assign(y, structuredClone(c.before));
        }
        void act(() => undefined);
      } });
    }
    for (const id of refs) {
      const x = findEntry(s, id);
      // The AI only suggests a ★ (출제·결재·평가·제출 …); the user sets it.
      if (x && (x.kind === "task" || x.kind === "event") && x.star === undefined && /출제|결재|평가|제출|기안|마감|보고서|성적|생기부|생활기록부/.test(x.title)) x.starHint = 1;
      // Every 기억 is also an Obsidian note (all of them, wherever they came from).
      if (x?.kind === "note") void adapter.writeMemo?.(`${x.title}${x.details ? `\n${x.details}` : ""}`, src, tagsOf(x)).catch(() => undefined);
      const d = describe(s, id, theme().fd);
      log(s, { label: updated.includes(id) ? "다듬음" : d.label, msg: d.msg, src, ref: id }, now);
    }
    for (const id of suggested) log(s, { label: "AI 제안", msg: findEntry(s, id)?.title ?? "", src, ref: id }, now);
    for (const t of missing) log(s, { label: "확인 필요", msg: `「${t}」 날짜를 못 찾음`, src }, now);
  }

  /**
   * Words the user typed themselves (11-02: their appointments go in 확정, not 가승인). Speech, a notice
   * pasted into the box, the clipboard, a link, a photo or a file wait for 승인: 가승인.
   */
  function ownWords(text: string, src: string): boolean {
    if (/클립보드|링크|사진|넣기|끌어\s*놓기|붙여넣기|바탕화면|인박스/.test(src)) return false;
    const p = pastedText.replace(/\s+/g, "");
    return !(p.length >= 20 && text.replace(/\s+/g, "").includes(p.slice(0, 200)));
  }

  /**
   * Draft first, AI later: a sentence goes on the calendar at once from the rule parser, then
   * the AI result replaces that same entry (same id) when it arrives.
   */
  async function analyze(input: AnalyzeInput, me: Omit<ChatMessage, "id" | "at" | "who">, src: string, inboxTitle: string, opts: { noDraft?: boolean; noMe?: boolean; question?: boolean; at?: { day: string; a: number; b: number } } = {}): Promise<void> {
    const t0 = performance.now();
    const now = clock();
    const sourceId = opts.noMe ? "" : newId(s, "c");
    if (sourceId) s.chat.push({ id: sourceId, at: stamp(now), who: "me", ...me, src });
    const key = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const drafted = input.text !== undefined && !opts.noDraft;
    const own = input.text !== undefined && me.kind !== "voice" && ownWords(input.text, src);
    let draftMsg: ChatMessage | null = null;
    let draftWas = "";
    let draftId = "";
    if (drafted) {
      const x = draftFromText(s, input.text!, src, now, key, own);
      if (opts.at) pinAt([x.id], opts.at);
      log(s, { label: "초안", msg: describe(s, x.id, theme().fd).msg, src, ref: x.id }, now);
      draftMsg = card("다듬는 중…", [x.id]);
      draftWas = JSON.stringify([x.kind, x.title, (x as { date?: string }).date, (x as { start?: string }).start, (x as { end?: string }).end, (x as { due?: string }).due, (x as { dueTime?: string }).dueTime]);
      draftId = x.id;
    }
    busy++;
    renderComposer();
    render();
    if (drafted) {
      lastDraftMs = performance.now() - t0;
      void save().then(syncAlarms);
    }
    try {
      // 「내알」 「모래 3시」 「목 6교시」: plain day words for the AI too (the chat keeps what was typed).
      const proposal = await adapter.analyze(input.text !== undefined ? { ...input, text: spokenDays(input.text) } : input);
      const at = clock();
      const applied = refineDrafts(s, key, proposal, src, at, own);
      if (opts.at) pinAt(applied.refs, opts.at);
      // A link in the words goes on what they made (11-11 시안 19): the first appointment or to-do.
      const urls = input.text?.match(/https?:\/\/[^\s<>"」』)]+/g) ?? [];
      const target = applied.refs.map((r) => findEntry(s, r)).find((y) => y && (y.kind === "event" || y.kind === "task"));
      if (target && urls.length) target.links = [...(target.links ?? []), ...urls.filter((u) => !(target.links ?? []).some((l) => l.href === u)).map((href) => ({ href }))];
      afterApplied(applied.refs, applied.missing, src, at, applied.updated, applied.suggested, applied.done, applied.changed);
      const original = s.chat.find(m => m.id === sourceId);
      if (original && me.kind === "voice" && proposal.sourceText) original.text = proposal.sourceText;
      const dup = dropDuplicates(applied.refs);
      const shown = [...(applied.refs.length ? applied.refs : applied.suggested).filter((r) => !dup.gone.includes(r)), ...dup.kept];
      let text = dup.gone.length ? "이미 있어서 다시 넣지 않았어요" : aiText(applied.refs.length, applied.missing.length, proposal.reviewReasons, applied);
      // A small note only when the AI changed what the draft said.
      const y = draftId ? findEntry(s, draftId) : undefined;
      text = withDone(text, applied.done, applied);
      if (!text && y && draftWas !== JSON.stringify([y.kind, y.title, (y as { date?: string }).date, (y as { start?: string }).start, (y as { end?: string }).end, (y as { due?: string }).due, (y as { dueTime?: string }).dueTime])) text = "AI가 고침";
      if (draftMsg) Object.assign(draftMsg, { text, refs: [...new Set([...(draftMsg.refs ?? []).filter((r) => !dup.gone.includes(r)), ...shown])] });
      else draftMsg = card(text, shown);
      if (sourceId && !opts.question && !opts.at && draftMsg) draftMsg.intake = { sourceId,key,failed:false };
      s.inbox.push({ at: stamp(at), title: inboxTitle, src, state: proposal.needsReview ? "검토 필요" : "완료", out: `${applied.refs.length}건` });
    } catch (e) {
      const at = clock();
      if (e instanceof AnalyzeError && e.code === "QUEUED") {
        // Phone: the Mac refines it later; the draft waits under the upload's job id.
        if (drafted && e.job) {
          rekey(s, key, e.job);
          adapter.keepDrafts?.(draftsOf(s, e.job));
        }
        if (drafted) card("초안으로 넣었어요. Mac이 정리하면 다듬어집니다.", draftsOf(s, e.job ?? key).map((x) => x.id));
        else s.chat.push({ id: newId(s, "c"), at: stamp(at), who: "ai", text: opts.question ? "Mac에 물어봤어요 · Mac이 기록을 찾아 정리하면 이 아래에 답이 붙어요" : e.message });
        s.inbox.push({ at: stamp(at), title: inboxTitle, src, state: "분석 중", out: "" });
        await save();
        syncAlarms();
        renderComposer();
        render();
        return;
      }
      const msg = e instanceof AnalyzeError ? e.message : friendlyError(e);
      const kept = draftsOf(s, key);
      if (draftMsg && sourceId && !opts.question && !opts.at) draftMsg.intake = {sourceId,key,failed:true};
      // No key, no balance, API busy: not a failure of the input. The draft stays as it is.
      const waiting = e instanceof AnalyzeError && WAITING_CODES.includes(e.code);
      if (waiting && e.code !== "STT_UNAVAILABLE" && claude && claude.analyzer !== "local") {
        aiChecks.set(claude.analyzer,{ok:false,message:msg,time:nowHM(clock())});
        showService();
      }
      for (const x of kept) {
        x.draft = false;
        x.review = [...(x.review ?? []), waiting ? "AI 다듬기 안 함 · 규칙 초안" : "AI 분석 실패 · 규칙으로만 넣음"];
      }
      if (waiting && kept.length) {
        card(`초안으로 넣었어요. AI 다듬기는 하지 못했어요: ${msg}`, kept.map((x) => x.id));
        s.inbox.push({ at: stamp(at), title: inboxTitle, src, state: "검토 필요", out: "초안" });
        await save();
        syncAlarms();
        renderComposer();
        render();
        return;
      }
      if (kept.length) card(`분석하지 못했어요: ${msg} 초안은 그대로 두었어요.`, kept.map((x) => x.id), { error: true });
      else s.chat.push({ id: newId(s, "c"), at: stamp(at), who: "ai", text: `분석하지 못했어요: ${msg}`, error: true });
      log(s, { label: "실패", msg, src }, at);
      s.inbox.push({ at: stamp(at), title: inboxTitle, src, state: "실패", out: msg });
    } finally {
      busy--;
      renderComposer();
    }
    await save();
    syncAlarms();
    renderComposer();
    render();
  }

  /** 「간단한 문장은 AI 생략」: only where the AI costs money (the Mac), and only when it is on. */
  function skipsAi(text: string, at: Date): boolean {
    return !!adapter.aiSkipped && claude?.skipSimple !== false && claude?.analyzer !== "local" && !needsAi(text) && isSimpleCertain(timeWords(text, s.settings), parseDraft(text, at, s.settings));
  }

  async function submitText(text: string, src = adapter.origin, checked = false, mode?: "put"): Promise<void> {
    const v = text.trim();
    if (!v) return;
    // 「대의원회 18일로 옮겨」 moves; 「매일 8시 20분 메일 확인 루틴」 makes a 루틴 (no AI either way).
    // (Checked synchronously first: the rule draft must appear before the first await.)
    if (!checked && mode !== "put" && (MOVE_RE.test(v) || RETIME_RE.test(v)) && (await moveBySentence(v, src))) return;
    if (!checked && mode !== "put" && addRoutineBySentence(v, src)) return;
    if (!checked && mode !== "put" && mergeBySentence(v, src)) return;
    // 「일원역 이동이 왜 저렇게 시간으로 들어가」 right after a result: what went wrong, into 고칠 목록 (not a question).
    if (!checked && mode !== "put" && complaint(v, src)) return;
    // 「음...」 「ㅋㅋㅋ」: nothing to keep, said so in the chat (no 기억, no AI).
    if (isFiller(v)) {
      s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "me", text: v, kind: "text", src }, { id: newId(s, "c"), at: stamp(clock()), who: "ai", text: "넣을 내용이 없어 그냥 두었어요" });
      await save();
      return render();
    }
    // 「? …」: a question, whatever it says. A question or a setting order anywhere in the words (and an AI to
    // ask): the words are cut into put-in / question / setting parts and each part is done.
    if (!checked && mode !== "put") {
      if (/^[?？]/.test(v)) return askQuestion(v.replace(/^[?？]\s*/, "") || v);
      if (routeReady() && wantsRoute(v)) return routeWords(v, src);
      // The phone has no AI of its own: a question goes to the Mac (like a put-in text), which answers in the shared copy.
      if (!adapter.routeText && adapter.onShared && (wantsRoute(v) || classify(v, clock()) !== "put")) return analyze({ text: v, now: clock() }, { text: v, kind: "text" }, src, "질문", { noDraft: true, question: true });
    }
    // No AI: a question gets the local answer; 「내일 3시에 알려줘」 (both) asks once with two buttons.
    if (!checked && mode !== "put") {
      const c = classify(v, clock());
      if (c === "ask") return askQuestion(v);
      if (c === "both") {
        s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "ai", text: `「${v}」 — 찾아볼까요, 넣을까요?`, choice: v });
        if (!side) setChat(true);
        await save();
        render();
        return;
      }
    }
    // The phone has no keychain: a password or a card number is not sent at all (it stays in the box).
    if (!adapter.secretIntake && looksSecret(v)) {
      const box = root.querySelector<HTMLInputElement>("#bhIn");
      if (box && !box.value) box.value = v;
      return toast("비밀번호·카드번호 같은 내용은 휴대폰에서 보내지 않아요 · Mac 빠른 입력창에 넣으면 키체인에만 저장됩니다");
    }
    // Secrets never reach the calendar, the chat or the AI (Mac: keychain only).
    if (!checked && adapter.secretIntake) {
      const r = await adapter.secretIntake(v).catch(() => "put" as const);
      if (r === "secret") return toast("비밀로 저장했어요(이 Mac 키체인에만). 빠른 입력창에서 이름으로 찾습니다.");
      if (r === "ask") {
        secretAsk = v;
        renderLast();
        return;
      }
    }
    // Nothing about a day or time (or 「메모 …」): a 기억 at once, no AI, never on the calendar.
    if (memoDraft(v, clock(), s.settings)?.final) return saveMemoText(v, src);
    if (skipsAi(v, clock())) {
      const now = clock();
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src });
      const x = draftFromText(s, v, src, now, `local-${Date.now().toString(36)}`, ownWords(v, src));
      x.draft = false;
      const line = describe(s, x.id, theme().fd);
      log(s, { label: line.label, msg: line.msg, src, ref: x.id }, now);
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: "", refs: [x.id] });
      s.inbox.push({ at: stamp(now), title: v.slice(0, 40), src, state: "완료", out: "1건" });
      adapter.aiSkipped?.("rule");
      toast(`${line.label} · ${line.msg}`, x.id);
      await save();
      syncAlarms();
      renderComposer();
      render();
      return;
    }
    // The AI gets the words as said, like a phone text in the inbox: the worker reads 「1620~2120」 itself, and the
    // app fills 교시·점심·퇴근 after. (Sending clock times turned 「1209~1210 기말고사」 into 12:09~12:10,
    // 「2026학년도」 into 20:26, 「3시에서 4시로 바뀜」 into a 15:00~16:00 range — 2026-10-28 밤.)
    await analyze({ text: v, now: clock() }, { text: v, kind: "text" }, src, "문장");
  }

  const routeReady = () => !!adapter.routeText && aiReady();

  /** The last AI card from chat index `from` on: it can be taken the other way (「질문이었어요」). */
  function markRedo(from: number, redo: ChatMessage["redo"]): void {
    for (let i = s.chat.length - 1; i >= from; i--) {
      if (s.chat[i].who === "ai" && s.chat[i].refs?.length) {
        s.chat[i].redo = redo;
        return;
      }
    }
  }

  /**
   * 넣기·질문·설정 나누기: one small AI call cuts the words into parts as said. Only put-in → the usual
   * path. Mixed → the words once in the chat, then the put-in part, the settings, the questions in turn.
   */
  async function routeWords(v: string, src: string, phone = false): Promise<void> {
    let parts: RoutePart[] = [];
    busy++;
    renderComposer();
    try {
      parts = ((await adapter.routeText!(v)).parts ?? []).filter((p) => p.text?.trim() || p.question?.trim());
    } catch {
      parts = [];
    } finally {
      busy--;
    }
    // One plain line that asks (「7반 진도 어디까지 나갔어?」) is a question even when the AI says 「put」 once in a while.
    if (parts.length === 1 && parts[0].kind === "put" && !v.includes("\n") && /(?:\?|[지나까])\s*$/.test(v) && /어디|언제|뭐|무엇|몇|누구|어느|어떤|있었|했었|됐|맞/.test(v)) parts = [{ ...parts[0], kind: "ask", question: v }];
    const from = s.chat.length;
    if (!parts.some((p) => p.kind !== "put")) {
      await submitText(v, src, false, "put");
      return void (markRedo(from, { text: v, as: "ask" }), await save(), render());
    }
    s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "me", text: v, kind: "text", src });
    if (!side && !phone) setChat(true);
    const put = parts.filter((p) => p.kind === "put").map((p) => p.text.trim()).join("\n");
    if (put) {
      const at = s.chat.length;
      await analyze({ text: put, now: clock() }, { text: put, kind: "text" }, src, "문장", { noMe: true });
      markRedo(at, { text: put, as: "ask" });
    }
    for (const p of parts.filter((x) => x.kind === "setting")) {
      sayAndSet(p);
      if (phone) toPhone(s.chat[s.chat.length - 1]);
    }
    for (const p of parts.filter((x) => x.kind === "ask")) await askQuestion(p.question?.trim() || p.text, undefined, { terms: p.terms, noMe: true, said: p.text, phone });
    await save();
    syncAlarms();
    renderComposer();
    render();
  }

  /** An answer made here for a question sent from the phone: it goes back in the shared copy. */
  function toPhone(m: ChatMessage): void {
    s.phoneAnswers.push({ id: `pa-${m.id}-${Date.now().toString(36)}`, at: m.at, text: m.text, scope: m.scope, hits: m.hits });
    if (s.phoneAnswers.length > 50) s.phoneAnswers.splice(0, s.phoneAnswers.length - 50);
  }

  const SETTING_NAME: Record<SpokenSetting, string> = { remindMinutes: "알림", onWork: "출근", offWork: "퇴근", lunch: "점심시간", eventMinutes: "끝 없는 일정 기본 길이", mode: "화면", textSize: "글자 크기" };
  const settingText = (k: SpokenSetting, v: string) => (k === "remindMinutes" ? `일정 ${v}분 전` : k === "eventMinutes" ? `${v}분` : k === "mode" ? (v === "light" ? "밝게" : "어둡게") : k === "textSize" ? sizeName(Number(v)) : v);
  const clockOf = (v: string): string | null => {
    const m = /^\s*(\d{1,2})\s*[:시]?\s*(\d{2})?\s*분?\s*$/.exec(v);
    if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
    return `${pad(Number(m[1]))}:${m[2] ?? "00"}`;
  };

  /** One setting by words; the value before it (or why not). Never anything outside SpokenSetting. */
  function setSpoken(key: string, value: string): { before: string; after: string; moved: number } | string {
    const st = s.settings;
    const num = (v: string) => Number((/\d+/.exec(v) ?? [""])[0]);
    switch (key) {
      case "remindMinutes": {
        const n = num(value);
        if (!/\d/.test(value) || n > 24 * 60) return "몇 분 전인지 알아듣지 못했어요";
        const before = st.remindMinutes ?? 30;
        st.remindMinutes = n;
        return { before: String(before), after: String(n), moved: retimeReminders(s, before, n, clock()) };
      }
      case "eventMinutes": {
        const n = num(value);
        if (n < 10 || n > 600) return "일정 길이는 10~600분으로 정할 수 있어요";
        const before = String(st.eventMinutes);
        st.eventMinutes = n;
        return { before, after: String(n), moved: 0 };
      }
      case "onWork":
      case "offWork": {
        const t = clockOf(value);
        if (!t) return "시각을 알아듣지 못했어요";
        const before = st[key];
        st[key] = t;
        return { before, after: t, moved: 0 };
      }
      case "lunch": {
        const [a, b] = value.split(/\s*[-~–]\s*/).map((x) => clockOf(x ?? ""));
        if (!a || !b || b <= a) return "점심시간은 「12:20-13:20」처럼 시작과 끝이 필요해요";
        const before = st.lunch;
        st.lunch = `${a}-${b}`;
        return { before, after: st.lunch, moved: 0 };
      }
      case "mode": {
        const v = /light|밝/.test(value) ? "light" : /dark|어둡/.test(value) ? "dark" : null;
        if (!v) return "밝게·어둡게 중 무엇인지 알아듣지 못했어요";
        const before = st.mode;
        st.mode = v;
        buildShell();
        return { before, after: v, moved: 0 };
      }
      case "textSize": {
        if (!adapter.setZoom) return "글자 크기는 Mac 앱에서만 바꿀 수 있어요";
        const before = String(st.textSize ?? 100);
        const n = /bigger|크게|키워/.test(value) && !/\d/.test(value) ? stepSize(1) : /smaller|작게|줄여/.test(value) && !/\d/.test(value) ? stepSize(-1) : /보통|처음|원래/.test(value) ? 100 : Number((/\d+/.exec(value) ?? [""])[0]);
        if (!(n >= 50 && n <= 200)) return "글자 크기를 알아듣지 못했어요 · 「글씨 크게」 「글씨 작게」처럼 말해 주세요";
        if (String(n) === before) return n === TEXT_SIZES.at(-1)![0] ? "이미 가장 큰 글자예요" : n === TEXT_SIZES[0][0] ? "이미 가장 작은 글자예요" : "이미 그 크기예요";
        st.textSize = n;
        applyZoom();
        return { before, after: String(n), moved: 0 };
      }
    }
    return "그 설정은 앱에 없어요 · 말로 바꿀 수 있는 것: 알림 몇 분 전, 출근·퇴근, 점심시간, 일정 기본 길이, 화면 밝게/어둡게, 글자 크기";
  }

  /** A setting part of the words: done, said in the chat with 「되돌리기」. */
  function sayAndSet(p: RoutePart): void {
    // The AI sometimes leaves the key out (「글자 좀 줄여줘」 「점심시간 12시 10분부터…」): the words say which setting.
    if (!p.key || p.key === "unknown") {
      const said: [RegExp, SpokenSetting][] = [[/글씨|글자/, "textSize"], [/출근/, "onWork"], [/퇴근/, "offWork"], [/점심/, "lunch"], [/기본\s*길이/, "eventMinutes"], [/알람|알림/, "remindMinutes"], [/밝게|어둡게|다크|라이트/, "mode"]];
      const key = said.find(([re]) => re.test(p.text))?.[1];
      if (key) p = { ...p, key, value: p.value || p.text };
    }
    const r = setSpoken(p.key, p.value);
    const at = stamp(clock());
    if (typeof r === "string") {
      s.chat.push({ id: newId(s, "c"), at, who: "ai", text: r });
      return;
    }
    const k = p.key as SpokenSetting;
    if (r.before === r.after) {
      s.chat.push({ id: newId(s, "c"), at, who: "ai", text: `${SETTING_NAME[k]}${topic(SETTING_NAME[k])} 이미 「${settingText(k, r.after)}」예요` });
      return;
    }
    const text = `${SETTING_NAME[k]} ${settingText(k, r.before)} → ${settingText(k, r.after)}${r.moved ? ` · 남은 일정 알림 ${r.moved}개도 옮김` : ""}`;
    s.chat.push({ id: newId(s, "c"), at, who: "ai", text, undo: { key: k, before: r.before } });
    log(s, { label: "설정", msg: text, src: adapter.origin }, clock());
  }

  /** 「되돌리기」 under a setting changed by words. */
  async function undoSpoken(id: string): Promise<void> {
    const m = s.chat.find((x) => x.id === id);
    if (!m?.undo) return;
    const r = setSpoken(m.undo.key, m.undo.before);
    m.undo = undefined;
    m.text += typeof r === "string" ? " · 되돌리지 못함" : " · 되돌림";
    await save();
    syncAlarms();
    render();
  }

  /**
   * 먼저 알려 주는 비서 (2026-10-31, AI 없음): on a school day, from 출근 until noon, one line of today
   * (일정 · 마감 · 밀린 할 일 → 「오늘로」); from 20 minutes before 퇴근, today's unfinished to-dos (→ 「내일로」,
   * Friday → Monday). Each once a day.
   */
  function briefing(): void {
    if (!s.settings.brief) return;
    const now = clock();
    const day = now.getDay();
    if (day === 0 || day === 6) return;
    const today = ymd(now);
    const m = now.getHours() * 60 + now.getMinutes();
    const fd = theme().fd;
    const list = (xs: string[]) => (xs.length > 5 ? `${xs.slice(0, 5).join(" · ")} 외 ${xs.length - 5}` : xs.join(" · "));
    const open = s.tasks.filter((t) => !t.gone && !t.done && !t.noDue && !t.sample);
    if (m >= mins(s.settings.onWork) && m < 12 * 60 && !s.briefs.includes(`${today}:am`)) {
      s.briefs.push(`${today}:am`);
      const evs = s.events.filter((e) => !e.gone && !e.sample && e.date === today).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      const due = open.filter((t) => t.due === today).sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99"));
      const late = open.filter((t) => t.due < today).sort((a, b) => a.due.localeCompare(b.due));
      // Nothing today and nothing behind: no line (an empty day needs no message).
      if (!evs.length && !due.length && !late.length) return void save();
      const lines = [`오늘 ${fd(today)}`];
      lines.push(evs.length ? `일정 ${evs.length} — ${list(evs.map((e) => `${e.start ?? "종일"} ${e.title}`))}` : "일정 없음");
      lines.push(due.length ? `마감 ${due.length} — ${list(due.map((t) => `${t.dueTime ? t.dueTime + " " : ""}${t.title}`))}` : "오늘 마감 없음");
      if (late.length) lines.push(`밀린 할 일 ${late.length} — ${list(late.map((t) => `${t.title}(${fd(t.due)})`))}`);
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: lines.join("\n"), brief: { kind: "am", ids: late.map((t) => t.id), to: "오늘", day: today } });
      void save().then(render);
      return;
    }
    if (m >= mins(s.settings.offWork) - 20 && !s.briefs.includes(`${today}:pm`)) {
      const left = open.filter((t) => t.due <= today).sort((a, b) => a.due.localeCompare(b.due) || (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99"));
      s.briefs.push(`${today}:pm`);
      if (!left.length) return void save();
      const next = ymd(addDays(now, day === 5 ? 3 : 1));
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: `퇴근 전 · 오늘까지인데 안 끝난 할 일 ${left.length}\n${list(left.map((t) => `${t.title}${t.due < today ? `(${fd(t.due)})` : ""}`))}`, brief: { kind: "pm", ids: left.map((t) => t.id), to: day === 5 ? "월요일" : "내일", day: next } });
      void save().then(render);
    }
  }

  /** 「밀린 n개 오늘로」 / 「모두 내일로」: the to-dos still open move there, time kept, one ⌘Z. */
  function moveBrief(id: string): void {
    const m = s.chat.find((x) => x.id === id);
    const b = m?.brief;
    if (!m || !b || b.done) return;
    const to = b.day;
    const moved = b.ids.map((i) => s.tasks.find((t) => t.id === i)).filter((t): t is Task => !!t && !t.gone && !t.done);
    const before = moved.map((t) => structuredClone(t));
    for (const t of moved) {
      const delta = parseDay(to).getTime() - parseDay(t.due).getTime();
      t.due = to;
      t.reminders = t.reminders.map((r) => stamp(new Date(fromStamp(r).getTime() + delta))).filter((r) => fromStamp(r).getTime() > clock().getTime());
      t.touched = true;
    }
    b.done = true;
    log(s, { label: "옮김", msg: `${moved.length}개 → ${theme().fd(to)}`, src: adapter.origin }, clock());
    record({ label: `할 일 ${moved.length}개 옮김`, run: () => {
      for (const old of before) {
        const t = s.tasks.find((x) => x.id === old.id);
        if (t) Object.assign(t, old);
      }
      b.done = false;
      void act(() => undefined);
    } });
    toast(`할 일 ${moved.length}개를 ${theme().fd(to)}로 옮겼어요`, undefined, true);
    void act(() => undefined);
  }

  /** 「이상해요」: the words before this answer, what it did, what was meant → the fix list (this Mac only). */
  /**
   * A complaint about what was just put in (「왜 저렇게 …」 「이상하게 들어갔어」 「잘못 들어갔」, within 30 minutes of
   * a result card): kept in 고칠 목록 like 「이상해요」, and the card it is about is shown again to fix by hand.
   */
  function complaint(v: string, src: string): boolean {
    // 「왜 이렇게 피곤하지」 is not about a result: the words must point at what went in (들어가·넣·잡·됐).
    if (!/왜\s*(?:저렇게|이렇게|그렇게|저리|이리)|이상하게|잘못|엉뚱하게|틀리게/.test(v) || !/들어|넣|잡|됐|돼|되어|나와|떠|바뀌|시간으로|날짜로/.test(v) || v.length > 80) return false;
    const now = clock();
    const last = [...s.chat].reverse().find((m) => m.who === "ai" && m.refs?.length && !m.brief);
    if (!last || now.getTime() - fromStamp(last.at).getTime() > 30 * 60_000) return false;
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src });
    saveReport(last, v, true);
    const live = (last.refs ?? []).filter((r) => findEntry(s, r) && !findEntry(s, r)!.gone);
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: `고칠 목록에 넣었어요 · ${live.length ? "지금 고치려면 아래 카드를 눌러 바꿔 주세요" : "다음에 고칠 때 이 문장으로 시험합니다"}`, refs: live });
    if (!side) setChat(true);
    void save();
    render();
    return true;
  }

  function saveReport(m: ChatMessage, want: string, quiet = false): void {
    const i = s.chat.indexOf(m);
    let said = "";
    for (let j = i - 1; j >= 0; j--) if (s.chat[j].who === "me") { said = s.chat[j].text; break; }
    const got = m.refs?.length
      ? m.refs.map((r) => { const d = describe(s, r, theme().fd); return `${d.label} · ${d.msg}`; }).join(" / ")
      : m.text;
    s.reports.push({ id: newId(s, "r"), at: stamp(clock()), said, got: `${m.text && m.refs?.length ? m.text + " · " : ""}${got}`, want });
    m.reported = true;
    if (!quiet) toast("고칠 목록에 넣었어요 · 다음에 고칠 때 이 문장으로 시험합니다");
  }

  /** 「질문이었어요」 / 「넣어 주세요」: the same words the other way; what they put in goes first. */
  async function redoAs(id: string): Promise<void> {
    const m = s.chat.find((x) => x.id === id);
    if (!m?.redo) return;
    const { text, as } = m.redo;
    m.redo = undefined;
    if (as === "ask") {
      for (const r of m.refs ?? []) {
        const x = findEntry(s, r);
        if (x && !x.gone) cancelEntry(s, r, clock());
      }
      m.text = `${m.text ? m.text + " · " : ""}질문으로 다시 처리함`;
      return askQuestion(text);
    }
    m.text = `${m.text}\n(넣기로 다시 처리함)`;
    return submitText(text, adapter.origin, false, "put");
  }

  /** The local index over the records (+ secret names and notes from the Mac), rebuilt when stale. */
  async function askIndex(): Promise<AskIndex> {
    if (adapter.askSources && Date.now() - sourcesAt > 60_000) {
      sources = await adapter.askSources().catch(() => sources);
      sourcesAt = Date.now();
      askCache = null;
    }
    if (!askCache || askCache.ver !== dataVer) askCache = { ver: dataVer, idx: new AskIndex(docsOf(s, sources)) };
    return askCache.idx;
  }

  /**
   * 질문하면 답하기: the local index answers clear questions at once (no AI, 0원). Fuzzy ones or a
   * summary go to the AI with only the few lines found (secret names, never values).
   */
  const aiReady = () => !!adapter.askAi && !!claude?.hasKey && !((claude.budgetUsd ?? 0) > 0 && claude.monthUsd >= (claude.budgetUsd ?? 0));
  const hitOfDoc = (d: AskDoc): AskHit => ({ id: d.id, kind: d.kind, title: d.title, when: whenOf(d), where: d.where });

  /**
   * The chat is for putting in and asking the AI: a question goes to the AI with the closest
   * records as its only grounds (names of secrets, never values), and the answer links them.
   * Nothing close → a passing note, not a chat line. No key/budget → the local answer.
   */
  async function askQuestion(q: string, picked?: AskDoc[], o: { terms?: string[]; noMe?: boolean; said?: string; phone?: boolean } = {}): Promise<void> {
    const now = clock();
    const idx = await askIndex();
    if (!picked && adapter.answerAi && aiReady()) return answerFromRecords(q, idx, o);
    const a = answerQuestion(idx, q, now);
    let docs = picked ?? [];
    if (!picked) {
      const ids = new Set(a.hits.map((h) => h.id));
      docs = idx.docs.filter((d) => ids.has(d.id));
      if (!docs.length) docs = idx.find(q, 8).map((x) => x.doc);
    }
    if (!docs.length) return toast(a.mode === "none" && a.text.startsWith("무엇을") ? a.text : "내 기록에서 가까운 것을 찾지 못했어요 · 다른 낱말로 위 찾기 칸에 써 보세요");
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: q, kind: "text", src: "질문" });
    if (!side) setChat(true);
    const hits = docs.slice(0, 12).map(hitOfDoc);
    // Secret names stay here: the AI could only repeat the name, and copying needs Touch ID anyway.
    if (aiReady() && !docs.every((d) => d.kind === "secret")) {
      const m: ChatMessage = { id: newId(s, "c"), at: stamp(now), who: "ai", text: "기록을 보고 정리하는 중…", hits };
      s.chat.push(m);
      busy++;
      render();
      try {
        const r = await adapter.askAi!(q, docs.slice(0, 12).map(lineOf));
        m.text = r.answer || "기록에 없어요.";
        const used = hits.filter((h) => r.ids.includes(h.id));
        m.hits = used.length ? used : hits.slice(0, 3);
      } catch (e) {
        m.text = `AI로 정리하지 못했어요(${friendlyError(e)}) · 가까운 기록입니다`;
      } finally {
        busy--;
      }
    } else {
      const text = a.mode === "local" || docs.every((d) => d.kind === "secret") ? a.text : `가까운 기록${adapter.askAi ? " · AI 키가 없거나 예산을 다 써서 AI 없이 찾은 것" : ""}`;
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text, hits });
    }
    await save();
    render();
  }

  /**
   * 질문 답하기 (찾기 → 정리): search words from the AI (or the question's own words), the app finds the
   * records in ±3 months, the AI puts them together with the ids each line rests on; not enough →
   * the year. Lines with no real grounds are dropped; the answer says where it looked.
   */
  async function answerFromRecords(q: string, idx: AskIndex, o: { terms?: string[]; noMe?: boolean; said?: string; phone?: boolean }): Promise<void> {
    const now = clock();
    if (!o.noMe) s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: q, kind: "text", src: "질문" });
    if (!side && !o.phone) setChat(true);
    const m: ChatMessage = { id: newId(s, "c"), at: stamp(now), who: "ai", text: "기록을 찾아 정리하는 중…" };
    s.chat.push(m);
    // 「오늘 할 일 뭐 남았어?」 「밀린 거 뭐야」: the open to-dos themselves, the same list as the morning brief (no AI,
    // which left one out now and then).
    // 「내일 할 일 있어?」: that day's deadlines the same way (the AI answered with an appointment).
    // Judged on the words as typed (the router rewrites them: 「내일 해야 할 일이 있는지…」).
    const typed = o.said ?? q;
    if (/내일\s*(?:할\s*일|마감)/.test(typed) && !/일정|약속|회의/.test(typed)) {
      const day = ymd(addDays(now, 1));
      const due = s.tasks.filter((t) => !t.gone && !t.done && !t.sample && !t.noDue && t.due === day).sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99"));
      m.text = due.length ? `내일 마감 ${due.length} — ${due.map((t) => `${t.dueTime ? `${t.dueTime} ` : ""}${t.title}`).join(" · ")}` : "내일 마감인 할 일은 없어요";
      m.hits = due.slice(0, 12).map((t) => ({ id: t.id, kind: "task" as const, title: t.title, when: `${theme().fd(t.due)}${t.dueTime ? ` ${t.dueTime}` : ""}까지`, where: t.source }));
      m.scope = "할 일 목록에서 바로";
      m.redo = { text: o.said ?? q, as: "put" };
      if (o.phone) toPhone(m);
      await save();
      return render();
    }
    if (/(?:오늘|지금|남은|밀린|안\s*끝난|못\s*끝낸)\s*(?:할\s*일|거|것|일(?![가-힣]))|뭐\s*해야|할\s*일\s*(?:뭐|몇|남)/.test(typed) && !/내일|모레|다음\s*주|이번\s*주|이번\s*달|지난|작년|\d+\s*월|\d+\s*일/.test(typed)) {
      const today = ymd(now);
      const open = s.tasks.filter((t) => !t.gone && !t.done && !t.sample);
      const fd = (k: string) => theme().fd(k);
      const late = open.filter((t) => !t.noDue && t.due < today).sort((a, b) => a.due.localeCompare(b.due));
      const due = open.filter((t) => !t.noDue && t.due === today).sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99"));
      const none = open.filter((t) => t.noDue);
      const lines = [
        due.length ? `오늘 마감 ${due.length} — ${due.map((t) => `${t.dueTime ? `${t.dueTime} ` : ""}${t.title}`).join(" · ")}` : "오늘 마감 없음",
        ...(late.length ? [`밀린 할 일 ${late.length} — ${late.map((t) => `${t.title}(${fd(t.due)})`).join(" · ")}`] : []),
        ...(none.length ? [`날짜 없는 할 일 ${none.length} — ${none.map((t) => t.title).join(" · ")}`] : [])
      ];
      m.text = lines.join("\n");
      // Grounds folded under the answer like any other (no cards piled under it).
      m.hits = [...due, ...late, ...none].slice(0, 12).map((t) => ({ id: t.id, kind: "task" as const, title: t.title, when: t.noDue ? "날짜 없음" : `${fd(t.due)}${t.dueTime ? ` ${t.dueTime}` : ""}까지`, where: t.source }));
      m.scope = `할 일 목록에서 바로(${open.length}개)`;
      m.redo = { text: o.said ?? q, as: "put" };
      if (o.phone) toPhone(m);
      await save();
      return render();
    }
    busy++;
    render();
    try {
      let terms = o.terms ?? [];
      let question = q;
      if (!terms.length && adapter.routeText) {
        const r = await adapter.routeText(q).catch(() => null);
        const a = r?.parts.find((x) => x.kind === "ask");
        if (a) {
          terms = a.terms ?? [];
          question = a.question?.trim() || q;
        }
      }
      terms = [...terms, question];
      let shown: ReturnType<typeof checkLines> = { lines: [], dropped: 0 };
      let sent: AskDoc[] = [];
      let scope = "";
      let seen = -1;
      for (const w of wantsAll(question) || wantsAll(q) ? WINDOWS.slice(-1) : WINDOWS) {
        const g = gather(idx, terms, now, w, question);
        // Wider but nothing more to read: the first answer stands (no second call).
        if (!g.docs.length || g.total === seen) continue;
        seen = g.total;
        const r = await adapter.answerAi!(question, g.docs.map(lineOf));
        shown = checkLines(r.lines ?? [], g.docs);
        shown = { ...shown, lines: keepInSpan(shown.lines, g.docs, o.said ?? q, now) };
        sent = g.docs;
        const fd = (k: string) => `${k.slice(0, 4) === String(now.getFullYear()) ? "" : `${k.slice(0, 4)}년 `}${theme().fd(k)}`;
        scope = `${fd(g.from)}~${fd(g.to)} 기록 ${g.total}개에서 찾음${shown.dropped ? ` · 근거 없는 줄 ${shown.dropped}개 뺌` : ""}`;
        if (r.enough && shown.lines.some((l) => !l.missing)) break;
      }
      m.text = shown.lines.map((l) => l.text).join("\n") || "기록에 없어요";
      const used = [...new Set(shown.lines.flatMap((l) => l.ids))];
      m.hits = used.map((id) => sent.find((d) => d.id === id)).filter((d): d is AskDoc => !!d).slice(0, 12).map(hitOfDoc);
      m.scope = scope || "찾을 기록이 아직 없어요";
      if (/근거|출처|원문|어디(?:서|에)\s*(?:봤|나왔|적)/.test(o.said ?? q)) m.openSrc = true;
      m.redo = { text: o.said ?? q, as: "put" };
    } catch (e) {
      m.text = `AI로 정리하지 못했어요(${friendlyError(e)})`;
      const a = answerQuestion(idx, q, now);
      m.hits = a.hits.slice(0, 8);
    } finally {
      busy--;
    }
    if (o.phone) toPhone(m);
    await save();
    render();
  }

  /* ---------- 찾기 칸 (머리줄): 치는 대로, 내 기록에서만, 0원 ---------- */
  let findQ = "";
  let findSel = 0;
  let findDocs: AskDoc[] = [];
  const FIND_ORDER: [string, AskDoc["kind"][]][] = [["기억", ["note"]], ["할 일", ["task"]], ["일정", ["event", "period"]], ["노트", ["obsidian"]], ["비밀 이름", ["secret"]], ["인박스", ["inbox"]]];
  /** One AI question's rough cost in 원, from this month's average (₩1,400 per $, rough). */
  function askCost(): string {
    const n = claude?.monthRequests ?? 0;
    const won = n ? ((claude!.monthUsd ?? 0) / n) * 1400 : 0;
    return !won ? "" : won < 1 ? `약 ${won.toFixed(1)}원` : `약 ${Math.round(won)}원`;
  }
  function renderFind(): void {
    const el = root.querySelector<HTMLElement>("#bhFindRes");
    const box = root.querySelector<HTMLElement>(".find");
    const input = root.querySelector<HTMLInputElement>("#bhFind");
    if (!el) return;
    if (!findQ.trim()) {
      closeFind();
      findDocs = [];
      return;
    }
    if (!askCache || askCache.ver !== dataVer) askCache = { ver: dataVer, idx: new AskIndex(docsOf(s, sources)) };
    const found = askCache.idx.find(findQ, 40).map((x) => x.doc);
    findDocs = FIND_ORDER.flatMap(([, kinds]) => found.filter((d) => kinds.includes(d.kind)));
    findSel = Math.max(0, Math.min(findSel, findDocs.length - 1));
    const fd = theme().fd;
    let i = 0;
    const markedTitle = (title: string) => {
      const query = findQ.trim();
      const index = title.toLowerCase().indexOf(query.toLowerCase());
      if (index < 0) return escapeHtml(title);
      const end = index + query.length;
      return escapeHtml(title.slice(0,index)) + "<mark>" + escapeHtml(title.slice(index,end)) + "</mark>" + escapeHtml(title.slice(end));
    };
    const row = (d: AskDoc) => {
      const n = i++;
      const x = findEntry(s, d.id);
      const acts = [
        d.kind === "task" && !d.done ? `<button class="ib" data-fdone="${escapeHtml(d.id)}" title="완료" aria-label="완료">${ICON.ok}</button>` : "",
        x && (d.kind === "event" || d.kind === "task" || d.kind === "period") ? `<button class="ib" data-fmove="${escapeHtml(d.id)}" title="날짜 옮기기" aria-label="날짜 옮기기">${ICON.move}</button>` : "",
        `<button class="ib" data-fcopy="${escapeHtml(d.id)}" title="${d.kind === "secret" ? "복사 (Touch ID)" : "복사"}" aria-label="복사">${ICON.copy}</button>`
      ].join("");
      const when = d.kind === "note" || d.kind === "obsidian" ? fd(d.date) : whenOf(d);
      return `<div class="fr ${n === findSel ? "on" : ""} ${d.done ? "done" : ""}" role="option" id="bhResult-${n}" aria-selected="${n === findSel}" data-fopen="${escapeHtml(d.id)}" data-fi="${n}"><span class="ft">${markedTitle(d.title)}</span><span class="fw">${escapeHtml(when)} · ${escapeHtml(d.where)}</span><span class="fa">${acts}</span></div>`;
    };
    const groups = FIND_ORDER.map(([name, kinds]) => {
      const g = findDocs.filter((d) => kinds.includes(d.kind));
      return g.length ? `<div class="fg">${name}<span>${g.length}</span></div>${g.map(row).join("")}` : "";
    }).join("");
    const cost = askCost();
    input?.setAttribute("aria-expanded", "true");
    if (findDocs.length) input?.setAttribute("aria-activedescendant", `bhResult-${findSel}`);
    else input?.removeAttribute("aria-activedescendant");
    const grounds = findDocs.filter(d => d.kind !== "inbox").length;
    el.innerHTML = `<div class="find-guide"><b>${findDocs.length ? `검색 결과 ${findDocs.length}건` : "검색 결과 없음"}</b><span>${findDocs.length ? "↑↓ 선택 · Enter 열기 · " : ""}Esc 닫기</span></div>
      ${groups || '<div class="fnone">단어를 줄이거나 다른 말로 찾아보세요.</div>'}
      ${adapter.askAi ? `<button class="fask" data-fask ${claude?.hasKey ? "" : "disabled"}>${ICON.chat}<span>AI에게 묻기${grounds ? ` · 위 ${Math.min(grounds, 12)}개를 근거로` : ""}</span><small>${claude?.hasKey ? cost || "한 번" : "AI 키 없음"}</small></button>` : ""}`;
    if (box) {
      const r = box.getBoundingClientRect();
      const base = root.getBoundingClientRect();
      el.style.top = `${r.bottom - base.top + 6}px`;
      el.style.left = `${Math.max(8, Math.min(r.left - base.left, base.width - 448))}px`;
    }
    el.hidden = false;
  }
  function closeFind(clear = false): void {
    if (clear) {
      findQ = "";
      const inp = root.querySelector<HTMLInputElement>("#bhFind");
      if (inp) inp.value = "";
    }
    const input = root.querySelector<HTMLInputElement>("#bhFind");
    input?.setAttribute("aria-expanded", "false");
    input?.removeAttribute("aria-activedescendant");
    root.querySelector<HTMLElement>("#bhFindRes")?.setAttribute("hidden", "");
  }
  async function findOpen(id: string): Promise<void> {
    const d = findDocs.find((x) => x.id === id);
    if (!d) return;
    if (d.kind === "secret") return findCopy(id);
    closeFind();
    if (d.kind === "obsidian") return void adapter.openNote?.(id.replace(/^obsidian:/, "")).catch((e: unknown) => toast(friendlyError(e)));
    if (d.kind === "note") {
      memoQuery = d.title;
      view = "memo";
      return render();
    }
    if (d.kind === "inbox") return toast(`${d.title} · ${d.text}`);
    clearSelection();
    if (focusedDay) dayFocus(false);
    picked = id;
    view = "day";
    cur = parseDay(d.date);
    if (!adapter.recordAction) {
      if (d.kind === "task") {
        today.filter = "all";
        if (d.done) openFolds.add("done");
      }
      compactAt = null;
      popId = null;
      setDetail(id);
      render();
      const result = [...root.querySelectorAll<HTMLElement>("#bhMain [data-ev]")].find(node => node.dataset.ev === id);
      result?.scrollIntoView?.({ block:"nearest" });
      root.querySelector<HTMLElement>("#bhDetail [data-dclose]")?.focus({ preventScroll:true });
      return;
    }
    render();
    const el = root.querySelector<HTMLElement>(`#bhMain [data-ev="${id.replace(/["\\]/g, "\\$&")}"]`);
    if (!el) return;
    el.scrollIntoView?.({ block: "center" });
    const r = el.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    popId = { id, x: r.left - base.left, y: r.bottom - base.top + 4 };
    renderPop();
  }
  async function findCopy(id: string): Promise<void> {
    const d = findDocs.find((x) => x.id === id);
    if (!d) return;
    if (d.kind === "secret") {
      if (!adapter.secretCopy) return toast("비밀은 Mac 앱에서만 복사할 수 있어요");
      toast("Touch ID로 확인해 주세요…");
      return void adapter.secretCopy(id.replace(/^secret:/, "")).then(() => toast("복사했어요 · 30초 뒤 클립보드에서 지웁니다"), (e: unknown) => toast(friendlyError(e)));
    }
    const text = d.kind === "note" || d.kind === "obsidian" ? `${d.title}${d.text ? `\n${d.text}` : ""}` : `${d.title} (${whenOf(d)})`;
    await navigator.clipboard?.writeText(text).then(() => toast("복사했어요"), () => toast("복사하지 못했어요"));
  }

  /** 수정 on a card: title, day and time in place (Mac). One ⌘Z puts it back. */
  function saveEdit(key: string): void {
    const id = key.slice(key.indexOf("|") + 1);
    const x = findEntry(s, id);
    const el = [...root.querySelectorAll<HTMLElement>("[data-editing]")].find((e) => e.dataset.editing === key);
    if (!x || !el) return;
    const val = (sel: string) => el.querySelector<HTMLInputElement>(sel)?.value.trim() ?? "";
    const t = timeField(val(".ed-h"));
    if (t === undefined) return toast("시각을 알아보지 못했어요 · 예: 1620, 16:20~17:30");
    editing = null;
    retime(x.id, val(".ed-d") || null, t, val(".ed-t"), "수정");
  }

  /**
   * The time box in a card: 「1620」 「16:20」 「16:20~17:30」 「1620-1730」 「오후 3시」 → start/end
   * (24-hour). Empty → no time (all day / no deadline time). Not a time → undefined.
   */
  function timeField(v: string): { start: string; end?: string } | null | undefined {
    if (!v) return null;
    const w = timeWords(v, s.settings);
    const r = timeRange(w);
    if (r) return { start: r.start, end: r.end };
    if (/\d\s*(?:[~～–—-]|부터)\s*\d/.test(w)) return undefined;
    const one = singleTime(w);
    if (one) return { start: one.time };
    const m = /^(\d{1,2})(?::?(\d{2}))?$/.exec(w.trim());
    if (m && +m[1] < 24 && +(m[2] ?? 0) < 60) return { start: `${pad(+m[1])}:${m[2] ?? "00"}` };
    const p = parseDraft(`오늘 ${w}`, clock(), s.settings);
    return p.hasTime && p.time ? { start: p.time, end: p.end } : undefined;
  }

  /**
   * One way to change when something is (card edit, a dragged bar, ↑↓): day and/or time, the
   * reminders follow by the same shift, the entry is 「touched」 (the AI never overwrites it).
   * Saved at once, one ⌘Z / 되돌리기 puts it back.
   */
  function retime(id: string, day: string | null, t: { start: string; end?: string } | null | false, title = "", label = "옮김"): void {
    const x = findEntry(s, id);
    if (!x) return;
    const before = structuredClone(x);
    if (title) x.title = title.slice(0, 80);
    const shift = (from: string, to: string) => {
      const delta = fromStamp(to).getTime() - fromStamp(from).getTime();
      return (r: string) => stamp(new Date(fromStamp(r).getTime() + delta));
    };
    if (x.kind === "event") {
      const d = day ?? x.date;
      const wasAllDay = !x.start;
      const old = `${x.date}T${x.start ?? "09:00"}`;
      const dur = x.start && x.end ? mins(x.end) - mins(x.start) : s.settings.eventMinutes || 60;
      x.date = d;
      if (t !== false) {
        x.start = t ? t.start : null;
        x.end = t ? t.end ?? hm(Math.min(mins(t.start) + Math.max(dur, 10), 23 * 60 + 59)) : null;
      }
      // An alarm entered on an all-day item is an absolute clock time.
      x.reminders = x.reminders.map(shift(old, `${d}T${wasAllDay ? "09:00" : x.start ?? old.slice(11)}`));
    } else if (x.kind === "task") {
      const d = day ?? x.due;
      const old = `${x.due}T${x.dueTime ?? "09:00"}`;
      x.due = d;
      if (t !== false) x.dueTime = t ? t.start : null;
      x.noDue = false;
      x.reminders = x.reminders.map(shift(old, `${d}T${x.dueTime ?? "09:00"}`));
    } else if (x.kind === "period" && day) {
      const len = Math.round((parseDay(x.to).getTime() - parseDay(x.from).getTime()) / 864e5);
      x.from = day;
      x.to = ymd(addDays(parseDay(day), len));
    }
    x.touched = true;
    x.draft = false;
    x.review = undefined;
    log(s, { label, msg: x.title, src: adapter.origin, ref: x.id }, clock());
    record({ label: `「${before.title}」 ${label}`, run: () => {
      const y = findEntry(s, id);
      if (y) {
        for (const k of Object.keys(y)) delete (y as unknown as Record<string, unknown>)[k];
        Object.assign(y, before);
      }
      void act(() => undefined);
    } });
    highlight = x.id;
    const w = x.kind === "event" ? `${theme().fd(x.date)} ${x.start ? `${x.start}${x.end ? "–" + x.end : ""}` : "종일"}` : x.kind === "task" ? `${theme().fd(x.due)}${x.dueTime ? " " + x.dueTime : ""}까지` : "";
    toast(label === "옮김" ? `${x.title} → ${w}` : `고쳤어요: 「${x.title}」 ${w}`, undefined, true);
    void act(() => undefined);
  }

  /** ☆ → ★(노랑) → ★(빨강) → ☆, set by hand (the AI only suggests). One ⌘Z. */
  function cycleStar(id: string): void {
    const x = findEntry(s, id);
    if (!x) return;
    const before = x.star ?? 0;
    x.star = ((before + 1) % 3) as 0 | 1 | 2;
    delete x.starHint;
    record({ label: `「${x.title}」 별`, run: () => {
      x.star = before as 0 | 1 | 2;
      void act(() => undefined);
    } });
    void act(() => undefined);
  }

  /** A 루틴 done (or not) today. */
  function toggleRoutine(id: string): void {
    const r = s.routines.find((x) => x.id === id);
    if (!r) return;
    const k = ymd(cur);
    r.done = r.done.includes(k) ? r.done.filter((d) => d !== k) : [...r.done, k];
    void act(() => undefined);
  }

  /** 작업 시간: a to-do dragged onto the day table blocks time for it (30 minutes, 5-minute steps, resizable). */
  function blockWork(taskId: string, day: string, at: number, len = 30, sub?: number, quiet = false, exact = false): void {
    const t = findEntry(s, taskId);
    if (!t || t.kind !== "task") return;
    const step = sub !== undefined ? t.subs[sub] : undefined;
    const title = step ? step.title : t.title;
    const a = Math.max(0, Math.min(exact ? at : Math.round(at / 5) * 5, 24 * 60 - len));
    // 작업 시간 rings when it starts (11-02 알람 기본값).
    const ev: CalEvent = { id: newId(s, "e"), kind: "event", title, area: t.area, source: "하루표", createdAt: stamp(clock()), date: day, start: hm(a), end: hm(Math.min(a + len, 23 * 60 + 59)), provisional: false, reminders: [`${day}T${hm(a)}`].filter((r) => fromStamp(r).getTime() > clock().getTime()), workFor: t.id, ...(step ? { workSub: sub } : {}), touched: true };
    s.events.push(ev);
    if (quiet) return;
    record({ label: `「${title}」 작업 시간`, run: () => {
      ev.gone = true;
      void act(() => undefined);
    } });
    toast(`작업 시간: 「${title}」 ${hm(a)}–${ev.end}`, undefined, true);
    void act(() => undefined);
  }

  /** A new appointment drawn on the day table: asks for its title right there (over its first hour row). */
  function askNewEvent(day: string, a: number, b: number): void {
    const grid = root.querySelector<HTMLElement>(".dtg");
    const ly = grid?.querySelector<HTMLElement>(".dly");
    if (!grid || !ly) return;
    const S = Number(grid.dataset.s);
    const E = Number(grid.dataset.e);
    const p = hourPieces(a, b, S, E)[0];
    if (!p) return;
    ly.querySelector(".newev")?.remove();
    ly.insertAdjacentHTML("beforeend", `<div class="newev" style="top:${rowBox(gridW(grid), p.row).top}%;height:${rowBox(gridW(grid), p.row).height}%;left:${Math.min(p.x0, 0.5) * 100}%;width:max(50%, ${(p.x1 - p.x0) * 100}%)"><input placeholder="${hm(a)}–${hm(b)} 대화창처럼 쓰기 · Enter" aria-label="새 일정 이름" data-newev="${day}|${a}|${b}"></div>`);
    ly.querySelector<HTMLInputElement>(".newev input")?.focus();
  }

  /**
   * Words written in a box drawn on the day table (11-02 시안 13): read as in the chat (title, ★, 영역, 메모,
   * several things), but the day and time are the box's. A 기한 said in them stays the to-do's; the box
   * becomes its 작업 시간.
   */
  function putAt(day: string, a: number, b: number, text: string): void {
    const d = parseDay(day);
    const when = `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm(a)}부터 ${hm(b)}까지`;
    void analyze({ text: `${text} (${when})`, now: clock() }, { text, kind: "text" }, "하루표", text.slice(0, 40), { at: { day, a, b } });
  }

  /** The box's own day and time on what came out of its words (see putAt). */
  function pinAt(ids: string[], at: { day: string; a: number; b: number }): void {
    const xs = ids.map((id) => findEntry(s, id)).filter((x): x is Entry => !!x && !x.gone);
    const ev = xs.find((x): x is CalEvent => x.kind === "event" && !x.workFor);
    if (ev) {
      ev.date = at.day;
      ev.start = hm(at.a);
      ev.end = hm(at.b);
      ev.reminders = [stamp(new Date(fromStamp(`${at.day}T${hm(at.a)}`).getTime() - (s.settings.remindMinutes ?? 3) * 60e3))].filter((r) => fromStamp(r).getTime() > clock().getTime());
      return;
    }
    const t = xs.find((x): x is Task => x.kind === "task");
    if (t && !liveEvents(s).some((e) => e.workFor === t.id && e.date === at.day && e.start === hm(at.a))) blockWork(t.id, at.day, at.a, at.b - at.a, undefined, true);
  }

  let lastTask = "";
  let taskDraft = "";
  let taskDue = "";
  root.addEventListener("input", e => {
    const input = e.target as HTMLInputElement;
    if (input.matches(".task-entry input")) {
      taskDraft = input.value;
      if (taskDraft && !taskDue) taskDue = root.querySelector<HTMLSelectElement>("[data-task-due]")?.value ?? "";
    }
    if (input.matches("[data-task-due]")) taskDue = input.value;
  });
  root.addEventListener("submit", e => {
    if (!(e.target as Element).matches(".task-entry") || adapter.recordAction) return;
    e.preventDefault();
    const input = (e.target as HTMLFormElement).querySelector("input")!;
    const title = input.value.trim();
    if (!title) return input.focus();
    const deadline = (e.target as HTMLFormElement).querySelector<HTMLSelectElement>("[data-task-due]")?.value || ymd(cur);
    taskDue = taskDraft = input.value = "";
    const task: Task = { id: newId(s, "t"), kind: "task", title, source: "직접 입력", area: "personal",
      createdAt: stamp(clock()), due: deadline === "none" ? ymd(cur) : deadline, ...(deadline === "none" ? { noDue: true } : {}),
      dueTime: null, done: false, reminders: [], subs: [], touched: true };
    highlight = lastTask = task.id;
    s.tasks.push(task);
    today.filter = "all";
    record({ label: `「${title}」 넣기`, run: () => { task.gone = true; void act(() => undefined); } });
    log(s, { label: "넣음", msg: title, src: task.source, ref: task.id }, clock());
    input.focus();
    void act(() => undefined).then(() => {
      if (!saveProblem) toast(`${task.noDue ? "기한 없는" : theme().fd(task.due)} 할 일 추가 · Tab으로 하위 단계 입력`, undefined, true);
    });
  });

  function newEventDialog(slot?: { day: string; a: number; b: number }, repair?: {
    title:string; days:string[]; message:ChatMessage; lead?:number; at:string|null;
  }): void {
    if (root.querySelector("dialog.direct-event[open]")) return;
    if (slot && view==="day") {
      today.usedGrid = true;
      root.querySelector(".slot-help")?.setAttribute("hidden","");
      try { localStorage.setItem("bh-grid-used","1"); } catch {}
    }
    hideTip();
    clearGhost();
    const now = clock();
    const duration = s.settings.eventMinutes;
    const next = Math.ceil((mins(nowHM(now)) + 1) / 30) * 30;
    const start = slot?.a ?? (repair?.at ? mins(repair.at) : undefined) ?? (ymd(cur) === ymd(now) && next + duration < 1440 ? next : 540);
    const end = slot?.b ?? Math.min(start + duration, 1439);
    const recent = [...new Set(s.events.filter(x => !x.gone && x.start && x.touched).reverse().map(x => x.start!))].slice(0, 3);
    const preset = (time: string, label: string) => `<button type="button" data-clock="${escapeHtml(time)}">${label}</button>`;
    const periods = s.settings.periods;
    const day = slot?.day ?? repair?.days[0] ?? ymd(cur);
    const dialog = document.createElement("dialog");
    dialog.className = slot ? "direct-event quick-slot" : "direct-event";
    dialog.setAttribute("aria-label", "일정 추가");
    dialog.innerHTML = `<form>
      <strong>${slot ? `${theme().fd(day)} · ${hm(start)}–${hm(end)} · ${end - start}분` : "일정 추가"}</strong>
      <small class="slot-conflict wide" role="status" hidden></small>
      <input name="title" aria-label="일정 제목" placeholder="${slot ? "일정 제목 · Enter로 저장" : "일정 제목"}" required pattern=".*\\S.*" maxlength="80" autofocus>
      <div class="pair-event">
        <button type="button" data-pair aria-expanded="false">＋ 같은 시간에 일정 추가</button>
        <input name="secondTitle" aria-label="두 번째 일정 제목" placeholder="두 번째 일정 제목" required pattern=".*\\S.*" maxlength="80" disabled hidden>
      </div>
      <label>날짜<input name="day" type="date" required value="${day}"></label>
      <label>영역<select name="area"><option value="personal">개인</option><option value="school">학교</option><option value="outside">외부</option></select></label>
      <label><input name="allDay" type="checkbox"> 종일</label>
      <label data-relative>알림<select name="lead">${[...new Set([repair?.lead ?? s.settings.remindMinutes ?? 3, 0, 5, 10, 30, 60, -1])].map(n => `<option value="${n}">${n < 0 ? "없음" : n === 0 ? "시작할 때" : n + "분 전"}</option>`).join("")}</select></label>
      <label data-absolute hidden>당일 알림 (선택)<input name="alarmTime" type="text" inputmode="numeric" placeholder="없음 · 예 1210" maxlength="5" pattern="(?:[01]?[0-9]|2[0-3]):?[0-5][0-9]" title="1210 또는 12:10처럼 입력하세요" disabled></label>
      <fieldset><label>시작<input name="start" type="time" required value="${hm(start)}"></label>
      <label>종료<input name="end" type="time" required value="${hm(end)}"></label></fieldset>
      <small class="wide slot-notice" role="status" hidden></small>
      <details class="extra-days"><summary>여러 날짜에 추가</summary><div>
        <input type="date" aria-label="추가할 날짜" name="extra"><button type="button" data-extra>날짜 추가</button><button type="button" data-week>다음 주</button>
      </div><div class="day-tags"></div></details>
      <section class="clock-tools">
        <div><input aria-label="숫자로 시각 입력" inputmode="numeric" maxlength="4" placeholder="예 1320" name="digits">
        <label><input type="checkbox" name="keep"> 길이 유지</label></div>
        <div>${periods.map((t,i) => preset(t, (i+1)+"교시")).join("")}</div>
        <div>${preset(nowHM(now),"현재")}${preset(s.settings.lunch,"점심")}${periods.length ? preset(periods[periods.length-1].slice(-5),"수업 후") : ""}${preset(hm(Math.max(0,mins(s.settings.offWork)-10)),"퇴근 10분 전")}</div>
        ${recent.length ? `<div>최근 ${recent.map(t => preset(t,t)).join("")}</div>` : ""}
      </section>
      <footer>${slot ? '<button type="button" data-expand>상세 설정</button><button type="button" data-interpret title="대화창처럼 분석해 선택한 시간에 넣기">대화로 해석</button>' : ""}<button type="button" data-cancel>취소</button><button type="submit">추가</button></footer>
    </form>`;
    root.append(dialog);
    const form = dialog.querySelector("form")!;
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const times = form.querySelector("fieldset")!;
    const a = field("start"), b = field("end");
    field("allDay").onchange = () => {
      times.hidden = times.disabled = field("lead").disabled = field("allDay").checked;
      form.querySelector<HTMLElement>("[data-relative]")!.hidden = times.hidden;
      form.querySelector<HTMLElement>("[data-absolute]")!.hidden = field("alarmTime").disabled = !times.hidden;
      field("digits").disabled = times.hidden;
      form.querySelector<HTMLElement>(".clock-tools")!.hidden = times.hidden;
    };
    const keep = field("keep");
    keep.checked = !slot;
    let span = end - start;
    const days = new Set<string>();
    const absoluteTime = () => {
      const parts = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec(field("alarmTime").value);
      return parts ? `${parts[1].padStart(2,"0")}:${parts[2]}` : "";
    };
    field("alarmTime").onblur = () => {
      if (absoluteTime()) field("alarmTime").value = absoluteTime();
    };
    const alarmTime = (date: string): Date | null => {
      const lead = Number(field("lead").value);
      if (times.disabled) return absoluteTime() ? fromStamp(`${date}T${absoluteTime()}`) : null;
      return a.value && lead >= 0 ? new Date(fromStamp(`${date}T${a.value}`).getTime() - lead * 60000) : null;
    };
    const notice = form.querySelector<HTMLElement>(".slot-notice")!;
    const conflicts = form.querySelector<HTMLElement>(".slot-conflict")!;
    const previewConflicts = () => {
      const active = new Set([field("day").value, ...days]);
      const now = clock();
      const past = [...active].filter(d => {
        const r = d && alarmTime(d);
        return r && r <= now;
      });
      const invalid = !times.disabled && a.value && b.value && b.value <= a.value;
      notice.textContent = invalid ? "종료 시각을 시작보다 늦게 정하세요" :
        past.length ? `알림 시각이 지난 ${past.length}건은 알림 없이 저장돼요` :
        times.disabled && absoluteTime() ? `당일 ${absoluteTime()}에 알림` : "";
      notice.hidden = !notice.textContent;
      const overlaps = !times.disabled && a.value && b.value > a.value ? s.events.filter(x =>
        !x.gone && (!x.sample || s.settings.showSamples) && active.has(x.date) && x.start && x.start < b.value &&
        (x.end ? mins(x.end) : mins(x.start) + duration) > mins(a.value)) : [];
      const x = overlaps[0];
      conflicts.hidden = !x;
      conflicts.textContent = x ? `겹침 · ${active.size > 1 ? theme().fd(x.date) + " " : ""}${x.start} ${x.title}${overlaps.length > 1 ? " 외 "+(overlaps.length-1)+"건" : ""}` : "";
      conflicts.title = conflicts.textContent;
    };
    form.addEventListener("input", e => {
      if ((e.target as HTMLInputElement).name !== "title") previewConflicts();
    });
    form.addEventListener("change", previewConflicts);
    const drawDays = () => {
      days.delete(field("day").value);
      previewConflicts();
      const tags = form.querySelector<HTMLElement>(".day-tags")!;
      tags.replaceChildren();
      for (const d of [...days].sort()) {
        const tag = document.createElement("button");
        tag.type = "button";
        tag.textContent = theme().fd(d) + " ×";
        tag.title = "이 날짜 빼기";
        tag.onclick = () => { days.delete(d); drawDays(); };
        tags.append(tag);
      }
      form.querySelector("summary")!.textContent = days.size ? `전체 ${days.size+1}일에 추가` : "여러 날짜에 추가";
      const count = (days.size+1)*(field("secondTitle").disabled ? 1 : 2);
      form.querySelector("button[type=submit]")!.textContent = count > 1 ? `${count}건 추가` : "추가";
    };
    const addDate = () => {
      if (field("extra").value) { days.add(field("extra").value); field("extra").value = ""; drawDays(); }
    };
    const pair = form.querySelector<HTMLButtonElement>("[data-pair]")!;
    const second = field("secondTitle");
    pair.onclick = () => {
      const show = second.disabled;
      second.hidden = second.disabled = !show;
      pair.setAttribute("aria-expanded",String(show));
      pair.textContent = show ? "− 두 번째 일정 빼기" : "＋ 같은 시간에 일정 추가";
      const interpret = form.querySelector<HTMLButtonElement>("[data-interpret]");
      if (interpret) interpret.hidden = show;
      drawDays();
      if (dialog.style.top) dialog.style.top = Math.max(8, Math.min(parseFloat(dialog.style.top),innerHeight-dialog.offsetHeight-8))+"px";
      (show ? second : field("title")).focus();
    };
    field("day").onchange = drawDays;
    form.querySelector<HTMLButtonElement>("[data-extra]")!.onclick = addDate;
    form.querySelector<HTMLButtonElement>("[data-week]")!.onclick = () => {
      if (field("day").value) days.add(plusWeek([...days,field("day").value].sort().at(-1)!));
      drawDays();
    };
    if (repair) {
      field("title").value = repair.title.slice(0,80);
      repair.days.slice(1).forEach(d=>days.add(d));
      drawDays();
      form.querySelector("details")!.open = days.size > 0;
      form.querySelector("strong")!.textContent = "등록할 날짜와 시각을 확인하세요";
    }
    const digits = field("digits");
    const setClock = (spec: string) => {
      const [from, to] = spec.split("-");
      a.value = from;
      if (to) b.value = to;
      else if (keep.checked) b.value = hm(Math.min(mins(from) + span, 1439));
      digits.value = "";
      digits.setCustomValidity("");
      b.setCustomValidity("");
      if (b.value > a.value) span = mins(b.value) - mins(a.value);
      previewConflicts();
    };
    digits.oninput = () => {
      const v = digits.value;
      digits.setCustomValidity(v ? "시각을 네 자리로 입력하세요" : "");
      if (/^([01]\d|2[0-3])[0-5]\d$/.test(v)) setClock(v.slice(0,2) + ":" + v.slice(2));
    };
    form.querySelectorAll<HTMLButtonElement>("[data-clock]").forEach(btn => btn.onclick = () => setClock(btn.dataset.clock!));
    for (const input of [a,b]) {
      const nudge = (n: number) => {
        if (!input.value) return;
        input.value = hm(Math.max(0, Math.min(1439, mins(input.value) + n)));
        input.dispatchEvent(new Event("input", {bubbles:true}));
      };
      input.onwheel = e => {
        if (document.activeElement !== input || !e.deltaY) return;
        e.preventDefault();
        nudge(e.deltaY < 0 ? 5 : -5);
      };
      input.onkeydown = e => {
        if (!["ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        nudge(e.key === "ArrowUp" ? 5 : -5);
      };
    }
    a.oninput = () => {
      if (a.value && keep.checked) b.value = hm(Math.min(mins(a.value) + span, 1439));
      if (b.value > a.value) span = mins(b.value) - mins(a.value);
      b.setCustomValidity("");
    };
    keep.onchange = () => {
      if (keep.checked && a.value && b.value <= a.value) {
        b.value = hm(Math.min(mins(a.value) + span, 1439));
        b.setCustomValidity("");
      }
    };
    b.oninput = () => { if (b.value > a.value) span = mins(b.value) - mins(a.value); b.setCustomValidity(""); };
    dialog.onkeydown = (e) => e.stopPropagation();
    dialog.onclose = () => {
      dialog.remove();
      if (slot) clearGhost();
    };
    form.querySelector<HTMLButtonElement>("[data-cancel]")!.onclick = () => dialog.close();
    if (slot) {
      form.querySelector<HTMLButtonElement>("[data-expand]")!.onclick = () => {
        dialog.classList.remove("quick-slot");
        dialog.style.removeProperty("left");
        dialog.style.removeProperty("top");
        form.querySelector("strong")!.textContent = "일정 추가";
        field("title").focus();
      };
      form.querySelector<HTMLButtonElement>("[data-interpret]")!.onclick = () => {
        const text = field("title").value.trim();
        if (!text) return field("title").focus();
        dialog.close();
        putAt(slot.day, slot.a, slot.b, text);
      };
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      const title = field("title").value.trim();
      if (!title || !dialog.open) return;
      if (!times.disabled && b.value <= a.value) {
        b.setCustomValidity("종료 시각을 시작보다 늦게 선택하세요.");
        return void b.reportValidity();
      }
      const day = field("day").value;
      const start = times.disabled ? null : a.value;
      const end = times.disabled ? null : b.value;
      const area = field("area").value as CalEvent["area"];
      const now = clock();
      addDate();
      const alarm = alarmTime(day);
      dialog.close();
      const titles = second.disabled ? [title] : [title, second.value.trim()];
      const added: CalEvent[] = [];
      for (const date of [day,...days]) {
        const r = alarmTime(date);
        for (const name of titles) {
          const item: CalEvent = {
            id: newId(s,"e"), kind:"event", title:name, area, source:"직접 입력", createdAt:stamp(now),
            date, start, end, provisional:false, reminders:r && r > now ? [stamp(r)] : [], touched:true,
          };
          s.events.push(item);
          added.push(item);
        }
      }
      const ev = added[0];
      if (repair?.message.intake) {
        const link = repair.message.intake;
        link.repaired = [...(link.repaired ?? []), ...added.map(x => x.id)];
      }
      highlight = picked = ev.id;
      record({ label: `「${title}」 ${added.length}건 넣기`, run: () => {
        for (const x of added) x.gone = true;
        void act(() => undefined);
      } });
      const when = `${theme().fd(day)} ${start ? start + "–" + end : "종일"}`;
      for (const item of added.slice(0,titles.length)) log(s, { label: "넣음", msg: `${when} ${item.title}`, src: item.source, ref: item.id }, now);
      cur = parseDay(day);
      if (view === "memo" || view === "pri") view = "day";
      const missed = alarm ? added.filter(x => !x.reminders.length).length : 0;
      const warning = missed ? ` · 알림 시각이 지난 ${missed}건은 예약하지 않았어요` : "";
      void act(() => undefined).then(() => {
        if (!saveProblem && !pendingWrites) toast(`${when} 「${titles.join(" · ")}」 ${added.length > 1 ? added.length+"건 " : ""}추가했어요${warning}`, undefined, true);
      });
    };
    // Return focus to a calendar control so ⌘Z undoes the addition, not text in the chat.
    root.querySelector<HTMLButtonElement>("[data-new-event]")?.focus({ preventScroll: true });
    previewConflicts();
    dialog.showModal();
    // In WKWebView the mouse-up that opened a dialog can leave focus on the dialog itself.
    const titleInput = field("title");
    titleInput.focus({preventScroll:true});
    const recoverTitleFocus = () => {
      const active = document.activeElement;
      if (dialog.open && (active === dialog || active === document.body)) titleInput.focus({preventScroll:true});
    };
    dialog.addEventListener("focus", recoverTitleFocus);
    window.requestAnimationFrame?.(recoverTitleFocus);
    if (slot && (view !== "day" || today.school)) dialog.classList.add("centered");
    if (slot && view === "day" && today.school) markSchool(start,end);
    if (slot && view === "day") {
      const grid = root.querySelector<HTMLElement>(".dtg");
      if (!grid) return;
      drawGhost(grid, start, end);
      const box = grid.querySelector(".sg.ghost")?.getBoundingClientRect();
      if (box) {
        dialog.style.left = `${Math.max(8, Math.min(box.left, innerWidth - dialog.offsetWidth - 8))}px`;
        const y = box.bottom + 6;
        dialog.style.top = `${y + dialog.offsetHeight < innerHeight - 8 ? y : Math.max(8, box.top - dialog.offsetHeight - 6)}px`;
      }
    }
  }

  /** 다른 날로: keeps the time, moves the reminders with it. */
  function moveTo(id: string, day: string): void {
    const x = findEntry(s, id);
    if (!x || (x.kind !== "event" && x.kind !== "task" && x.kind !== "period")) return;
    retime(id, day, false, "", "옮김");
  }

  /** The day a move menu choice means, from the entry's own day. */
  function moveTarget(id: string, how: string): string | null {
    const x = findEntry(s, id);
    if (!x) return null;
    const base = parseDay(x.kind === "event" ? x.date : x.kind === "task" ? x.due : x.kind === "period" ? x.from : ymd(clock()));
    const from = parseDay(ymd(clock())) > base ? parseDay(ymd(clock())) : base;
    if (how === "tomorrow") return ymd(addDays(from, 1));
    if (how === "weekday") {
      let d = addDays(from, 1);
      while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1);
      return ymd(d);
    }
    if (how === "nextweek") return ymd(addDays(base, 7));
    return /^\d{4}-\d{2}-\d{2}$/.test(how) ? how : null;
  }

  /** 「날짜 옮기기」 menu (right click, or the card's ↦): 내일 · 다음 평일 · 다음 주 같은 요일 · 달력. */
  let ctxMenu: { id: string; month: Date } | null = null;
  function renderCtx(x = 0, y = 0): void {
    const el = root.querySelector<HTMLElement>("#bhCtx");
    if (!el) return;
    if (!ctxMenu) {
      el.hidden = true;
      return;
    }
    const e = findEntry(s, ctxMenu.id);
    if (!e) return;
    const fd = theme().fd;
    const pick = (how: string, label: string) => {
      const d = moveTarget(ctxMenu!.id, how);
      return d ? `<button data-mv="${d}">${label}<span>${fd(d)}</span></button>` : "";
    };
    const m = ctxMenu.month;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i - mon0(first)));
    // 링크·파일 (11-11): open what is on it, or put a file, a folder or the copied link on it — no 상세 창.
    const lk = e.kind === "event" || e.kind === "task" ? e.links ?? [] : null;
    const links = lk === null ? "" : `<div class="cm-h">링크·파일</div>${lk.map((l, i) => `<button data-lkopen="${e.id}|${i}" class="cm-lk">${linkIcon(l.href)}<span>${escapeHtml(linkName(l))}</span></button>`).join("")}${adapter.pickFile ? '<button data-cmlink="file">파일 붙이기…</button><button data-cmlink="folder">폴더 붙이기…</button>' : ""}<button data-cmlink="paste">복사한 링크 붙이기</button><div class="cm-sep"></div>`;
    const ops = !adapter.recordAction && (e.kind === "event" || e.kind === "task") ?
      `<div class="row-actions">${[["dup","복제"],["week","다음 주 복제"],["del","지우기"]].map(([code,text]) => `<button data-row="${e.id}" data-bulk="${code}">${text}</button>`).join("")}</div>` : "";
    el.innerHTML = `${ops}${links}<div class="cm-h">「${escapeHtml(e.title)}」 날짜 옮기기</div>${pick("tomorrow", "내일")}${pick("weekday", "다음 평일")}${pick("nextweek", "다음 주 같은 요일")}
      <div class="cm-cal"><div class="cm-mh"><button data-mvm="-1" aria-label="이전 달">‹</button><b>${m.getFullYear()}. ${m.getMonth() + 1}.</b><button data-mvm="1" aria-label="다음 달">›</button></div><div class="cm-g">${DOW_MON.split("").map((d) => `<i>${d}</i>`).join("")}${cells.map((d) => `<button data-mv="${ymd(d)}" class="${d.getMonth() === m.getMonth() ? "" : "out"} ${ymd(d) === ymd(clock()) ? "td" : ""}">${d.getDate()}</button>`).join("")}</div></div>`;
    el.hidden = false;
    if (x || y) {
      const base = root.getBoundingClientRect();
      el.style.left = `${Math.max(6, Math.min(x - base.left, base.width - 236))}px`;
      el.style.top = `${Math.max(6, Math.min(y - base.top, base.height - el.offsetHeight - 6))}px`;
    }
  }

  /** The date in the header opens a small month to jump to a day (오늘 on top). */
  let pickMonth: Date | null = null;
  function renderPick(): void {
    const el = root.querySelector<HTMLElement>("#bhPick");
    if (!el) return;
    if (!pickMonth) {
      el.hidden = true;
      return;
    }
    const m = pickMonth;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i - mon0(first)));
    const k = ymd(cur);
    el.innerHTML = `<button data-pickgo="${ymd(clock())}">오늘<span>${theme().fd(ymd(clock()))}</span></button>
      <div class="cm-cal"><div class="cm-mh"><button data-pickm="-1" aria-label="이전 달">‹</button><b>${m.getFullYear()}. ${m.getMonth() + 1}.</b><button data-pickm="1" aria-label="다음 달">›</button></div><div class="cm-g">${DOW_MON.split("").map((d) => `<i>${d}</i>`).join("")}${cells.map((d) => `<button data-pickgo="${ymd(d)}" class="${d.getMonth() === m.getMonth() ? "" : "out"} ${ymd(d) === ymd(clock()) ? "td" : ""} ${ymd(d) === k ? "sel" : ""}">${d.getDate()}</button>`).join("")}</div></div>`;
    const b = root.querySelector<HTMLElement>("[data-datepick]")?.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    if (b) {
      el.style.left = `${Math.max(6, b.left - base.left)}px`;
      el.style.top = `${b.bottom - base.top + 6}px`;
    }
    if (el.hidden) reveal(el, "translateY(-6px)");
    el.hidden = false;
  }

  /** 「일정 ↔ 할 일」 on a card: an appointment becomes a deadline (its start) and back. */
  function swapKind(key: string): string | undefined {
    const id = key.slice(key.indexOf("|") + 1);
    const x = findEntry(s, id);
    if (!x || (x.kind !== "event" && x.kind !== "task")) return;
    const common = { title: x.title, details: x.details, area: x.area, source: x.source, createdAt: stamp(clock()), touched: true, star: x.star };
    const made: Entry = x.kind === "event"
      ? { ...common, id: newId(s, "t"), kind: "task", due: x.date, dueTime: x.start, done: false, reminders: x.reminders.slice(), subs: [] }
      : { ...common, id: newId(s, "e"), kind: "event", date: x.due, start: x.dueTime, end: x.dueTime ? hm(Math.min(mins(x.dueTime) + (s.settings.eventMinutes || 60), 23 * 60 + 59)) : null, provisional: false, reminders: x.reminders.slice() };
    if (made.kind === "event") s.events.push(made);
    else s.tasks.push(made);
    x.gone = true;
    for (const m of s.chat) if (m.refs?.includes(x.id)) m.refs = m.refs.map((r) => (r === x.id ? made.id : r));
    record({ label: `「${x.title}」 ${made.kind === "event" ? "일정으로" : "할 일로"}`, run: () => {
      made.gone = true;
      x.gone = false;
      void act(() => undefined);
    } });
    toast(`${made.kind === "event" ? "일정" : "할 일"}으로 바꿨어요: 「${x.title}」`, undefined, true);
    void act(() => undefined);
    return made.id;
  }

  /** 기억 일괄 태그: the ones the rules left without a topic, one AI call; the 학반 rule tags stay. One ⌘Z. */
  async function tagByAi(): Promise<void> {
    if (!adapter.tagMemos || memo.busy) return;
    const { lines } = untaggedLines(s);
    if (!lines.length) return;
    const existing = [...new Set(liveNotes(s).flatMap((n) => tagsOf(n)).filter((t) => !isClassTag(t)))];
    memo.busy = true;
    render();
    try {
      const got = await adapter.tagMemos(lines, existing);
      const was = s.notes.map((n) => [n, n.tags] as const);
      let n = 0;
      for (const { id, tags } of got) {
        const x = s.notes.find((y) => y.id === id);
        const add = tags.map(cleanTag).filter((t) => t && !isClassTag(t));
        if (!x || x.tags !== undefined || !add.length) continue;
        x.tags = [...new Set([...add, ...tagsOf(x).filter(isClassTag)])].slice(0, 3);
        n++;
      }
      record({ label: `AI 태그 ${n}개`, run: () => {
        for (const [x, t] of was) x.tags = t;
        void act(() => undefined);
      } });
      toast(n ? `AI가 ${n}개에 태그를 달았어요 · ⌘Z 되돌리기` : "AI가 더 달 태그를 찾지 못했어요", undefined, !!n);
    } catch (e) {
      toast(friendlyError(e));
    } finally {
      memo.busy = false;
      void act(() => undefined);
    }
  }

  /**
   * 태그 관리: rename a tag on every 기억 (to a name already used = 합치기), or take it off (to null).
   * Rule tags become the 기억's own then. One ⌘Z.
   */
  function retag(from: string, to: string | null): void {
    const name = to === null ? null : cleanTag(to);
    if (name === "" || name === from) {
      memo.edit = null;
      return render();
    }
    const was = s.notes.map((n) => [n, n.tags] as const);
    let n = 0;
    for (const x of s.notes) {
      if (x.gone || !tagsOf(x).includes(from)) continue;
      x.tags = [...new Set(tagsOf(x).flatMap((t) => (t === from ? (name ? [name] : []) : [t])))];
      n++;
    }
    memo.edit = null;
    memo.tags = memo.tags.filter((t) => t !== from);
    record({ label: `태그 #${from}`, run: () => {
      for (const [x, t] of was) x.tags = t;
      void act(() => undefined);
    } });
    toast(name ? `#${from} → #${name} · ${n}개` : `#${from} 태그를 지웠어요 · ${n}개 (기억은 그대로)`, undefined, true);
    void act(() => undefined);
  }

  /** 복제 (panel): the same entry once more, opened in the panel. One ⌘Z takes it away. */
  const selection = new Set<string>();
  let selectionAnchor = "";
  function collect(ids: string[]): Timed[] {
    return [...new Set(ids)].map(id => findEntry(s,id)).filter((x): x is Timed => !!x && !x.gone && (x.kind === "event" || x.kind === "task"));
  }
  function chosen(): Timed[] {
    if (selection.size) return collect([...selection]);
    if (mergeSel.size) return collect([...mergeSel]);
    const active = (document.activeElement as HTMLElement)?.closest<HTMLElement>("[data-ev]")?.dataset.ev;
    const id = detailId ?? active ?? picked;
    if (!id || (!detailId && !active && ![...root.querySelectorAll<HTMLElement>("#bhMain [data-ev]")].some(el => el.dataset.ev === id && el.getClientRects().length))) return [];
    return collect([id]);
  }
  function drawSelection(): void {
    root.querySelectorAll(".multi-picked").forEach(el => el.classList.remove("multi-picked"));
    root.querySelector(".bulk-bar")?.remove();
    if (!selection.size) return;
    root.querySelectorAll<HTMLElement>("#bhMain [data-ev]").forEach(el => {
      if (selection.has(el.dataset.ev!)) el.classList.add("multi-picked");
    });
    root.insertAdjacentHTML("beforeend", `<div class="bulk-bar" role="toolbar" aria-label="선택 항목">
      <b>${selection.size}개 선택</b><button data-bulk="edit">일괄 수정</button><button data-bulk="dup">복제</button><button data-bulk="del">지우기</button><button data-bulk="clear">해제</button></div>`);
  }
  function clearSelection(): void {
    selection.clear();
    selectionAnchor = "";
    mergeSel.clear();
    drawSelection();
  }
  function changeRows(rows: Timed[], title: string, mutate: (x:Timed,i:number) => void): void {
    if (!rows.length) return;
    const before = structuredClone(rows);
    rows.forEach((x,i) => { mutate(x,i); x.touched = true; x.draft = false; });
    const label = `${rows.length}개 ${title}`;
    record({ label, run: () => {
      rows.forEach((x,i) => restoreRow(x, before[i]));
      void act(() => undefined);
    } });
    log(s,{label:title,msg:label,src:adapter.origin,ref:rows[0].id},clock());
    clearSelection();
    void act(() => undefined);
    toast(label,undefined,true);
  }
  function announceCopies(copies: Timed[]): void {
    if (!copies.length) return;
    const label = `${copies.length}개 복제`;
    record({label,run: () => { copies.forEach(t => t.gone = true); void act(() => undefined); }});
    clearSelection();
    highlight = picked = copies[0].id;
    void act(() => undefined);
    toast(label,undefined,true);
  }
  function copyRows(rows: Timed[], day?: string, start?: string): void {
    announceCopies(rows.map(x => insertCopy(s,x,clock(),day,start)));
  }

  function sheet(title:string, html:string): HTMLDialogElement {
    hideTip();
    const box = document.createElement("dialog");
    box.className = "direct-event tool-sheet";
    box.setAttribute("aria-label",title);
    box.innerHTML = `<header><strong>${escapeHtml(title)}</strong><button type="button" aria-label="닫기" data-dismiss>${ICON.x}</button></header>${html}`;
    root.append(box);
    box.querySelector<HTMLButtonElement>("[data-dismiss]")!.onclick = () => box.close();
    box.onkeydown = e => e.stopPropagation();
    box.onclose = () => box.remove();
    box.showModal();
    return box;
  }

  function bulkEdit(rows: Timed[]): void {
    if (!rows.length) return;
    const box = sheet(`${rows.length}개 일괄 수정`, `<form>
      <div class="wide item-list">${rows.map(x => `<div>${escapeHtml(x.title)} · ${theme().fd(dayOf(x))}</div>`).join("")}</div>
      <label>같은 날짜로 이동<input type="date" name="date"></label><label>시각 변경<input type="time" name="start" max="23:58"></label>
      <label>중요도<select name="star"><option value="">유지</option><option value="0">없음</option><option value="1">노랑</option><option value="2">빨강</option></select></label>
      <label data-relative>알림<select name="lead"><option value="">유지</option><option value="-1">없음</option><option value="0">시작할 때</option>${[3,5,10,30,60].map(m=>`<option value="${m}">${m}분 전</option>`).join("")}</select></label>
      <div class="wide" role="alert"></div><footer><button type="submit">일괄 적용</button></footer></form>`);
    const form = box.querySelector("form")!;
    form.onsubmit = e => {
      e.preventDefault();
      const data = new FormData(form);
      const read = (k:string) => String(data.get(k) ?? "");
      const day = read("date"), at = read("start"), star = read("star"), lead = read("lead");
      const error = box.querySelector<HTMLElement>("[role=alert]")!;
      if (!day && !at && !star && !lead) { error.textContent = "바꿀 항목을 하나 이상 선택하세요"; return; }
      const reminders = rows.map(x => {
        const time = at || (x.kind === "event" ? x.start : x.dueTime);
        return time && (day || !(x.kind === "task" && x.noDue)) ? new Date(fromStamp(`${day || dayOf(x)}T${time}`).getTime() - Number(lead)*60000) : null;
      });
      if (lead && lead !== "-1" && reminders.some(r => !r || r <= clock())) { error.textContent = "날짜와 시각을 확인하세요. 미래 알림만 설정할 수 있어요."; return; }
      box.close();
      changeRows(rows,"변경",(x,i) => {
        if (day || at) place(x,day || dayOf(x),at || undefined);
        if (star) x.star = Number(star) as 0|1|2;
        if (lead) x.reminders = lead === "-1" ? [] : [stamp(reminders[i]!)];
      });
    };
  }
  function bulkAction(action:string, rows = chosen()): void {
    if (action === "clear") { clearSelection(); return render(); }
    if (!rows.length) return toast("먼저 일정이나 할 일을 선택하세요");
    if (action === "edit") return bulkEdit(rows);
    if (action === "dup") return copyRows(rows);
    if (action === "week") return announceCopies(rows.map(x => insertCopy(s,x,clock(),plusWeek(dayOf(x)))));
    if (action === "del") {
      picked = null;
      return changeRows(rows,"지움",x => { x.gone = true; });
    }
  }

  function duplicateEntry(id: string): void {
    const x = findEntry(s, id);
    if (!x) return;
    const y = { ...structuredClone(x), id: newId(s, x.kind === "event" ? "e" : x.kind === "task" ? "t" : x.kind === "period" ? "p" : "n"), createdAt: stamp(clock()), source: "복제", touched: true, draft: false } as Entry;
    if (y.kind === "event") s.events.push(y);
    else if (y.kind === "task") s.tasks.push(y);
    else if (y.kind === "period") s.periods.push(y);
    else s.notes.push(y);
    detailId = y.id;
    record({ label: `「${x.title}」 복제`, run: () => {
      y.gone = true;
      void act(() => undefined);
    } });
    toast(`복제했어요: 「${x.title}」`, undefined, true);
    void act(() => undefined);
  }

  /** 루틴으로 (panel): a timed entry becomes a 루틴 on its weekday (평일이면 평일), the entry stays. */
  function toRoutine(id: string): void {
    const x = findEntry(s, id);
    const at = x?.kind === "event" ? x.start : x?.kind === "task" ? x.dueTime : null;
    if (!x || !at || (x.kind !== "event" && x.kind !== "task")) return;
    const wd = parseDay(x.kind === "event" ? x.date : x.due).getDay();
    const r: Routine = { id: newId(s, "r"), title: x.title.slice(0, 60), at, repeat: wd >= 1 && wd <= 5 ? "weekdays" : [wd], done: [], createdAt: stamp(clock()) };
    s.routines.push(r);
    record({ label: `루틴 「${r.title}」`, run: () => {
      r.gone = true;
      void act(() => undefined);
    } });
    toast(`루틴으로 만들었어요: ${wd >= 1 && wd <= 5 ? "평일" : "매주 " + "일월화수목금토"[wd]} ${at} ${r.title} · 설정 → 루틴에서 고침`, undefined, true);
    void act(() => undefined);
  }

  /** 「X 18일로 옮겨」 「X 내일로 미뤄」: the entry whose title matches goes to that day. */
  async function moveBySentence(v: string, src: string): Promise<boolean> {
    const rt = MOVE_RE.test(v.trim()) ? null : RETIME_RE.exec(v.trim());
    const m = rt ? ([rt[0], rt[1], rt[2] ?? ""] as const) : MOVE_RE.exec(v.trim());
    if (!m) return false;
    const now = clock();
    const today = ymd(now);
    // The new time (「4시」 is the afternoon, as everywhere else).
    const said = rt ? parseDraft(`${rt[3]} 회의`, now, s.settings) : null;
    const at = said?.hasTime ? said.time : null;
    if (rt && !at) return false;
    let day: string | null = null;
    const d1 = /^(\d{1,2})일$/.exec(m[2]);
    if (d1) {
      let d = new Date(now.getFullYear(), now.getMonth(), Number(d1[1]));
      if (ymd(d) < today) d = new Date(now.getFullYear(), now.getMonth() + 1, Number(d1[1]));
      day = ymd(d);
    } else if (m[2].replace(/\s/g, "") === "다음주") day = ymd(addDays(parseDay(today), 7));
    else if (m[2]) day = parseRule(`${m[2]} 일정`, now).date;
    if (!day && !at) return false;
    const name = m[1].trim();
    const hits = (await askIndex()).search(name).filter((h) => h.cover >= 0.6 && ["event", "task", "period"].includes(h.doc.kind));
    // Only a sure single match moves here; none or several (two 교과협의회) go to the AI path, which finds
    // the one by the day said or asks in 확인할 것 (it used to take the first hit, even a past one).
    const live = [...new Set(hits.map((h) => findEntry(s, h.doc.id)))].filter((e): e is CalEvent | Task | Period => !!e && !e.gone && !e.draft && !(e.kind === "task" && e.done) && !(e.kind === "event" && e.date < today) && !(e.kind === "period" && e.to < today));
    if (live.length !== 1) return false;
    const x = live[0];
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src });
    if (at && x.kind !== "period") retime(x.id, day, { start: at }, "", "옮김");
    else if (day) moveTo(x.id, day);
    else {
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: `「${x.title}」은(는) 시각이 없는 기간이에요` });
      await save();
      render();
      return true;
    }
    const y = findEntry(s, x.id)!;
    const when = y.kind === "event" ? `${theme().fd(y.date)}${y.start ? " " + y.start : ""}` : y.kind === "task" ? `${theme().fd(y.due)}${y.dueTime ? " " + y.dueTime : ""}` : theme().fd(day!);
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: `→ ${when}`, refs: [x.id] });
    await save();
    render();
    return true;
  }

  /** 「매일 8시 20분 메일 확인 루틴」 「평일 15:55 종례 반복」 「화·목 12시 20분 급식 지도 루틴」 → 루틴. */
  function addRoutineBySentence(v: string, src: string): boolean {
    const rep = /(매일|평일|주중|(?:매주\s*)?([월화수목금토일](?:\s*[·,]?\s*[월화수목금토일])*)\s*(?:요일)?(?:마다)?)/.exec(v);
    // Only when 「루틴」 「반복」 is said (11-02: 「반복은 내가 명시적으로 말할게, 함부로 넣지 마」).
    if (!rep || !/루틴|반복/.test(v)) return false;
    const w = timeWords(v.replace(rep[0], " "), s.settings);
    // 「0820~0830」: a start and an end.
    const span = timeRange(w);
    const one = span ? { time: span.start, rest: span.rest } : singleTime(w);
    const r0 = parseRule(w, clock());
    const at = one?.time ?? (r0.hasTime ? r0.time : null);
    if (!at) return false;
    const days = rep[2] ? [...new Set(rep[2].replace(/[\s·,]/g, "").split("").map((c) => "일월화수목금토".indexOf(c)).filter((n) => n >= 0))] : null;
    const repeat = rep[1].startsWith("매일") ? "daily" as const : /평일|주중/.test(rep[1]) ? "weekdays" as const : days ?? "daily";
    const title = (one ? one.rest : r0.title).replace(/루틴|반복|마다|에\s|하기\s*$/g, " ").replace(/\d{1,2}시(\s*\d{1,2}분)?/g, " ").replace(/\s+/g, " ").trim() || "루틴";
    const now = clock();
    const r: Routine = { id: newId(s, "r"), title: title.slice(0, 60), at, ...(span ? { end: span.end } : {}), repeat, done: [], createdAt: stamp(now) };
    s.routines.push(r);
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src });
    const label = repeat === "daily" ? "매일" : repeat === "weekdays" ? "평일" : (repeat as number[]).map((d) => "일월화수목금토"[d]).join("·");
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: `루틴 · ${label} ${at}${r.end ? `–${r.end}` : ""} ${r.title}` });
    record({ label: `루틴 「${r.title}」`, run: () => {
      r.gone = true;
      void act(() => undefined);
    } });
    toast(`루틴: ${label} ${at} ${r.title}`, undefined, true);
    void act(() => undefined);
    return true;
  }

  /** A sentence kept as a 기억 (rule: no day, no time, or 「메모 …」). Also an Obsidian note. */
  async function saveMemoText(v: string, src: string): Promise<void> {
    const now = clock();
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: v, kind: "text", src });
    const x = draftFromText(s, v, src, now, `local-${Date.now().toString(36)}`);
    log(s, { label: "기억", msg: x.title, src, ref: x.id }, now);
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: "", refs: [x.id] });
    adapter.aiSkipped?.("rule");
    void adapter.writeMemo?.(v.replace(/^\s*(메모|기억|노트)\s*[:：,]?\s+/, ""), src, tagsOf(x as Memo)).catch(() => undefined);
    toast(`기억 · ${x.title}`, x.id);
    await save();
    renderComposer();
    render();
  }

  /** 「일정으로」·「할 일로」 on a 기억 card: the note goes, an entry comes, its edit form opens. */
  function convertMemo(to: "event" | "task", key: string): void {
    const msgId = key.slice(0, key.indexOf("|"));
    const id = key.slice(key.indexOf("|") + 1);
    const x = findEntry(s, id);
    if (!x || x.kind !== "note") return;
    const now = clock();
    const text = `${x.title}${x.details ? ` ${x.details}` : ""}`;
    const r = parseDraft(text, now, s.settings);
    const day = r.date ?? ymd(now);
    const common = { title: r.title && r.title !== "음성 메모" ? r.title : x.title, details: x.details, area: x.area, source: x.source, createdAt: stamp(now), touched: true };
    const made: Entry = to === "event"
      ? { ...common, id: newId(s, "e"), kind: "event", date: day, start: r.hasTime ? r.time : null, end: r.hasTime ? r.end ?? hm(Math.min(mins(r.time!) + 60, 23 * 60 + 59)) : null, provisional: false, reminders: r.hasTime ? [stamp(new Date(fromStamp(`${day}T${r.time}`).getTime() - 30 * 60e3))] : [] }
      : { ...common, id: newId(s, "t"), kind: "task", due: day, dueTime: r.hasTime ? r.time : null, done: false, reminders: [], subs: [], noDue: !r.date ? true : undefined };
    if (made.kind === "event") s.events.push(made);
    else s.tasks.push(made);
    userAction({ type: "cancel", ref: x.id }, false, false);
    record({ label: `「${x.title}」 ${to === "event" ? "일정" : "할 일"}으로`, run: () => {
      made.gone = true;
      userAction({ type: "restore", ref: x.id }, false, false);
      void act(() => undefined);
    } });
    const m = s.chat.find((c) => c.id === msgId);
    if (m) m.refs = [...(m.refs ?? []).filter((r2) => r2 !== x.id), made.id];
    log(s, { label: to === "event" ? "일정으로" : "할 일로", msg: made.title, src: adapter.origin, ref: made.id }, now);
    // From the 상세 편집 panel ("d"): the new entry opens there, its day ready to set.
    if (msgId === "d") {
      detailId = made.id;
      if (x.kind === "note") openDetailRow("when");
      void act(() => undefined).then(() => root.querySelector<HTMLInputElement>('#bhDetail [data-df="when"]')?.focus());
      return;
    }
    editing = `${msgId}|${made.id}`;
    void act(() => undefined).then(() => [...root.querySelectorAll<HTMLElement>("[data-editing]")].find((e) => e.dataset.editing === editing)?.querySelector<HTMLInputElement>(".ed-d, .ed-t")?.focus());
  }

  /** ⌘Enter: a 기억 exactly as typed (no AI; also an Obsidian note under 노트/기억/). */
  async function addMemo(text: string, via: string): Promise<void> {
    const now = clock();
    const [first, ...rest] = text.trim().split("\n");
    const memo = { id: newId(s, "n"), kind: "note" as const, title: first.slice(0, 80), details: rest.join("\n").trim() || undefined, area: "personal" as const, source: via, createdAt: stamp(now) };
    s.notes.push(memo);
    log(s, { label: "기억", msg: memo.title, src: via, ref: memo.id }, now);
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: text.trim(), kind: "text", src: via });
    s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: "", refs: [memo.id] });
    toast(`기억으로 저장: ${memo.title}`, memo.id);
    await save();
    render();
  }

  /** A link: the page's title and text go to the AI (schedule candidates); the link itself is kept as 기억. */
  async function submitLink(link: NonNullable<PutItem["link"]>, via: string): Promise<void> {
    const now = clock();
    const title = link.title || link.url;
    const memo = { id: newId(s, "n"), kind: "note" as const, title: `링크 · ${title}`.slice(0, 80), details: link.url, area: "personal" as const, source: via, createdAt: stamp(now) };
    s.notes.push(memo);
    log(s, { label: "기억", msg: memo.title, src: via, ref: memo.id }, now);
    if (!link.text.trim()) {
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "me", text: link.url, kind: "text", src: via });
      s.chat.push({ id: newId(s, "c"), at: stamp(now), who: "ai", text: "페이지를 읽지 못해 링크만 기억으로 두었어요.", refs: [memo.id] });
      await save();
      render();
      return;
    }
    const body = `링크 정리: 이 페이지에서 일정·마감·할 일만 뽑아 주세요.\n제목: ${link.title}\n주소: ${link.url}\n\n${link.text}`;
    await analyze({ text: body, now }, { text: `${title}\n${link.url}`, kind: "text" }, "링크", title, { noDraft: true });
  }

  /** Quick window, clipboard, Dock, capture, drop: like typing here, files go to the inbox when it is on. */
  async function handlePut(p: PutItem): Promise<void> {
    if (p.link) return submitLink(p.link, p.via);
    if (p.text) return submitText(p.text, p.via, true);
    if (p.memo) return addMemo(p.memo, p.via);
    if (p.toggle) return userAction({ type: "toggleTask", ref: p.toggle });
    if (p.open) {
      const x = findEntry(s, p.open);
      if (x) {
        if (x.kind === "event" || x.kind === "task") openDay(x.kind === "event" ? x.date : x.due);
        else if (x.kind === "period") openDay(x.from);
        toast(`「${x.title}」`);
      }
      return;
    }
    if (!p.path) return;
    const name = p.path.split(/[\\/]/).pop() ?? p.path;
    if (adapter.inboxPut && inbox.enabled) {
      try {
        await adapter.inboxPut(p.path);
        log(s, { label: "넣음", msg: `${name} → 인박스(곧 정리)`, src: p.via }, clock());
        s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "me", text: "", kind: /\.(png|jpe?g|heic|webp)$/i.test(name) ? "photo" : "file", fileName: name, src: p.via });
        s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "ai", text: "받았어요 · 곧 정리해서 여기에 카드로 보여 드릴게요." });
        await save();
        renderLast();
        toast(`${name} 넣음 · 곧 정리됩니다`);
        return;
      } catch (e) {
        console.warn("인박스에 넣지 못해 바로 분석", e);
      }
    }
    await submitPath(p.path, p.via);
  }

  async function submitFile(name: string, bytes: Uint8Array, kind: ChatKind = /\.(png|jpe?g|webp|heic)$/i.test(name) ? "photo" : "file"): Promise<void> {
    const src = kind === "voice" ? "음성" : kind === "photo" ? "사진" : adapter.origin;
    await analyze({ file: { name, bytes }, now: clock() }, { text: "", kind, fileName: name }, src, kind === "voice" ? "음성 메모" : name);
  }

  async function submitPath(path: string, src = "넣기"): Promise<void> {
    const name = path.split(/[\\/]/).pop() ?? path;
    await analyze({ path, now: clock() }, { text: "", kind: "file", fileName: name }, src, name);
  }

  async function toggleVoice(): Promise<void> {
    if (recording) {
      const r = recording;
      recording = null;
      renderComposer();
      const wav = await r.stop();
      if (wav.length < 16_000) {
        s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "ai", text: "녹음이 너무 짧아요.", error: true });
        render();
        return;
      }
      await submitFile(`음성-${stamp(clock()).replace(/[:T-]/g, "")}.wav`, wav, "voice");
      return;
    }
    try {
      recording = await startRecording();
    } catch (e) {
      s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "ai", text: `마이크를 열지 못했어요 — ${/permission|notallowed|denied/i.test(String(e)) ? "마이크 권한이 꺼져 있음 · 시스템 설정 › 개인정보 보호 및 보안 › 마이크에서 블랙홀을 켜 주세요" : friendlyError(e)}`, error: true });
      chatOpen = true;
      render();
    }
    renderComposer();
  }

  /* ---------- alarms ---------- */

  function syncAlarms(): void {
    if (saveProblem || pendingWrites || unreadable) { alarmsPending = true; return; }
    alarmsPending = false;
    const now = clock().getTime();
    for (let i = testAlarms.length - 1; i >= 0; i--) if (testAlarms[i].atMs < now - 60_000 || s.firedAlarms.includes(testAlarms[i].key)) testAlarms.splice(i, 1);
    void adapter.scheduleAlarms([...upcomingAlarms(s, clock()), ...testAlarms]);
  }

  function fireAlarm(a: Alarm): void {
    if (alarmOn?.key === a.key || alarmQueue.some((x) => x.key === a.key)) return;
    markFired(s, a.key);
    void save();
    // Mac: the full-screen alarm window shows and rings it; the answer comes back by event.
    if (adapter.nativeAlarms) return;
    alarmQueue.push(a);
    if (!alarmOn) nextAlarm();
  }

  function nextAlarm(): void {
    alarmOn = alarmQueue.shift() ?? null;
    const el = root.querySelector<HTMLElement>("#bhAlarm")!;
    el.classList.toggle("on", !!alarmOn);
    el.innerHTML = alarmOn ? theme().alarm(alarmOn) : "";
    root.classList.toggle("buzz", !!alarmOn);
    if (alarmOn) {
      void adapter.ring(true).then((handled) => {
        selfRing = !handled;
        if (selfRing) startBeep();
      });
      el.querySelector<HTMLButtonElement>("[data-alarm=done]")?.focus();
    } else {
      void adapter.ring(false);
      stopBeep();
    }
  }

  function startBeep(): void {
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audio = audio ?? new Ctor();
      void audio.resume();
    } catch {
      return;
    }
    const beep = () => {
      const a = audio!;
      const t0 = a.currentTime;
      for (const [t, f] of [[0, 880], [0.16, 1320], [0.32, 880], [0.48, 1320]]) {
        const o = a.createOscillator();
        const g = a.createGain();
        o.type = "triangle";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + t);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + t + 0.14);
        o.connect(g);
        g.connect(a.destination);
        o.start(t0 + t);
        o.stop(t0 + t + 0.15);
      }
    };
    beep();
    window.clearInterval(ringTimer);
    ringTimer = window.setInterval(beep, 1300);
  }

  function stopBeep(): void {
    window.clearInterval(ringTimer);
    ringTimer = undefined;
  }

  async function answerNative(a: Alarm, action: "done" | "snooze" | "ok"): Promise<void> {
    if (a.ref && action !== "ok") userAction({ type: "alarm", ref: a.ref, key: a.key, answer: action }, false);
    else markFired(s, a.key);
    await save();
    syncAlarms();
    render();
  }

  async function answer(action: "done" | "snooze"): Promise<void> {
    const a = alarmOn;
    if (!a) return;
    if (a.ref) userAction({ type: "alarm", ref: a.ref, key: a.key, answer: action }, false);
    else markFired(s, a.key);
    nextAlarm();
    await save();
    syncAlarms();
    render();
  }

  /* ---------- events ---------- */

  /** A hand-made change: applied here, and sent to the other device when the adapter shares. */
  /**
   * A hand-made change: applied here, and sent to the other device when the adapter shares.
   * Checks and cancels (`undoable`) go on the undo stack and show 「되돌리기」 at the bottom.
   * Undoing sends the opposite change (check again · 「restore」), so the other device follows.
   */
  function userAction(a: Omit<UserAction, "id" | "at"> & Record<string, unknown>, refresh = true, undoable = true): void {
    const now = clock();
    const target = findEntry(s, a.ref);
    let note = "";
    if (target && (a.type === "toggleTask" || a.type === "toggleSub")) {
      const again = { ...a };
      if (undoable) record({ label: a.type === "toggleTask" ? `「${target.title}」 체크` : "하위 할 일 체크", run: () => userAction(again, true, false) });
    } else if (target && a.type === "cancel" && !target.gone) {
      const ref = target.id;
      const provisional = target.kind === "event" && !!target.provisional;
      if (undoable) record({ label: `「${target.title}」 ${provisional ? "취소" : "지우기"}`, run: () => userAction({ type: "restore", ref }, true, false) });
      note = `${provisional ? "취소했어요" : "지웠어요"}: 「${target.title}」`;
    } else if (target && a.type === "confirm") note = `확정했어요: 「${target.title}」`;
    if (undoStack.length > 30) undoStack.shift();
    const src = findEntry(s, a.ref)?.srcKey;
    const action = { ...a, ...(src ? { src } : {}), id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, at: stamp(now) } as UserAction;
    applyAction(s, action, now);
    adapter.recordAction?.(action);
    if (target && a.type === "toggleTask" && target.kind === "task") note = target.done ? `완료: 「${target.title}」` : `완료 취소: 「${target.title}」`;
    else if (target && a.type === "toggleSub" && target.kind === "task") note = `하위 할 일 체크 · 「${target.title}」`;
    if (note && undoable) toast(note, undefined, a.type !== "confirm");
    if (refresh) {
      const finishing = a.type === "toggleTask" ? root.querySelector(".finishing") : null;
      if (finishing) {
        void save().then(syncAlarms);
        const anim = finishing.getAnimations().find(x => x.effect?.getTiming().duration === 220);
        if (anim) { void anim.finished.then(render,render); return; }
        return render();
      }
      void act(() => undefined);
    }
  }

  function copyText(text: string): void {
    void navigator.clipboard?.writeText(text).then(() => toast("복사했어요"), () => toast("복사하지 못했어요"));
  }

  async function act(fn: () => void): Promise<void> {
    fn();
    await save();
    syncAlarms();
    render();
  }

  function setMore(open: boolean) {
    const button = root.querySelector<HTMLElement>("[data-more]");
    const menu = root.querySelector<HTMLElement>("#bhMore");
    if (!menu || !button) return;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const rect = button.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    menu.style.right = `${Math.max(6, base.right - rect.right)}px`;
    menu.style.top = `${rect.bottom - base.top + 5}px`;
    menu.querySelector("button")?.focus();
    reveal(menu, "translateY(-4px)");
  }
  const onClick = (ev: MouseEvent) => {
    const t = ev.target as HTMLElement;
    const q = <T extends HTMLElement = HTMLElement>(sel: string) => t.closest<T>(sel);
    const dots = root.querySelector<HTMLDetailsElement>("#bhDetail .dmenu[open]");
    if (dots && !dots.contains(t)) dots.open = false;
    const now = clock();
    const trigger = q<HTMLButtonElement>("[data-choices]");
    if (trigger) {
      const panel = root.querySelector<HTMLElement>("#"+trigger.dataset.choices)!;
      if (panel.matches(":popover-open")) return panel.hidePopover();
      const rect = trigger.getBoundingClientRect();
      panel.ontoggle = () => trigger.setAttribute("aria-expanded",String(panel.matches(":popover-open")));
      panel.showPopover();
      panel.style.left = Math.max(6,Math.min(innerWidth-panel.offsetWidth-6,rect.left))+"px";
      panel.style.top = (rect.bottom+panel.offsetHeight+8 < innerHeight ? rect.bottom+4 : Math.max(4,rect.top-panel.offsetHeight-4))+"px";
      (panel.querySelector<HTMLButtonElement>("button[aria-pressed=true]") ?? panel.querySelector("button"))?.focus({preventScroll:true});
      return;
    }
    const options = q(".quiet-options");
    if (options) {
      options.hidePopover?.();
      const key = options.id;
      window.requestAnimationFrame?.(()=>root.querySelector<HTMLButtonElement>(`[data-choices="${key}"]`)?.focus({preventScroll:true}));
    }
    if (q("[data-more]")) {
      closeFind();
      pickMonth = null;
      renderPick();
      return setMore(!!root.querySelector("#bhMore[hidden]"));
    }
    if (root.querySelector("#bhMore:not([hidden])")) setMore(false);
    if (q("[data-rebalance]")) {
      autoPanel = true;
      try { localStorage.removeItem("bh-panel-w"); } catch { /* session only */ }
      panelW = recommendedPanel();
      relayout();
      return toast("창 크기에 맞춰 대화창 너비를 조절해요");
    }
    if (q("[data-review]")) return reviewIntake(q("[data-intake]")!.dataset.intake!,q("[data-review]")!.dataset.review!);
    if (q("[data-go-result]")) {
      const x = collect([q("[data-go-result]")!.dataset.goResult!])[0];
      if (x) {
        clearSelection();
        highlight = picked = x.id;
        openDay(x.kind === "task" && x.noDue ? ymd(clock()) : dayOf(x));
        compactAt = null;
        setDetail(x.id);
      }
      return;
    }
    if (q("[data-commands]")) return commands();
    if (q("[data-bulk]")) {
      const id = q("[data-bulk]")!.dataset.row;
      ctxMenu = null;
      renderCtx();
      return bulkAction(q("[data-bulk]")!.dataset.bulk!, id ? collect([id]) : chosen());
    }
    if (q("[data-late]")) return bulkEdit(s.tasks.filter(x => !x.gone && !x.done && !x.noDue && x.due < ymd(clock())));
    if (q("[data-fast-rem]") && detailId) {
      const entry = findEntry(s, detailId);
      if (!entry || (entry.kind !== "event" && entry.kind !== "task")) return;
      if (entry.kind === "event" ? !entry.start : !entry.dueTime || entry.noDue) return toast("먼저 시작 또는 마감 시각을 정하세요");
      const stamp = reminderFrom(entry, q("[data-fast-rem]")!.dataset.fastRem + "분 전");
      if (!stamp || fromStamp(stamp) <= clock()) return toast("이미 지난 알림 시각이에요");
      return editEntry(detailId, "알림", x => {
        if (x.kind === "event" || x.kind === "task") x.reminders = [...new Set([...x.reminders, stamp])].sort();
      });
    }
    if (q("[data-retry-save]")) {
      void act(() => undefined).then(() => { if (!saveProblem && !pendingWrites) toast("다시 저장했어요"); });
      return;
    }
    if (q("dialog.direct-event")) return;
    if (q("[data-new-event]")) return newEventDialog();
    if (q("[data-alarm]")) return void answer(q("[data-alarm]")!.dataset.alarm as "done" | "snooze");
    // 남은 시간 칸 · 기한 다시 정하기 창.
    if (q("[data-rem]")) {
      ev.stopPropagation();
      const b = q("[data-rem]")!;
      if (root.querySelector(`.rempop[data-remfor="${b.dataset.rem}"]`)) return void root.querySelector(".rempop")?.remove();
      return openRemPop(b.dataset.rem!, b);
    }
    const pop = q<HTMLElement>(".rempop");
    if (pop) {
      const id = pop.dataset.remfor!;
      if (q("[data-remset]")) {
        const [d, tm] = q("[data-remset]")!.dataset.remset!.split("|");
        return setDue(id, d, tm);
      }
      if (q("[data-effort]")) {
        pop.remove();
        const n = Number(q("[data-effort]")!.dataset.effort);
        return editEntry(id, "걸리는 시간", (y) => void (y.kind === "task" && (y.effort = n)));
      }
      if (q("[data-remnone]")) return setDue(id, null, null, "기한 없앰");
      if (q("[data-remcal]")) {
        pop.remove();
        return openDetail(id);
      }
      return;
    }
    root.querySelector(".rempop")?.remove();
    // 할 일 묶기: ⌘-click picks; the bar and the dialog.
    const mp = q<HTMLElement>(".mergepop");
    if (mp) {
      if (q("[data-mcancel]")) return void mp.remove();
      if (q("[data-mok]")) {
        const head = mp.querySelector<HTMLInputElement>("input[name=mhead]:checked")?.value ?? "";
        if (head === "ai") return mergeTasks(mp.dataset.ids!.split(","), "", mp.dataset.ai ?? "");
        return mergeTasks(mp.dataset.ids!.split(","), head, mp.querySelector<HTMLInputElement>("[data-mnew]")!.value);
      }
      return;
    }
    if (q("[data-selclear]")) {
      mergeSel.clear();
      return render();
    }
    if (q("[data-mergeopen]")) return openMerge([...mergeSel]);
    if (q("[data-subout]")) {
      const [id, j] = q("[data-subout]")!.dataset.subout!.split(":");
      return splitSub(id, Number(j));
    }
    const pickRow = q<HTMLElement>(".tl .task[data-task]");
    if (pickRow && (ev.metaKey || ev.ctrlKey) && !q("button, .ck, .star, .pg, .rem, input")) {
      const id = pickRow.dataset.task!;
      if (mergeSel.has(id)) mergeSel.delete(id);
      else mergeSel.add(id);
      return render();
    }
    if (q("[data-secret]")) {
      const v = secretAsk;
      secretAsk = null;
      renderLast();
      if (v === null) return;
      if (q("[data-secret]")!.dataset.secret === "yes") return void adapter.secretIntake?.(v, true).then(() => toast("비밀로 저장했어요(이 Mac 키체인에만)."));
      return void submitText(v, adapter.origin, true);
    }
    if (q("[data-raycast]")) {
      return void adapter.raycastInstall?.().then((dir) => {
        deskLine = `Raycast 스크립트를 만들었습니다: ${dir}`;
        renderSettings();
      }, (e: unknown) => {
        deskLine = friendlyError(e);
        renderSettings();
      });
    }
    if (q("[data-drag]")) return;
    if (q("[data-undo]")) return undo();
    if (q("[data-focus-day]")) return dayFocus(!focusedDay);
    if (q("[data-panel]")) {
      if (focusedDay) return setChat(!chatOpen);
      const open = q("[data-panel]")!.dataset.panel === "open";
      // Too narrow for the panel: the button slides the drawer in and out.
      if (sideCapable && !wideEnough()) return setChat(open);
      return setSidePref(open);
    }
    if (q("#bhDetail [data-dday]") && detailId) {
      detailMonth = null;
      return retime(detailId, q("#bhDetail [data-dday]")!.dataset.dday!, false, "", "옮김");
    }
    // 「날짜 고르기 ▾」: the month opens only when asked (11-02 시안 11), and stays as it was for the next one.
    // One line → its fields (only that line); 「＋ …」 opens a line that has nothing yet.
    if (q("#bhDetail .dl > summary") || q("#bhDetail [data-dadd]")) {
      ev.preventDefault();
      const panel = root.querySelector<HTMLElement>("#bhDetail")!;
      const add = q("[data-dadd]")?.dataset.dadd;
      const key = add ?? q(".dl")!.dataset.dk!;
      if (panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); // saves the field
      openDetailRow(openFolds.has(`d:${key}`) ? null : key);
      renderDetail();
      const row = `.dl[data-dk="${key}"]`;
      panel.querySelector<HTMLElement>(add ? `${row} :is(input, .dx button)` : `${row} > summary`)?.focus({ preventScroll: true });
      if (openFolds.has(`d:${key}`)) panel.querySelector(row)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (q("#bhDetail [data-dcal]")) {
      if (openFolds.has("dcal")) openFolds.delete("dcal");
      else openFolds.add("dcal");
      return renderDetail();
    }
    if (q("#bhDetail [data-dmon]") && detailId) {
      const x = findEntry(s, detailId);
      const base = detailMonth ?? (x?.kind === "event" ? x.date : x?.kind === "task" && !x.noDue ? x.due : ymd(clock())).slice(0, 7);
      const d = new Date(+base.slice(0, 4), +base.slice(5, 7) - 1 + Number(q("#bhDetail [data-dmon]")!.dataset.dmon), 1);
      detailMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      return renderDetail();
    }
    if (q("#bhDetail [data-dnodue]") && detailId) {
      return editEntry(detailId, "날짜 없음", (y) => {
        if (y.kind !== "task") return;
        y.noDue = true;
        y.dueTime = null;
        y.reminders = [];
      });
    }
    if (q("#bhDetail [data-dtime]") && detailId) {
      const [a, b] = q("#bhDetail [data-dtime]")!.dataset.dtime!.split("-");
      const x = findEntry(s, detailId);
      // A 교시 for an appointment is the whole lesson; for a to-do, its start.
      return retime(detailId, null, { start: a, end: x?.kind === "event" ? b : undefined }, "", "시각");
    }
    if (q("#bhDetail [data-dnotime]") && detailId) return retime(detailId, null, null, "", "시각");
    if (q("#bhDetail [data-dlen]") && detailId) {
      const x = findEntry(s, detailId);
      if (x?.kind !== "event" || !x.start) return;
      return retime(detailId, null, { start: x.start, end: hm(Math.min(mins(x.start) + Number(q("#bhDetail [data-dlen]")!.dataset.dlen), 23 * 60 + 59)) }, "", "시각");
    }
    if (q("[data-brief]")) return moveBrief(q("[data-brief]")!.dataset.brief!);
    if (q("[data-report]")) {
      const m = s.chat.find((x) => x.id === q("[data-report]")!.dataset.report);
      if (!m) return;
      m.reporting = true;
      render();
      return root.querySelector<HTMLInputElement>(`[data-repin="${m.id}"]`)?.focus();
    }
    if (q("[data-srcopen]")) {
      const id = q("[data-srcopen]")!.dataset.srcopen!;
      if (id.startsWith("obsidian:")) return void adapter.openNote?.(id.slice(9)).catch((e: unknown) => toast(friendlyError(e)));
      if (findEntry(s, id)) return openDetail(id);
      return;
    }
    if (q("[data-setundo]")) return void undoSpoken(q("[data-setundo]")!.dataset.setundo!);
    if (q("[data-redo]")) return void redoAs(q("[data-redo]")!.dataset.redo!);
    if (q("[data-choose]")) {
      const b = q("[data-choose]")!;
      const i = s.chat.findIndex((m) => m.id === b.dataset.cmsg);
      const v = i >= 0 ? s.chat[i].choice : undefined;
      if (v === undefined) return;
      s.chat.splice(i, 1);
      return void (b.dataset.choose === "ask" ? askQuestion(v) : submitText(v, adapter.origin, false, "put"));
    }
    if (q("[data-edit]")) {
      editing = q("[data-edit]")!.dataset.edit!;
      render();
      return [...root.querySelectorAll<HTMLElement>("[data-editing]")].find((e) => e.dataset.editing === editing)?.querySelector<HTMLInputElement>(".ed-t")?.focus();
    }
    if (q("[data-editsave]")) return saveEdit(q("[data-editsave]")!.dataset.editsave!);
    if (q("[data-convert]")) {
      const v = q("[data-convert]")!.dataset.convert!;
      return convertMemo(v.slice(0, v.indexOf("|")) as "event" | "task", v.slice(v.indexOf("|") + 1));
    }
    if (q("[data-editcancel]")) {
      editing = null;
      return render();
    }
    if (q("[data-restore]")) return userAction({ type: "restore", ref: q("[data-restore]")!.dataset.restore! });
    if (q("[data-memomode]")) {
      memo.mode = q("[data-memomode]")!.dataset.memomode === "topic" ? "topic" : "date";
      try {
        localStorage.setItem("bh-memomode", memo.mode);
      } catch {
        /* not kept */
      }
      return render();
    }
    if (q("[data-memotag]")) {
      const t = q("[data-memotag]")!.dataset.memotag!;
      memo.tags = memo.tags.includes(t) ? memo.tags.filter((x) => x !== t) : [...memo.tags, t];
      return render();
    }
    if (q("[data-tagren]")) {
      ev.preventDefault();
      memo.edit = q("[data-tagren]")!.dataset.tagren!;
      render();
      const inp = root.querySelector<HTMLInputElement>("[data-tagrename]");
      inp?.focus();
      inp?.select();
      return;
    }
    if (q("[data-memoai]")) return void tagByAi();
    if (q("[data-tagdel]")) {
      ev.preventDefault();
      return retag(q("[data-tagdel]")!.dataset.tagdel!, null);
    }
    if (q("[data-tagrename]")) return void ev.preventDefault();
    // Mac: a 기억 opens in the 상세 편집 panel too (the phone keeps the card that unfolds in place).
    if (q(".mrow[data-mopen]") && !adapter.recordAction) return openDetail(q(".mrow[data-mopen]")!.dataset.mopen!);
    if (q("[data-mopen]") && !q("[data-editing]") && (!q("button") || q("button.mclose"))) {
      const key = `memo:${q("[data-mopen]")!.dataset.mopen}`;
      if (openFolds.has(key)) openFolds.delete(key);
      else openFolds.add(key);
      return render();
    }
    if (q("#bhCtx [data-lkopen]")) {
      const [id, i] = q("[data-lkopen]")!.dataset.lkopen!.split("|");
      ctxMenu = null;
      renderCtx();
      const l = findEntry(s, id)?.links?.[Number(i)];
      return l ? openLink(l.href) : undefined;
    }
    if (q("#bhCtx [data-cmlink]") && ctxMenu) {
      const id = ctxMenu.id;
      const how = q("[data-cmlink]")!.dataset.cmlink!;
      ctxMenu = null;
      renderCtx();
      if (how === "paste") {
        const read = adapter.clipboardText ? adapter.clipboardText() : navigator.clipboard?.readText?.() ?? Promise.resolve("");
        return void read.then((t) => {
          const href = asLink(t);
          if (href) addLink(id, href);
          else toast("복사한 것이 링크나 파일 경로가 아니에요 · https://… 나 /Users/… 를 복사해 주세요");
        }).catch(() => toast("복사한 내용을 읽지 못했어요"));
      }
      return void adapter.pickFile?.(how === "folder").then((p) => (p ? addLink(id, p) : undefined)).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
    }
    if (q("#bhCtx")) {
      const mv = q("[data-mv]");
      const mm = q("[data-mvm]");
      if (mm && ctxMenu) {
        ctxMenu.month = new Date(ctxMenu.month.getFullYear(), ctxMenu.month.getMonth() + Number(mm.dataset.mvm), 1);
        return renderCtx();
      }
      if (mv && ctxMenu) {
        const id = ctxMenu.id;
        ctxMenu = null;
        renderCtx();
        return moveTo(id, mv.dataset.mv!);
      }
      return;
    }
    if (ctxMenu) {
      ctxMenu = null;
      renderCtx();
    }
    if (q("[data-ev]")) picked = q("[data-ev]")!.dataset.ev!;
    if (q("[data-school-settings]")) {
      setGroup = "school";
      settingsOpen = true;
      return renderSettings();
    }
    if (q(".period-cell, [data-school-add], .school-event") && barJustDragged && ev.detail) return;
    if (q(".period-cell")) {
      const cell = q(".period-cell")!;
      return newEventDialog({day:ymd(cur),a:Number(cell.dataset.from),b:Number(cell.dataset.to)});
    }
    if (q("[data-school-add]")) {
      const row = q(".school-row")!;
      return newEventDialog({ day: ymd(cur), a:Number(row.dataset.a), b:Number(row.dataset.b) });
    }
    if (q("[data-dr]")) {
      today.school = q("[data-dr]")!.dataset.dr === "school";
      if (!today.school) today.range = q("[data-dr]")!.dataset.dr === "all" ? "all" : "work";
      try {
        localStorage.setItem("bh-school", today.school ? "on" : "off");
        localStorage.setItem("bh-dayrange", today.range);
      } catch {
        /* not kept */
      }
      return render();
    }
    if (q("[data-upstars]")) {
      const v = q("[data-upstars]")!.dataset.upstars!;
      today.upStars = v === "all" ? "all" : (Number(v) as 1 | 2);
      try {
        localStorage.setItem("bh-upstars", v);
      } catch {
        /* not kept */
      }
      return render();
    }
    if (q("[data-uprange]")) {
      today.upRange = Number(q("[data-uprange]")!.dataset.uprange) as 30 | 60 | 120;
      try {
        localStorage.setItem("bh-uprange", String(today.upRange));
      } catch {
        /* not kept */
      }
      return render();
    }
    if (q("[data-show-done]")) {
      const wasOpen = openFolds.has("done");
      if (wasOpen) openFolds.delete("done");
      else openFolds.add("done");
      const fold = root.querySelector<HTMLDetailsElement>(".tl details[data-fold=done]");
      if (fold) fold.open = !wasOpen;
      render();
      const next = root.querySelector<HTMLElement>(wasOpen ? "[data-show-done]" : ".tl details[data-fold=done] summary");
      next?.focus({ preventScroll:true });
      next?.scrollIntoView?.({ block: wasOpen ? "nearest" : "start" });
      return;
    }
    if (q("[data-tf]")) {
      const filter = q("[data-tf]")!.dataset.tf as TodayOpts["filter"];
      today.filter = today.filter === filter ? "all" : filter;
      clearSelection();
      return render();
    }
    if (q("[data-star]")) return cycleStar(q("[data-star]")!.dataset.star!);
    if (q("[data-rt]")) return toggleRoutine(q("[data-rt]")!.dataset.rt!);
    if (q("[data-swap]")) return swapKind(q("[data-swap]")!.dataset.swap!);
    if (q("[data-moveto]")) {
      const r = q("[data-moveto]")!.getBoundingClientRect();
      const id = q("[data-moveto]")!.dataset.moveto!;
      const x = findEntry(s, id);
      ctxMenu = { id, month: parseDay(x?.kind === "event" ? x.date : x?.kind === "task" ? x.due : ymd(clock())) };
      return renderCtx(r.left, r.bottom + 4);
    }
    if (barJustDragged) {
      // The click that ends a drag does not also open the card.
      barJustDragged = false;
      return;
    }
    // 링크·파일 (11-11): the ring opens (one) or lists (more); a list item opens; elsewhere the list closes.
    if (q("[data-links]")) return openLinks(q("[data-links]")!.dataset.links!, q("[data-links]")!);
    if (q("[data-lkopen]")) {
      const [id, i] = q("[data-lkopen]")!.dataset.lkopen!.split("|");
      root.querySelector(".lkmenu")?.remove();
      const l = findEntry(s, id)?.links?.[Number(i)];
      return l ? openLink(l.href) : undefined;
    }
    root.querySelector(".lkmenu")?.remove();
    if (q("#bhDetail [data-lopen]") && detailId) {
      const l = findEntry(s, detailId)?.links?.[Number(q("[data-lopen]")!.dataset.lopen)];
      return l ? openLink(l.href) : undefined;
    }
    if (q("#bhDetail [data-ldel]") && detailId) {
      const i = Number(q("[data-ldel]")!.dataset.ldel);
      return editEntry(detailId, "링크·파일 떼기", (y) => void (y.links = (y.links ?? []).filter((_, j) => j !== i)));
    }
    if (q("#bhDetail [data-lpick]") && detailId && adapter.pickFile) {
      const id = detailId;
      return void adapter.pickFile().then((p) => (p ? addLink(id, p) : undefined)).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
    }
    // 상세 편집 panel: its own buttons; a click elsewhere (not on another entry) closes it.
    if (detailId && !q("#bhDetail, #bhCtx, #bhToast, [data-ev], .fc-event")) {
      setDetail(null);
    }
    if (q("[data-dclose]")) {
      return setDetail(null);
    }
    if (q("#bhDetail") && detailId) {
      const id = detailId;
      const x = findEntry(s, id);
      if (!x) return;
      if (q("[data-dkind]")) {
        if (q("[data-dkind]")!.dataset.dkind === x.kind) return;
        const made = swapKind(`d|${id}`);
        if (made) detailId = made;
        return;
      }
      if (q("[data-dstar]")) return editEntry(id, "별", (y) => {
        y.star = Number(q("[data-dstar]")!.dataset.dstar) as 0 | 1 | 2;
        delete y.starHint;
      });
      if (q("[data-darea]")) return editEntry(id, "영역", (y) => void (y.area = q("[data-darea]")!.dataset.darea as Entry["area"]));
      if (q("[data-drem]")) return editEntry(id, "알림 지움", (y) => {
        if (y.kind === "event" || y.kind === "task") y.reminders.splice(Number(q("[data-drem]")!.dataset.drem), 1);
      });
      if (q("[data-dsubup]")) return editEntry(id, "하위 순서", (y) => {
        const i = Number(q("[data-dsubup]")!.dataset.dsubup);
        if (y.kind === "task" && i > 0) [y.subs[i - 1], y.subs[i]] = [y.subs[i], y.subs[i - 1]];
      });
      if (q("[data-dsubdel]")) return editEntry(id, "하위 지움", (y) => void (y.kind === "task" && y.subs.splice(Number(q("[data-dsubdel]")!.dataset.dsubdel), 1)));
      if (q("[data-dsubai]")) return editEntry(id, "AI 제안 단계 지움", (y) => void (y.kind === "task" && (y.subs = y.subs.filter((t) => !t.ai))));
      if (q("[data-ddup]")) return duplicateEntry(id);
      if (q("[data-dtagdel]")) return editEntry(id, "태그 지움", (y) => {
        if (y.kind === "note") y.tags = tagsOf(y).filter((t) => t !== q("[data-dtagdel]")!.dataset.dtagdel);
      });
      if (q("[data-droutine]")) return toRoutine(id);
    }
    const POP = ".strip [data-ev], .dstrip [data-ev], .dtg [data-ev], .tl .task[data-ev] .tn, .ups .ms[data-ev], .ups .blb[data-ev], .dta .chip[data-ev], .phv .prow[data-ev] .tn, .phv .pup[data-ev], .phv .pnt[data-ev]";
    const dayChip = q(".off-hour, .dta button.chip[data-ev], .school-event, .focus-item");
    if (dayChip && !adapter.recordAction) return openDetail(dayChip.dataset.ev!, dayChip);
    if ((view === "day" || view === "pri") && (q(POP) || q(".quad .mq[data-ev] .tn")) && !q("button, [role=checkbox], input")) {
      const hit = q<HTMLElement>(POP) ?? q<HTMLElement>(".quad .mq[data-ev] .tn")!;
      const t = hit.dataset.ev ? hit : hit.closest<HTMLElement>("[data-ev]")!;
      // Mac: a click opens the 상세 편집 panel (the hover card is the preview). The phone (changes
      // travel as actions only) keeps the small card with its buttons.
      if (!adapter.recordAction) return openDetail(t.dataset.ev!, t);
      const r = t.getBoundingClientRect();
      const base = root.getBoundingClientRect();
      const x = t.tagName === "TR" ? ev.clientX - base.left + 12 : r.left - base.left;
      const y = t.tagName === "TR" ? r.top - base.top : r.bottom - base.top + 4;
      popId = popId?.id === t.dataset.ev ? null : { id: t.dataset.ev!, x, y };
      return renderPop();
    }
    if (popId && !q("#bhPop")) {
      popId = null;
      renderPop();
    }
    if (q("[data-checks]") || q("[data-subs]")) {
      const key = q("[data-checks]") ? "checks" : `subs:${q("[data-subs]")!.dataset.subs}`;
      if (openFolds.has(key)) openFolds.delete(key);
      else openFolds.add(key);
      render();
      if (key.startsWith("subs:")) root.querySelector<HTMLInputElement>(`[data-subadd="${key.slice(5)}"]`)?.focus();
      return;
    }
    if (q("[data-merge]")) {
      // 합치기: the later copy is marked gone (⌘Z brings it back); nothing is erased.
      return userAction({ type: "cancel", ref: q("[data-merge]")!.dataset.merge! });
    }
    if (q("[data-acceptpast]")) {
      // 「지난 가승인 n개 모두 있었음」: all at once, one ⌘Z brings them back to 가승인.
      const past = s.events.filter((e) => !e.gone && e.provisional && e.date < ymd(clock()));
      for (const e of past) e.provisional = false;
      record({ label: `지난 가승인 ${past.length}개 확정`, run: () => {
        for (const e of past) e.provisional = true;
        void act(() => undefined);
      } });
      toast(`${past.length}개를 있었던 일로 확정했어요`, undefined, true);
      return void act(() => undefined);
    }
    if (q("[data-accept]")) {
      // 「맞아요」: a provisional event is confirmed; a review note is cleared.
      const x = findEntry(s, q("[data-accept]")!.dataset.accept!);
      if (!x) return;
      if (x.kind === "event" && x.provisional) userAction({ type: "confirm", ref: x.id }, false);
      x.review = undefined;
      return void act(() => undefined);
    }
    if (q("[data-open]") && !q("button, input")) {
      const x = findEntry(s, q("[data-open]")!.dataset.open!);
      if (x?.kind === "event") openDay(x.date);
      else if (x?.kind === "task") openDay(x.due);
      else if (x?.kind === "period") openDay(x.from);
      return;
    }
    if (q("[data-copy]")) {
      const id = q("[data-copy]")!.dataset.copy!;
      return findEntry(s, id) ? copyText(describe(s, id, theme().fd).msg) : undefined;
    }
    if (q("[data-copytext]")) return copyText(q("[data-copytext]")!.dataset.copytext!);
    if (q("[data-secretcopy]")) {
      const name = q("[data-secretcopy]")!.dataset.secretcopy!;
      return void adapter.secretCopy?.(name).then(() => toast("복사했어요 · 30초 뒤 클립보드에서 지웁니다"), (e: unknown) => toast(friendlyError(e)));
    }
    if (q("[data-note]")) return void adapter.openNote?.(q("[data-note]")!.dataset.note!).catch((e: unknown) => toast(friendlyError(e)));
    if (q("[data-ok]")) return userAction({ type: "confirm", ref: q("[data-ok]")!.dataset.ok! });
    if (q("[data-no]")) return userAction({ type: "cancel", ref: q("[data-no]")!.dataset.no! });
    if (q("[data-openrec]")) return void adapter.openRecording?.();
    if (q("button[data-fold]")) {
      const key = q("button[data-fold]")!.dataset.fold!;
      if (openFolds.has(key)) openFolds.delete(key);
      else openFolds.add(key);
      return render();
    }
    if (q("[data-phmonth]")) {
      view = view === "month" ? "day" : "month";
      return render();
    }
    if (q("[data-phfind]")) {
      root.classList.toggle("findon");
      return void root.querySelector<HTMLInputElement>("#bhFind")?.focus();
    }
    if (q("[data-fixall]")) {
      const fixes = dictationFixes(s, fixSkip);
      const was = fixes.map((f) => [f.x, f.x.title] as const);
      for (const f of fixes) f.x.title = f.to;
      record({ label: `받아쓰기 교정 ${fixes.length}건`, run: () => {
        for (const [x, title] of was) x.title = title;
        void act(() => undefined);
      } });
      toast(`받아쓰기 교정 ${fixes.length}건 고침`, undefined, true);
      return void act(() => undefined);
    }
    if (q("[data-fixskip]")) {
      for (const f of dictationFixes(s, fixSkip)) fixSkip.add(f.x.id);
      try {
        localStorage.setItem("bh-fixskip", JSON.stringify([...fixSkip]));
      } catch {
        /* this time only */
      }
      return render();
    }
    if (q("[data-fdone]")) {
      userAction({ type: "toggleTask", ref: q("[data-fdone]")!.dataset.fdone! });
      return renderFind();
    }
    if (q("[data-fmove]")) {
      const r = q("[data-fmove]")!.getBoundingClientRect();
      ctxMenu = { id: q("[data-fmove]")!.dataset.fmove!, month: new Date(clock().getFullYear(), clock().getMonth(), 1) };
      closeFind();
      return renderCtx(r.left, r.bottom);
    }
    if (q("[data-fcopy]")) return void findCopy(q("[data-fcopy]")!.dataset.fcopy!);
    if (q("[data-fask]")) {
      const query = findQ.trim();
      const docs = findDocs.filter((d) => d.kind !== "inbox").slice(0, 12);
      closeFind(true);
      return void askQuestion(query, docs.length ? docs : undefined);
    }
    if (q("[data-fopen]")) return void findOpen(q("[data-fopen]")!.dataset.fopen!);
    if (!q(".find") && !q("#bhFindRes")) closeFind();
    if (q("[data-tdone]")) {
      const row = q(".tl .task[data-task]");
      if (row?.classList.contains("finishing")) return;
      if (row) {
        const anim = motion(row,[{opacity:1},{opacity:.85,offset:.38},{opacity:0,transform:"translateX(10px) scaleY(.2)"}],220);
        if (anim) {
          row.classList.add("finishing");
          row.querySelector(".ck")?.classList.add("on");
        }
      }
      return userAction({ type: "toggleTask", ref: q("[data-tdone]")!.dataset.tdone! });
    }
    if (q("[data-aiok]")) return userAction({ type: "aiAccept", ref: q("[data-aiok]")!.dataset.aiok! });
    if (q("[data-aino]")) return userAction({ type: "aiDismiss", ref: q("[data-aino]")!.dataset.aino! });
    if (q("[data-sub]")) {
      const [id, i] = q("[data-sub]")!.dataset.sub!.split(":");
      return userAction({ type: "toggleSub", ref: id, index: Number(i) });
    }
    if (q("[data-go]")) {
      const input = root.querySelector<HTMLInputElement>(`#${q("[data-go]")!.dataset.go}`);
      const v = input?.value ?? "";
      if (input) input.value = "";
      return void submitText(v);
    }
    if (q("[data-photo]")) return void root.querySelector<HTMLInputElement>("#bhFile")?.click();
    if (q("[data-voice]")) return void toggleVoice();
    if (q("[data-print]")) {
      printRoot.querySelector<HTMLElement>("#bhSheet")!.innerHTML = printSheet(ctx());
      printRoot.hidden = false;
      return;
    }
    if (q("[data-refresh-service]")) return void loadCalendars();
    if (q("[data-service],[data-ai-settings]")) return openService();
    if (q("[data-settings]")) {
      closeFind();
      resetAiPanel();
      settingsOpen = !settingsOpen;
      if (settingsOpen) void loadCalendars();
      if (settingsOpen) renderSettings();
      else root.querySelector<HTMLElement>("#bhSettings")!.hidden = true;
      return;
    }
    if (q("[data-setg]")) {
      const g = q("[data-setg]")!.dataset.setg!;
      resetAiPanel();
      setGroup = setGroup === g ? null : g;
      renderSettings();
      if (setGroup) reveal(root.querySelector("#bhSettings .set-gr.open"), "translateY(-4px)", 140);
      return;
    }
    if (q("[data-ai-provider]")) {
      const id = q("[data-ai-provider]")!.dataset.aiProvider as AiProvider;
      if (aiBusy || id === chosenProvider()) return;
      resetAiPanel();
      providerDraft = id;
      renderSettings();
      root.querySelector<HTMLInputElement>("[data-claude-key]")?.focus();
      return;
    }
    if (q("[data-claude]")) return void claudeAction(q("[data-claude]")!.dataset.claude!);
    if (q("[data-pinwidget]")) {
      void adapter.pinWidget!().then((ok) => {
        if (board) board.status = ok ? "홈 화면에 놓을지 묻는 창이 뜹니다" : "이 휴대폰은 앱에서 위젯 추가를 지원하지 않습니다(홈 화면 길게 누르기 → 위젯 → 블랙홀)";
        renderSettings();
      });
      return;
    }
    if (q("[data-lookreset]")) {
      s.settings.glassBlur = 26;
      s.settings.glassBright = 0;
      applyLook();
      void save();
      renderSettings();
      return;
    }
    if (q("[data-rtday]")) {
      const [id, d] = q("[data-rtday]")!.dataset.rtday!.split("|");
      const r = s.routines.find((x) => x.id === id);
      if (r && Array.isArray(r.repeat)) {
        const n = Number(d);
        const next = r.repeat.includes(n) ? r.repeat.filter((x) => x !== n) : [...r.repeat, n].sort();
        if (next.length) r.repeat = next;
        return void act(() => undefined);
      }
      return;
    }
    if (q("[data-rtdel]")) {
      const r = s.routines.find((x) => x.id === q("[data-rtdel]")!.dataset.rtdel);
      if (!r) return;
      r.gone = true;
      record({ label: `루틴 「${r.title}」 지움`, run: () => {
        r.gone = undefined;
        void act(() => undefined);
      } });
      toast(`루틴 「${r.title}」 지움`, undefined, true);
      return void act(() => undefined);
    }
    if (q("[data-testalarm]")) {
      const at = new Date(clock().getTime() + 60_000);
      const a: Alarm = { key: `test@${at.getTime()}`, ref: "", kind: "event", at: stamp(at), atMs: at.getTime(), title: "알람 시험", body: "1분 뒤 시험 알람입니다 · 확인을 누르면 꺼집니다" };
      testAlarms.push(a);
      syncAlarms();
      const b = q<HTMLButtonElement>("[data-testalarm]")!;
      b.textContent = `알람 시험 · ${stamp(at).slice(11)}에 울림`;
      return;
    }
    if (q("[data-guide]")) {
      guideOpen = true;
      resetAiPanel();
      settingsOpen = false;
      root.querySelector<HTMLElement>("#bhSettings")!.hidden = true;
      void loadCalendars();
      return renderGuide();
    }
    if (q("[data-guide-close]")) {
      guideOpen = false;
      renderGuide();
      return void saveDesk((d) => (d.onboarded = true));
    }
    if (q("[data-perm]")) return void permission(q("[data-perm]")!.dataset.perm!);
    if (q("[data-desk-try]")) return adapter.trySound?.(desk?.settings.alarmSound ?? "Glass");
    if (q("#bhGuide")) return;
    if (q("#bhSettings")) return;
    if (q("[data-v]")) {
      clearSelection(); picked = null;
      view = q("[data-v]")!.dataset.v as ViewName;
      if (focusedDay) return dayFocus(false);
      return render();
    }
    if (q("[data-datepick]")) {
      pickMonth = pickMonth ? null : new Date(cur.getFullYear(), cur.getMonth(), 1);
      return renderPick();
    }
    if (q("[data-pickm]")) {
      pickMonth = new Date(pickMonth!.getFullYear(), pickMonth!.getMonth() + Number(q("[data-pickm]")!.dataset.pickm), 1);
      return renderPick();
    }
    if (q("[data-pickgo]")) {
      clearSelection(); picked = null;
      cur = parseDay(q("[data-pickgo]")!.dataset.pickgo!);
      pickMonth = null;
      renderPick();
      return render();
    }
    if (pickMonth && !q("#bhPick")) {
      pickMonth = null;
      renderPick();
    }
    if (q("[data-nav]")) {
      clearSelection(); picked = null;
      const n = Number(q("[data-nav]")!.dataset.nav);
      if (!n && (view === "memo" || view === "pri")) return openDay(ymd(clock()));
      if (!n) cur = parseDay(ymd(clock()));
      else if (view === "month") cur = new Date(cur.getFullYear(), cur.getMonth() + n, 1);
      else cur = addDays(cur, n * (view === "week" ? 7 : 1));
      return render();
    }
    if (q("input, select, textarea")) return;
    if (view !== "day") {
      const day = q("[data-day]");
      if (day) return openDay(day.dataset.day!);
      // On the month/week calendar the calendar's own click opens the entry's panel (★ there): not the day too
      // (11-02 사용자: 월간에서 중요 표시를 하려니 일간으로 넘어가 버림).
      const e = adapter.recordAction ? q("[data-ev]") : q("[data-ev]:not(.fc [data-ev])");
      if (e) {
        const x = findEntry(s, e.dataset.ev!);
        if (x && (x.kind === "event" || x.kind === "task")) return openDay(x.kind === "event" ? x.date : x.due);
      }
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const dots = e.key === "Escape" ? root.querySelector<HTMLDetailsElement>("#bhDetail .dmenu[open]") : null;
    if (dots) {
      // The ⋯ of the 편집 창 closes first; the window stays.
      e.preventDefault();
      e.stopPropagation();
      dots.open = false;
      return dots.querySelector("summary")!.focus();
    }
    if (e.key === "Escape" && root.querySelector("#bhMore:not([hidden])")) {
      e.stopPropagation();
      setMore(false);
      return root.querySelector<HTMLElement>("[data-more]")?.focus();
    }
    const menu = el.closest<HTMLElement>(".quiet-options");
    if (menu && ["ArrowDown","ArrowUp","Escape"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key==="Escape") {
        menu.hidePopover();
        return root.querySelector<HTMLButtonElement>(`[data-choices="${menu.id}"]`)?.focus();
      }
      const buttons = Array.from(menu.querySelectorAll("button"));
      buttons[(buttons.indexOf(el as HTMLButtonElement)+(e.key==="ArrowDown" ? 1 : -1)+buttons.length)%buttons.length]?.focus();
      return;
    }
    if (el.matches(".period-cell") && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key) && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      const lines = Array.from(root.querySelectorAll(".period-line"));
      const line = el.closest(".period-line")!;
      const columns = Array.from(line.querySelectorAll<HTMLElement>(".period-cell"));
      const step = e.key==="ArrowUp" || e.key==="ArrowLeft" ? -1 : 1;
      const horizontal = e.key==="ArrowLeft" || e.key==="ArrowRight";
      const cells = horizontal ? Array.from(root.querySelectorAll<HTMLElement>(".period-cell")) :
        Array.from(lines[lines.indexOf(line)+step]?.querySelectorAll<HTMLElement>(".period-cell") ?? []);
      const next = cells[horizontal ? cells.indexOf(el)+step : Math.min(columns.indexOf(el),cells.length-1)];
      next?.focus();
      return;
    }
    if (el.matches(".task-entry input") && !e.isComposing) {
      if (e.key === "Tab" && !e.shiftKey && lastTask && !(el as HTMLInputElement).value &&
          root.querySelector(`.tl [data-task="${lastTask}"]`)) {
        e.preventDefault();
        openFolds.add("subs:" + lastTask);
        render();
        root.querySelector<HTMLInputElement>(`.tl [data-subadd="${lastTask}"]`)?.focus();
      }
      if (e.key === "Escape") el.blur();
      return;
    }
    if (el.matches("[data-repin]") && !e.isComposing && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      const m = s.chat.find((x) => x.id === el.dataset.repin);
      if (!m) return;
      m.reporting = false;
      if (e.key === "Enter") saveReport(m, (el as HTMLInputElement).value.trim());
      return void save().then(render);
    }
    if (el.matches("[data-claude-key]") && e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      return void claudeAction("save");
    }
    if (el.matches("[data-desk-sc]")) return recordShortcut(e, el as HTMLInputElement);
    if (el.matches("[data-resize]") && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      return setPanelW(panelW + (e.key === "ArrowLeft" ? 20 : -20), true);
    }
    if (el.matches(".ed-h") && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      const t = timeField((el as HTMLInputElement).value);
      if (t) {
        const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 5 : 10);
        const mv = (h: string) => hm(Math.max(0, Math.min(23 * 60 + 59, mins(h) + step)));
        (el as HTMLInputElement).value = t.end ? `${mv(t.start)}~${mv(t.end)}` : mv(t.start);
      }
      return;
    }
    if (el.matches?.(".rempop [data-remsay]") && !e.isComposing && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      const pop = el.closest<HTMLElement>(".rempop")!;
      if (e.key === "Escape") return void pop.remove();
      const r = parseDraft((el as HTMLInputElement).value.trim(), clock(), s.settings);
      if (!r.date && !r.hasTime) return toast("날짜·시각을 알아보지 못했어요 · 예: 목요일 3시, 내일 퇴근 전, 1105");
      return setDue(pop.dataset.remfor!, r.date ?? ymd(clock()), r.hasTime && r.time ? r.time : null);
    }
    if (el.matches?.("[data-tagrename]") && !e.isComposing && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        memo.edit = null;
        return render();
      }
      return retag(el.dataset.tagrename!, (el as HTMLInputElement).value);
    }
    if (el.matches?.("#bhDetail [data-df]") && !e.isComposing && e.key === "Enter" && (el.dataset.df !== "details" || e.metaKey) && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      detailField(el as HTMLInputElement);
      if (el.dataset.df === "tag") (el as HTMLInputElement).value = "";
      return;
    }
    if (el.matches?.("#bhDetail [data-df]") && e.key === "Escape" && !e.isComposing) {
      el.dataset.discard = "true";
      e.stopPropagation();
      return setDetail(null);
    }
    const ed = el.closest?.<HTMLElement>("[data-editing]");
    if (ed && !e.isComposing && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") return saveEdit(ed.dataset.editing!);
      editing = null;
      render();
      return root.querySelector<HTMLInputElement>("#bhIn")?.focus();
    }
    if (e.key === "Escape" && el.id === "bhFind") { e.stopPropagation(); return; }
    if (e.key === "Escape") {
      if (pickMonth) {
        pickMonth = null;
        return renderPick();
      }
      if (ctxMenu) {
        ctxMenu = null;
        return renderCtx();
      }
      if (root.querySelector(".newev")) {
        root.querySelector(".newev")!.remove();
        return;
      }
      if (popId) {
        popId = null;
        return renderPop();
      }
      if (detailId) {
        return setDetail(null);
      }
      if (!printRoot.hidden) printRoot.hidden = true;
      else if (guideOpen) {
        guideOpen = false;
        renderGuide();
      } else if (settingsOpen) {
        resetAiPanel();
        settingsOpen = false;
        root.querySelector<HTMLElement>("#bhSettings")!.hidden = true;
      } else if (chatOpen) setChat(false);
      else if (focusedDay) return dayFocus(false);
      else return;
      // Back to the always-open input, like closing a sheet in a Mac app.
      root.querySelector<HTMLInputElement>("#bhIn")?.focus();
      return;
    }
    if (e.key !== "Enter" || e.isComposing) {
      if (e.key === " " && el.matches("[data-rt],[data-tdone],[data-sub],[data-drag]")) {
        e.preventDefault();
        el.click();
      }
      return;
    }
    // A to-do row or a box on the day table (Tab reaches them): Enter opens it, as a click does.
    if (el.matches(".task[data-ev], .ev[data-evbox]")) {
      if (!adapter.recordAction) {
        openDetail(el.dataset.ev!);
        // Opened from the keyboard: the cursor goes into the panel (Esc closes it and comes back to the input).
        return void window.setTimeout(() => root.querySelector<HTMLElement>(".dpanel input, .dpanel textarea")?.focus(), 0);
      }
      (el.querySelector<HTMLElement>(".tn") ?? el).click();
      return;
    }
    if (el.matches("[data-rt],[data-tdone],[data-sub],[data-ok],[data-no],[data-undo],[data-mopen]") && !(el instanceof HTMLButtonElement)) {
      el.click();
      return;
    }
    if (el.matches("[data-drag]")) {
      setChat(!chatOpen);
      return;
    }
    if (el instanceof HTMLInputElement && el.matches("[data-rtnew]")) {
      const v = el.value.trim();
      if (!v) return;
      if (!addRoutineBySentence(/매일|평일|주중|[월화수목금토일]요일|마다/.test(v) ? `${v} 루틴` : `매일 ${v} 루틴`, adapter.origin)) toast("시간을 함께 써 주세요 · 예: 「평일 8시 20분 메일 확인」");
      return;
    }
    if (el instanceof HTMLInputElement && el.dataset.newev) {
      const [day, a, b] = el.dataset.newev.split("|");
      const v = el.value.trim();
      el.closest(".newev")?.remove();
      if (v) putAt(day, Number(a), Number(b), v);
      return;
    }
    if (el instanceof HTMLInputElement && el.dataset.subadd) {
      const id = el.dataset.subadd;
      const v = el.value;
      el.value = ""; // the list (also in the 편집 창) is drawn anew with the step in it
      if (v.trim()) userAction({ type: "addSub", ref: id, title: v.trim() }, false);
      void act(() => undefined).then(() => root.querySelector<HTMLInputElement>(`[data-subadd="${id}"]`)?.focus());
      return;
    }
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && (el.id === "bhIn" || el.id === "bhChatIn")) {
      // Enter puts it in; ⇧Enter is a new line in the box.
      if (e.shiftKey) return;
      e.preventDefault();
      const v = el.value;
      el.value = "";
      growBox(el);
      void submitText(v);
    }
  };

  const onChange = async (e: Event) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    // 「교시 ▾」 in the 상세 panel: as the 교시 buttons were (a lesson for an appointment, its start for a to-do).
    if (el instanceof HTMLSelectElement && el.matches("#bhDetail [data-dtimesel]") && detailId && el.value) {
      const [a, b] = el.value.split("-");
      const x = findEntry(s, detailId);
      return retime(detailId, null, { start: a, end: x?.kind === "event" ? b : undefined }, "", "시각");
    }
    if (el.id === "bhFile") {
      const f = (el as HTMLInputElement).files?.[0];
      (el as HTMLInputElement).value = "";
      if (f) await submitFile(f.name, new Uint8Array(await f.arrayBuffer()));
      return;
    }
    if (el.dataset.board && board && adapter.setBoard) {
      const k = el.dataset.board;
      const on = (el as HTMLInputElement).checked;
      if (k === "bright" || k === "opacity") {
        board[k] = Number(el.value);
        await adapter.setBoardLook?.(board.bright ?? 0, board.opacity ?? 100);
      } else if (k === "lockTasks" || k === "lockHideTitles") {
        board[k] = on;
        await adapter.setLockTasks?.(board.lockTasks !== false, !!board.lockHideTitles);
      } else {
        if (k === "lock") board.lock = on;
        if (k === "hideSchool") board.hideSchool = on;
        await adapter.setBoard(board.lock, board.hideSchool);
      }
      void loadCalendars();
      return;
    }
    if (el.dataset.gcal && gcal && adapter.setGoogleCalendars) {
      const g = gcal;
      if (el.dataset.gcal === "enabled") g.enabled = (el as HTMLInputElement).checked;
      if (el.dataset.gcal === "provisional") g.provisional = el.value;
      if (el.dataset.gcal === "main") g.main = el.value;
      // Never mirror without two different calendars (keeps provisional events out of the main one).
      if (g.enabled && (!g.provisional || !g.main || g.provisional === g.main)) {
        g.enabled = false;
        g.status = "가승인 캘린더와 본 캘린더를 서로 다르게 골라 주세요";
        renderSettings();
      }
      await adapter.setGoogleCalendars(g.enabled, g.provisional, g.main);
      void loadCalendars();
      return;
    }
    if (el.dataset.claudeOpt && claude && adapter.setClaudeOptions) {
      const budget = el.dataset.claudeOpt === "budget" ? Math.max(0, Number(el.value) || 0) : claude.budgetUsd ?? 3;
      const skip = el.dataset.claudeOpt === "skip" ? (el as HTMLInputElement).checked : claude.skipSimple !== false;
      claude = await adapter.setClaudeOptions(budget, skip).catch((err: unknown) => {
        claudeLine = friendlyError(err);
        return claude;
      });
      renderSettings();
      return;
    }
    if (el.dataset.desk === "autostart") return void saveDesk((d) => (d.autostart = (el as HTMLInputElement).checked));
    if (el.dataset.desk === "rightCmd") return void saveDesk((d) => (d.rightCmdTwice = (el as HTMLInputElement).checked));
    if (el.dataset.desk === "board") return void saveDesk((d) => (d.board = (el as HTMLInputElement).checked));
    if (el.dataset.desk === "boardSize") return void saveDesk((d) => (d.boardSize = el.value === "large" ? "large" : "small"));
    if (el.dataset.desk === "boardMode") return void saveDesk((d) => (d.boardMode = el.value as "desktop" | "top" | "peek"));
    if (el.dataset.desk === "mainWidget") return void saveDesk((d) => (d.mainWidget = (el as HTMLInputElement).checked));
    if (el.dataset.desk === "sound") {
      adapter.trySound?.(el.value);
      return void saveDesk((d) => (d.alarmSound = el.value));
    }
    if (el.dataset.rtf) {
      const [id, f] = el.dataset.rtf.split("|");
      const r = s.routines.find((x) => x.id === id);
      if (!r) return;
      if (f === "title") r.title = el.value.trim().slice(0, 60) || r.title;
      if (f === "at") {
        // 「08:20」 or 「08:20-08:30」 (an end is optional).
        const m = /^(\d{1,2}):?(\d{2})(?:\s*[-~–]\s*(\d{1,2}):?(\d{2}))?$/.exec(el.value.trim());
        if (m && +m[1] < 24 && +m[2] < 60) {
          r.at = `${pad(+m[1])}:${m[2]}`;
          const end = m[3] && +m[3] < 24 && +m[4] < 60 ? `${pad(+m[3])}:${m[4]}` : "";
          if (end > r.at) r.end = end;
          else delete r.end;
        }
      }
      if (f === "repeat") r.repeat = el.value === "daily" ? "daily" : el.value === "weekdays" ? "weekdays" : Array.isArray(r.repeat) ? r.repeat : [new Date().getDay()];
      await save();
      render();
      return;
    }
    if (el.dataset.time || el.dataset.period) {
      // 학교 시간: 「0820」 「8:20」 「08:50-09:35」 「0850~0935」 are all fine; anything else is not taken.
      const one = (v: string) => {
        const m = /^(\d{1,2}):?(\d{2})$/.exec(v.trim());
        return m && +m[1] < 24 && +m[2] < 60 ? `${pad(+m[1])}:${m[2]}` : null;
      };
      const two = (v: string) => {
        const [a, b] = v.split(/\s*[-~–]\s*/);
        const x = a ? one(a) : null;
        const y = b ? one(b) : null;
        return x && y && y > x ? `${x}-${y}` : null;
      };
      const k = el.dataset.time;
      const st = s.settings;
      if (k === "eventMinutes") st.eventMinutes = Math.max(10, Math.min(600, Math.round(Number(el.value) || 60)));
      else if (k === "remindMinutes") {
        const n = Math.max(0, Math.min(24 * 60, Math.round(Number(el.value))));
        if (Number.isFinite(n) && el.value.trim() !== "" && n !== (st.remindMinutes ?? 30)) {
          retimeReminders(s, st.remindMinutes ?? 30, n, clock());
          st.remindMinutes = n;
          syncAlarms();
        }
      }
      else if (k === "onWork" || k === "offWork") st[k] = one(el.value) ?? st[k];
      else if (k === "lunch" || k === "assembly" || k === "commuteIn" || k === "commuteOut") st[k] = two(el.value) ?? st[k];
      else if (el.dataset.period) {
        const v = two(el.value);
        if (v) st.periods[Number(el.dataset.period)] = v;
      }
      // What was not taken goes back to the kept value, with one line on how to write it.
      const kept = k === "eventMinutes" || k === "remindMinutes" ? String(st[k] ?? 30) : k === "onWork" || k === "offWork" || k === "lunch" || k === "assembly" || k === "commuteIn" || k === "commuteOut" ? st[k] : st.periods[Number(el.dataset.period)];
      if (el.value.trim() !== kept) {
        const ok = k === "eventMinutes" || k === "remindMinutes" ? /^\s*\d+\s*$/.test(el.value) : (k === "onWork" || k === "offWork" ? one : two)(el.value) !== null;
        if (!ok) toast(k === "eventMinutes" || k === "remindMinutes" ? "숫자만 적어 주세요 · 예: 30" : k === "onWork" || k === "offWork" ? "시각을 읽지 못했어요 · 예: 08:20" : "시간을 읽지 못했어요 · 예: 08:50-09:35");
      }
      // Tab moved on to the next box while this one was taken: the cursor stays there.
      const next = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
      const at = next?.dataset.time ? `[data-time="${next.dataset.time}"]` : next?.dataset.period ? `[data-period="${next.dataset.period}"]` : "";
      await save();
      render();
      if (settingsOpen) {
        renderSettings();
        if (at) root.querySelector<HTMLInputElement>(`#bhSettings ${at}`)?.select();
      }
      return;
    }
    const key = el.dataset.set;
    if (!key) return;
    if (key === "theme") s.settings.theme = el.value as ThemeName;
    if (key === "mode") s.settings.mode = el.value as "dark" | "light";
    if (key === "textSize") {
      s.settings.textSize = Number(el.value) || 100;
      applyZoom();
    }
    if (key === "samples") s.settings.showSamples = (el as HTMLInputElement).checked;
    if (key === "showPeriods") s.settings.showPeriods = (el as HTMLInputElement).checked;
    if (key === "brief") s.settings.brief = (el as HTMLInputElement).checked;
    if (key === "glassBlur" || key === "glassBright") {
      s.settings[key] = Number(el.value);
      applyLook();
    }
    if (key === "sharePhone") s.settings.sharePhone = (el as HTMLInputElement).checked;
    if (key === "messenger") {
      s.settings.messengerEnabled = (el as HTMLInputElement).checked;
      messenger = (await adapter.setMessenger?.(s.settings.messengerEnabled).catch(() => messenger)) ?? messenger;
    }
    if (key === "inboxRoot") {
      s.settings.inboxRoot = el.value === "drive" ? inbox.driveRoot ?? null : null;
      inbox = await adapter.setInbox(s.settings.inboxEnabled, s.settings.inboxRoot).catch((err: unknown) => ({ ...inbox, lastError: friendlyError(err) }));
    }
    if (key === "inbox") {
      s.settings.inboxEnabled = (el as HTMLInputElement).checked;
      inbox = await adapter.setInbox(s.settings.inboxEnabled, s.settings.inboxRoot).catch((err: unknown) => ({ ...inbox, lastError: friendlyError(err) }));
    }
    await save();
    syncAlarms();
    if (key === "theme" || key === "mode") buildShell();
    else render();
    if (settingsOpen) renderSettings();
  };

  /* chat sheet: pull the handle up to open, down to close; click toggles */
  let drag: { y: number; open: boolean } | null = null;
  function setChat(open: boolean): void {
    if (!focusedDay && (side || (sideCapable && !sidePref && wideEnough()))) return setSidePref(open && !side);
    chatOpen = open;
    const el = root.querySelector<HTMLElement>("#bhChat");
    el?.classList.toggle("open", open);
    root.classList.toggle("chat-open", open);
    if (open) {
      renderChat();
      root.querySelector<HTMLInputElement>("#bhChatIn")?.focus();
    }
  }
  let resizing: { x: number; w: number } | null = null;
  const setPanelW = (w: number, keep: boolean) => {
    panelW = Math.max(PANEL_MIN, Math.min(PANEL_MAX, Math.round(w), Math.max(PANEL_MIN, root.clientWidth - CONTENT_MIN)));
    root.style.setProperty("--panel-w", `${panelW}px`);
    if (keep) {
      autoPanel = false;
      try {
        localStorage.setItem("bh-panel-w", String(panelW));
      } catch {
        /* not kept */
      }
    }
  };
  /** Day band: drag a bar to move it, its edges to change start/end (10-minute steps). */
  let barDrag: { id: string; mode: "move" | "l" | "r"; x0: number; el: HTMLElement; left: number; width: number; px: number; a: number; b: number; moved: boolean } | null = null;
  let barJustDragged = false;
  const onDown = (e: PointerEvent) => {
    const bar = (e.target as HTMLElement).closest<HTMLElement>(".strip .sb");
    if (bar && e.button === 0) {
      const lane = bar.parentElement!;
      const x = findEntry(s, bar.dataset.ev!);
      if (x?.kind === "event" && x.start) {
        const span = (Number(lane.dataset.h1) - Number(lane.dataset.h0)) * 60;
        const a = mins(x.start);
        const b = x.end ? mins(x.end) : a + (s.settings.eventMinutes || 60);
        const edge = (e.target as HTMLElement).closest(".rs");
        barDrag = { id: x.id, mode: edge?.classList.contains("l") ? "l" : edge ? "r" : "move", x0: e.clientX, el: bar, left: bar.offsetLeft, width: bar.offsetWidth, px: lane.clientWidth / span, a, b, moved: false };
        return;
      }
    }
    if (side && (e.target as HTMLElement).closest("[data-resize]")) {
      resizing = { x: e.clientX, w: panelW };
      e.preventDefault();
      return;
    }
    const g = (e.target as HTMLElement).closest<HTMLElement>("[data-drag]");
    if (!g) return;
    drag = { y: e.clientY, open: g.dataset.drag === "close" };
    e.preventDefault();
  };
  const barDelta = (d: { x0: number; px: number }, clientX: number) => Math.round((clientX - d.x0) / d.px / 10) * 10;
  const onMove = (e: PointerEvent) => {
    if (barDrag) {
      const dx = e.clientX - barDrag.x0;
      if (!barDrag.moved && Math.abs(dx) < 4) return;
      barDrag.moved = true;
      const dm = barDelta(barDrag, e.clientX) * barDrag.px;
      const st = barDrag.el.style;
      if (barDrag.mode === "move") st.left = `${barDrag.left + dm}px`;
      else if (barDrag.mode === "l") {
        st.left = `${barDrag.left + dm}px`;
        st.width = `${Math.max(12, barDrag.width - dm)}px`;
      } else st.width = `${Math.max(12, barDrag.width + dm)}px`;
      const d = barDelta(barDrag, e.clientX);
      const a = barDrag.mode === "r" ? barDrag.a : barDrag.a + d;
      const b = barDrag.mode === "l" ? barDrag.b : barDrag.b + d;
      barDrag.el.querySelector(".st")!.textContent = `${hm(Math.max(0, a))}–${hm(Math.min(24 * 60 - 1, b))}`;
      return;
    }
    if (resizing) return setPanelW(resizing.w + resizing.x - e.clientX, false);
    if (!drag) return;
    const dy = e.clientY - drag.y;
    const el = root.querySelector<HTMLElement>("#bhChat")!;
    el.style.transition = "none";
    if (!drag.open && dy < 0) el.style.transform = `translateY(calc(105% + ${dy}px))`;
    else if (drag.open && dy > 0) el.style.transform = `translateY(${dy}px)`;
  };
  const onUp = (e: PointerEvent) => {
    if (barDrag) {
      const d = barDrag;
      barDrag = null;
      if (!d.moved) return;
      barJustDragged = true;
      const dm = barDelta(d, e.clientX);
      let a = d.mode === "r" ? d.a : d.a + dm;
      let b = d.mode === "l" ? d.b : d.b + dm;
      a = Math.max(0, Math.min(a, 24 * 60 - 10));
      b = Math.max(a + 10, Math.min(b, 24 * 60 - 1));
      if (dm) retime(d.id, null, { start: hm(a), end: hm(b) });
      else render();
      return;
    }
    if (resizing) {
      setPanelW(panelW, true);
      resizing = null;
      if (view !== "day") render();
      return;
    }
    if (!drag) return;
    const dy = e.clientY - drag.y;
    const el = root.querySelector<HTMLElement>("#bhChat")!;
    el.style.transition = "";
    el.style.transform = "";
    if (Math.abs(dy) < 6) setChat(!drag.open);
    else if (!drag.open && dy < -40) setChat(true);
    else if (drag.open && dy > 40) setChat(false);
    drag = null;
  };

  const rowSelector = ".dtg [data-evbox], .dta [data-ev], .tl .task[data-task], .fc [data-ev], .quad [data-ev]";
  let sweep: { x:number; y:number; moved:boolean; box:HTMLElement } | null = null;
  let ignoreSweepClick = false;
  root.addEventListener("pointerdown", e => {
    ignoreSweepClick = false;
    if (!e.shiftKey || adapter.recordAction || e.button || !(e.target as Element).closest(".dtg,.tl")) return;
    if ((e.target as Element).closest("input,button,.ck")) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const box = document.createElement("div");
    box.className = "pick-box";
    sweep = {x:e.clientX,y:e.clientY,moved:false,box};
    root.append(box);
  }, true);
  function onSweep(e: PointerEvent) {
    if (!sweep) return;
    const {x,y,box} = sweep;
    const w = Math.abs(e.clientX-x), h = Math.abs(e.clientY-y);
    if (w + h < 6) return;
    sweep.moved = true;
    const left = Math.min(x,e.clientX), top = Math.min(y,e.clientY);
    Object.assign(box.style,{left:left+"px",top:top+"px",width:w+"px",height:h+"px"});
    selection.clear();
    root.querySelectorAll<HTMLElement>(rowSelector).forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.right > left && r.left < left+w && r.bottom > top && r.top < top+h && el.dataset.ev) selection.add(el.dataset.ev);
    });
    drawSelection();
  }
  function finishSweep() {
    if (!sweep) return;
    ignoreSweepClick = sweep.moved;
    sweep.box.remove();
    sweep = null;
  }
  window.addEventListener("pointermove",onSweep);
  window.addEventListener("pointerup",finishSweep);
  window.addEventListener("pointercancel",finishSweep);
  window.addEventListener("blur",finishSweep);
  root.addEventListener("click", e => {
    if (adapter.recordAction) return;
    const target = e.target as HTMLElement;
    if (ignoreSweepClick) { ignoreSweepClick = false; e.stopImmediatePropagation(); return; }
    const hit = target.closest<HTMLElement>(rowSelector);
    if (!hit?.dataset.ev || target.closest("button:not(.chip),input,.ck")) return;
    const id = hit.dataset.ev;
    if (!e.shiftKey && !e.metaKey && !e.ctrlKey) {
      selectionAnchor = id;
      if (selection.size) clearSelection();
      return;
    }
    if (!e.shiftKey && hit.matches(".tl .task") && !selection.size) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!collect([id]).length) return;
    const ids = [...new Set([...root.querySelectorAll<HTMLElement>(rowSelector)].map(el=>el.dataset.ev!))];
    const a = ids.indexOf(selectionAnchor), b = ids.indexOf(id);
    if (e.shiftKey && a >= 0 && b >= 0) {
      ids.slice(Math.min(a,b), Math.max(a,b)+1).forEach(key => selection.add(key));
    } else if (selection.has(id)) selection.delete(id);
    else selection.add(id);
    selectionAnchor = id;
    drawSelection();
  },true);
  root.addEventListener("click", onClick);
  root.addEventListener("keydown", onKey);
  root.addEventListener("wheel", e => {
    const input = e.target as HTMLElement;
    if (!input.matches(".ed-h") || document.activeElement !== input || !e.deltaY) return;
    e.preventDefault();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: e.deltaY < 0 ? "ArrowUp" : "ArrowDown", shiftKey: true, bubbles: true }));
  }, { passive: false });
  root.addEventListener("change", (e) => void onChange(e));
  // Real pointer double-clicks first send a single click. Keep the target in place
  // when opening a folded panel or a paper week would rebuild the calendar.
  let pendingOpen = 0;
  let cancelTitle: (() => void) | null = null;
  const titleTarget = (target: Element) => {
    if (adapter.recordAction || target.closest("input, textarea, select, button:not(.chip,.off-hour,.school-event,.focus-item), [role=checkbox], .grip, .lk")) return null;
    return target.closest<HTMLElement>("#bhMain [data-ev]");
  };
  function renameAt(row: HTMLElement): void {
    const id = row.dataset.ev!;
    const x = findEntry(s, id);
    if (!x || x.gone || adapter.recordAction) return;
    window.clearTimeout(pendingOpen);
    cancelTitle?.();
    hideTip();
    clearGhost();
    const original = x.title;
    const anchor = row.querySelector<HTMLElement>(".tn,.nm,.w1,.cev,.t,.focus-title") ?? row;
    const initial = anchor.getBoundingClientRect();
    if (detailId) setDetail(null);
    const editor = document.createElement("form");
    editor.className = "title-edit";
    editor.setAttribute("aria-label","제목 바로 수정");
    editor.innerHTML = `<input class="inlined" aria-label="제목 고치기" maxlength="200" autocomplete="off" required>
      <button type="submit" title="저장 (Enter)">저장</button><button type="button" title="취소 (Esc)">취소</button>
      <span role="status">Enter 저장 · Esc 취소</span>`;
    const input = editor.querySelector("input")!;
    const note = editor.querySelector("span")!;
    input.value = original;
    root.append(editor);
    function positionTitle() {
      const base = root.getBoundingClientRect();
      const ref = anchor.isConnected ? anchor : [...root.querySelectorAll<HTMLElement>("#bhMain [data-ev]")].find(n => n.dataset.ev === id);
      const r = ref?.getBoundingClientRect() ?? initial;
      const width = Math.min(Math.max(330, r.width+98), 480, base.width-16);
      editor.style.width = `${width}px`;
      editor.style.left = `${Math.max(8, Math.min(r.left-base.left-8,base.width-width-8))}px`;
      editor.style.top = `${Math.max(8, Math.min(r.top-base.top-12,base.height-editor.offsetHeight-8))}px`;
    }
    positionTitle();
    let done = false;
    const finish = (keep: boolean, leave = false) => {
      if (done) return;
      const value = input.value.trim();
      if (keep && !value && !leave) {
        note.textContent = "제목을 입력하거나 Esc로 취소하세요.";
        input.setAttribute("aria-invalid","true");
        input.focus();
        return;
      }
      done = true;
      cancelTitle = null;
      root.removeEventListener("scroll", positionTitle, true);
      window.removeEventListener("resize", positionTitle);
      editor.remove();
      if (!leave && row.isConnected) row.focus({ preventScroll:true });
      if (!keep || !value || value === original) return;
      const live = findEntry(s, id);
      if (!live || live.gone || live.title !== original) return toast("다른 곳에서 바뀐 항목입니다. 다시 열어 확인하세요.");
      highlight = id;
      editEntry(id, "제목", y => { y.title = value.slice(0,200); });
      toast("제목을 변경했어요", undefined, true);
    };
    cancelTitle = () => finish(false);
    editor.noValidate = true;
    editor.onsubmit = e => { e.preventDefault(); finish(true); };
    editor.querySelector<HTMLButtonElement>('[type="button"]')!.onclick = () => finish(false);
    editor.onkeydown = e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" || (e.key === "Enter" && e.target === input)) {
        e.preventDefault();
        finish(e.key === "Enter");
      }
    };
    input.oninput = () => {
      input.removeAttribute("aria-invalid");
      note.textContent = "Enter 저장 · Esc 취소";
    };
    // On macOS a mouse click on a button need not move focus to the button.
    editor.onmousedown = e => { if ((e.target as Element).closest("button")) e.preventDefault(); };
    editor.addEventListener("focusout", e => {
      if (e.relatedTarget && editor.contains(e.relatedTarget as Node)) return;
      if (document.hasFocus()) finish(true, true);
    });
    // WebKit doesn't focus a clicked button. Don't let blur save before Cancel runs.
    editor.onmousedown = e => { if ((e.target as Element).closest("button")) e.preventDefault(); };
    editor.onclick = e => e.stopPropagation();
    root.addEventListener("scroll", positionTitle, true);
    window.addEventListener("resize", positionTitle);
    input.focus({ preventScroll:true });
    input.select();
  }
  root.addEventListener("click", e => {
    window.clearTimeout(pendingOpen);
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || barJustDragged || e.detail < 1) return;
    const row = titleTarget(e.target as Element);
    if (!row) return;
    const id = row.dataset.ev!;
    if (e.detail === 2) {
      e.preventDefault();
      e.stopImmediatePropagation();
      renameAt(row);
    } else if (e.detail === 1 && (focusedDay || !wideEnough() || (sideCapable && !sidePref) || (view === "week" && s.settings.theme === "doc"))
        && row.matches(".dtg .ev,.dta .chip,.off-hour,.fc [data-ev],.tb.week [data-ev],.school-event,.focus-item")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      pendingOpen = window.setTimeout(() => {
        if (row.isConnected && !cancelTitle) openDetail(id, row.closest(".fc,.tb.week") ? undefined : row);
      }, 240);
    }
  }, true);
  root.addEventListener("dblclick", e => {
    const row = titleTarget(e.target as Element);
    if (!row || e.shiftKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (!cancelTitle) renameAt(row);
  });
  root.addEventListener("keydown", e => {
    if (e.key !== "F2" || e.isComposing) return;
    const row = titleTarget(e.target as Element);
    if (row) { e.preventDefault(); renameAt(row); }
  });
  // Panel fields save when they lose focus (a date picked saves at once).
  root.addEventListener("focusout", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.matches?.("#bhDetail [data-df]") && el.dataset.df !== "tag" && el.dataset.discard !== "true") detailField(el);
  });
  root.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.matches?.('#bhDetail input[type="date"][data-df]') && el.value) detailField(el);
  });
  // Sliders: show the look while dragging; it is saved on 「change」.
  root.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el instanceof HTMLTextAreaElement && (el.id === "bhIn" || el.id === "bhChatIn")) return growBox(el);
    if (el.id === "bhFind") {
      findQ = el.value;
      findSel = 0;
      renderFind();
      // Secret names and notes come from the Mac (refreshed at most once a minute).
      const query = findQ;
      void askIndex().then(() => {
        if (findQ === query && el.getAttribute("aria-expanded") === "true") renderFind();
      });
      return;
    }
    if (el.matches("[data-memoq]")) {
      // Only the list is drawn again (the find box keeps the cursor and the 한글 being typed).
      memoQuery = el.value;
      const list = root.querySelector<HTMLElement>(".memol");
      if (list) list.innerHTML = memoRows(ctx(), theme().fd, memoQuery);
      return;
    }
    const key = el.dataset.set;
    if (el.type !== "range") return;
    const v = el.nextElementSibling;
    if (v?.classList.contains("set-v")) v.textContent = el.dataset.board === "opacity" ? `${el.value}%` : el.value;
    if (key === "glassBlur" || key === "glassBright") {
      s.settings[key] = Number(el.value);
      applyLook();
    }
  });
  // A lazy fold draws its rows when opened.
  root.addEventListener("toggle", (e) => {
    const d = e.target as HTMLDetailsElement;
    const key = d.dataset?.fold;
    if (!d.isConnected || !key || d.open === openFolds.has(key)) return;
    if (d.open) openFolds.add(key);
    else openFolds.delete(key);
    render();
  }, true);
  /*
   * The day table (one row per hour, 6 cells of 10 min): drag a box to move it, its right end to make it
   * longer, an empty part to draw a new appointment; drag a to-do from the list onto it for 작업 시간.
   * All in 5-minute steps, with pointer events (the Mac app's web view does not pass the browser's drag
   * and drop of page elements reliably).
   */
  const gridW = (grid: HTMLElement) => grid.dataset.w!.split(",").map(Number);
  const gridAt = (grid: HTMLElement, x: number, y: number): number | null => {
    const ly = grid.querySelector<HTMLElement>(".dly");
    if (!ly) return null;
    const r = ly.getBoundingClientRect();
    const S = Number(grid.dataset.s);
    const w = gridW(grid);
    const rows = w.length;
    const at = ((y - r.top) / r.height) * 100;
    const row = at < 0 ? -1 : w.findIndex((_, i) => { const b = rowBox(w, i); return at < b.top + b.height; });
    if (row < 0 || row >= rows || x < r.left - 4 || x > r.right + 4) return null;
    const f = Math.max(0, Math.min(1, (x - r.left) / r.width));
    return S + row * 60 + Math.round((f * 60) / 5) * 5;
  };
  // The marker follows the same five-minute snap as the actual drop.
  const cue = document.createElement("div");
  cue.className = "slot-cue";
  cue.setAttribute("aria-hidden", "true");
  const showCue = (x: number, y: number, text: string) => {
    if (!cue.isConnected) root.append(cue);
    if (cue.textContent !== text) cue.textContent = text;
    cue.style.left = `${Math.max(6, Math.min(x + 12, innerWidth - cue.offsetWidth - 6))}px`;
    cue.style.top = `${y > cue.offsetHeight + 14 ? y - cue.offsetHeight - 12 : y + 18}px`;
  };
  const drawGhost = (grid: HTMLElement, a: number, b: number, hover = false) => {
    const ly = grid.querySelector<HTMLElement>(".dly")!;
    const key = `${a}/${b}/${hover}`;
    if (ly.dataset.preview === key) return;
    ly.dataset.preview = key;
    const S = Number(grid.dataset.s);
    const E = Number(grid.dataset.e);
    const w = gridW(grid);
    ly.querySelectorAll(".ghost").forEach((g) => g.remove());
    ly.insertAdjacentHTML("beforeend", hourPieces(a, b, S, E).map((p) => `<div class="sg ghost${hover ? " ready" : ""}" aria-hidden="true" style="top:calc(${rowBox(w, p.row).top}% + 1.5px);height:calc(${rowBox(w, p.row).height}% - 3px);left:calc(${p.x0 * 100}% + 1px);width:calc(${(p.x1 - p.x0) * 100}% - 2px)"></div>`).join(""));
  };
  const clearGhost = () => {
    cue.remove();
    root.querySelectorAll(".period-cell.picking").forEach(el=>el.classList.remove("picking"));
    const ly = root.querySelector<HTMLElement>(".dly[data-preview]");
    if (!ly) return;
    delete ly.dataset.preview;
    ly.querySelectorAll(".ghost").forEach((g) => g.remove());
  };
  function markSchool(a:number,b:number) {
    root.querySelectorAll<HTMLElement>(".period-cell").forEach(cell=>
      cell.classList.toggle("picking", Number(cell.dataset.from)<b && Number(cell.dataset.to)>a));
  }
  // A label selects entire periods. Starting in the grid selects inclusive five-minute cells.
  function schoolRange(d: DayDrag, e: PointerEvent) {
    const hit = document.elementFromPoint(e.clientX,e.clientY);
    if (!hit?.closest(".school-table")) return null;
    const line = hit.closest(".period-line");
    const row = hit.closest<HTMLElement>(".school-row") ?? line?.querySelector<HTMLElement>(".school-row");
    if (!row) return null;
    let cell = hit.closest<HTMLElement>(".period-cell");
    if (d.school !== "cells") cell = null;
    else if (!cell && line) {
      // Clamp to the closest five-minute slot in the row, including its trailing break.
      const cells = Array.from(line.querySelectorAll<HTMLElement>(".period-cell"));
      cell = cells.find(c => c.getBoundingClientRect().right > e.clientX) ?? cells.at(-1) ?? null;
    }
    const a = Number(cell ? cell.dataset.from : row.dataset.a);
    const b = Number(cell ? cell.dataset.to : row.dataset.b);
    return {day:d.day,a:Math.min(d.a,a),b:Math.max(d.b,b)};
  }
  const slotStart = (grid: HTMLElement, m: number) => Math.min(m, Number(grid.dataset.e) - 5);
  const hoverSlot = (e: PointerEvent) => {
    if (adapter.recordAction || dt || e.buttons || e.pointerType === "touch") return;
    const target = e.target as HTMLElement;
    const cell = target.closest<HTMLElement>(".period-cell");
    if (cell) return showCue(e.clientX,e.clientY,`${cell.closest(".recess") ? "쉬는시간 · " : ""}${hm(Number(cell.dataset.from))}–${hm(Number(cell.dataset.to))}${cell.classList.contains("occupied") ? " · 일정 있음" : ""}`);
    const grid = target.matches(".dly") && target.closest<HTMLElement>(".dtg");
    if (!grid) return;
    const m = gridAt(grid, e.clientX, e.clientY);
    if (m === null) return clearGhost();
    const a = slotStart(grid, m);
    const b = a + s.settings.eventMinutes;
    if (grid.querySelector(".dly")?.getAttribute("data-preview") === `${a}/${b}/true`) return;
    drawGhost(grid, a, b, true);
    const preview = grid.querySelector(".ghost.ready")!.getBoundingClientRect();
    showCue(preview.left - 12, preview.top + 8, `${hm(a)} · 클릭 ${b - a}분 · 끌어서 시간 선택`);
  };
  // A long appointment wraps at each hour. Highlight every piece together.
  function linkPieces(e: Event, on: boolean): void {
    const piece = (e.target as Element).closest?.<HTMLElement>("[data-evbox]");
    if (!piece || piece.matches(".f.l")) return;
    piece.parentElement?.querySelectorAll<HTMLElement>("[data-evbox]").forEach(other => {
      if (other.dataset.evbox === piece.dataset.evbox) other.classList.toggle("linked-piece", on);
    });
  }
  for (const name of ["pointerover", "focusin"]) root.addEventListener(name, e => linkPieces(e, true));
  for (const name of ["pointerout", "focusout"]) root.addEventListener(name, e => linkPieces(e, false));
  root.addEventListener("pointermove", hoverSlot);
  root.addEventListener("pointerout", (e) => {
    if (!dt && cue.isConnected && (e.target as HTMLElement).matches(".dly,.period-cell")) clearGhost();
  });
  root.addEventListener("scroll", () => {
    if (!dt && cue.isConnected) clearGhost();
  }, true);
  type DayDrag = { school?: "cells" | "rows"; mode: "move" | "end" | "new" | "task"; id?: string; sub?: number; x0: number; y0: number; off: number; a: number; b: number; day: string; moved: boolean };
  let dt: DayDrag | null = null;
  root.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || e.shiftKey) return;
    barJustDragged = false;
    const booking = t.closest(".period-bookings");
    const school = t.closest<HTMLElement>(".period-cell,[data-school-add]") ??
      (booking && Array.from(booking.parentElement!.querySelectorAll<HTMLElement>(".period-cell")).find(cell => {
        const rect = cell.getBoundingClientRect();
        return rect.left <= e.clientX && e.clientX < rect.right;
      }));
    if (school && !adapter.recordAction) {
      const row = school.closest<HTMLElement>(".school-row")!;
      const cell = school.matches(".period-cell");
      const a = Number(cell ? school.dataset.from : row.dataset.a);
      const b = Number(cell ? school.dataset.to : row.dataset.b);
      dt = {mode:"new",school:cell ? "cells" : "rows",day:ymd(cur),a,b,x0:e.clientX,y0:e.clientY,off:0,moved:false};
      clearGhost();
      markSchool(a,b);
      return;
    }
    // A small check of a to-do (11-02): dragged onto the day table, its own 작업 시간.
    const step = t.closest<HTMLElement>(".tl .step");
    const stepCk = step?.querySelector<HTMLElement>("[data-sub]");
    if (step && stepCk && !t.closest("button, .ck, input")) {
      const [tid, j] = stepCk.dataset.sub!.split(":");
      const x = findEntry(s, tid);
      if (x?.kind === "task" && x.subs[Number(j)]) dt = { mode: "task", id: x.id, sub: Number(j), x0: e.clientX, y0: e.clientY, off: 0, a: 0, b: 0, day: ymd(cur), moved: false };
      return;
    }
    // A to-do row (not its buttons) can be dragged onto the day table.
    const row = t.closest<HTMLElement>(".tl .task[data-task]");
    if (row && !t.closest("button, .ck, input, .star, .pg, .rem")) {
      const x = findEntry(s, row.dataset.task!);
      if (x?.kind === "task") dt = { mode: "task", id: x.id, x0: e.clientX, y0: e.clientY, off: 0, a: 0, b: 0, day: ymd(cur), moved: false };
      return;
    }
    const grid = t.closest<HTMLElement>(".dtg");
    if (!grid || t.closest("[data-rt], .rem, .newev, .wck, .lk")) return;
    const day = grid.dataset.dtg!;
    const m = gridAt(grid, e.clientX, e.clientY);
    if (m === null) return;
    const box = t.closest<HTMLElement>("[data-evbox]");
    if (box) {
      const x = findEntry(s, box.dataset.evbox!);
      if (x?.kind !== "event" || !x.start) return;
      const a = mins(x.start);
      dt = { mode: t.closest(".grip") ? "end" : "move", id: x.id, x0: e.clientX, y0: e.clientY, off: m - a, a, b: x.end ? mins(x.end) : a + (s.settings.eventMinutes || 60), day, moved: false };
      return;
    }
    if (t.closest("[data-dtc]")) {
      const a = slotStart(grid, m);
      dt = { mode: "new", x0: e.clientX, y0: e.clientY, off: 0, a, b: a + s.settings.eventMinutes, day, moved: false };
      e.preventDefault();
    }
  });
  const dragRange = (d: DayDrag, m: number): [number, number] => {
    if (d.mode === "new") return m < d.a ? [m, d.a] : [d.a, Math.max(d.a + 5, m)];
    if (d.mode === "task") return [m, m + 30];
    if (d.mode === "end") return [d.a, Math.max(d.a + 5, m)];
    const len = d.b - d.a;
    const a = Math.max(0, Math.min(m - d.off, 1439 - len));
    return [a, a + len];
  };
  function reorderTarget(row: HTMLElement, y: number) {
    const r = row.getBoundingClientRect();
    return y - r.top < r.height * .27 ? "above" : r.bottom - y < r.height * .27 ? "below" : "";
  }
  const clearDrop = () => root.querySelectorAll(".dctl .ar.drop, .tl .task:is(.merge-target,.above,.below)").forEach(w => w.classList.remove("drop", "merge-target","above","below"));
  let edgeTimer: number | undefined;
  let edgeDir = 0;
  let scrollTimer: number | undefined;
  function edgeFeedback(e?: PointerEvent) {
    window.clearTimeout(scrollTimer);
    const dir = e && dt?.mode === "move" ? e.clientX < 22 ? -1 : e.clientX > window.innerWidth - 22 ? 1 : 0 : 0;
    if (dir !== edgeDir) {
      window.clearTimeout(edgeTimer);
      edgeDir = dir;
      if (dir) edgeTimer = window.setTimeout(() => {
        if (!dt || dt.mode !== "move") return;
        cur = addDays(cur, dir);
        holdingControl = false;
        render();
        showCue(dir < 0 ? 10 : innerWidth - 20, 100, `${theme().fd(ymd(cur))} · 하루표에 놓기`);
      }, 650);
    }
    if (!e || !dt || dir) return;
    const port = (e.target as Element)?.closest?.<HTMLElement>(".dtgw,.tl");
    if (!port || port.scrollHeight <= port.clientHeight) return;
    const r = port.getBoundingClientRect();
    const step = e.clientY < r.top + 25 ? -12 : e.clientY > r.bottom - 25 ? 12 : 0;
    if (step) scrollTimer = window.setTimeout(() => {
      const old = port.scrollTop;
      port.scrollTop += step;
      if (dt && old !== port.scrollTop) onDayMove(e);
    }, 32);
  }
  const stopDayDrag = () => {
    edgeFeedback();
    dt = null;
    clearGhost();
    clearDrop();
    delete root.dataset.dayDrag;
    root.querySelectorAll(".dtg .drag, .tl .dragging").forEach(x => x.classList.remove("drag", "dragging"));
  };
  function dragOverlap(d:DayDrag,a:number,b:number) {
    const count = s.events.filter(item=>!item.gone && item.date===d.day && item.start && item.id!==d.id &&
      mins(item.start)<b && (item.end ? mins(item.end) : mins(item.start)+s.settings.eventMinutes)>a).length;
    return count ? ` · 일정 ${count}건 겹침` : "";
  }
  const onDayMove = (e: PointerEvent) => {
    if (!dt) return;
    if (!dt.moved && Math.hypot(e.clientX - dt.x0, e.clientY - dt.y0) < 5) return;
    if (!dt.moved) {
      dt.moved = true;
      root.dataset.dayDrag = dt.mode;
      hideTip();
      const cls = dt.mode === "task" ? "dragging" : "drag";
      if (dt.id) root.querySelectorAll(`.dtg [data-evbox="${dt.id}"], .tl [data-task="${dt.id}"]`).forEach(x => x.classList.add(cls));
    }
    edgeFeedback(e);
    clearDrop();
    if (dt.school) {
      const range = schoolRange(dt,e);
      if (!range) {
        clearGhost();
        return showCue(e.clientX,e.clientY,"표 밖에서 놓으면 취소");
      }
      const {a,b} = range;
      markSchool(a,b);
      return showCue(e.clientX,e.clientY,`${hm(a)}–${hm(b)} · ${b-a}분${dragOverlap(dt,a,b)}`);
    }
    const grid = root.querySelector<HTMLElement>(".dtg");
    const m = grid ? gridAt(grid, e.clientX, e.clientY) : null;
    if (grid && m !== null) {
      const [a, b] = dragRange(dt, dt.mode === "task" ? slotStart(grid, m) : m);
      drawGhost(grid, a, b);
      const action = { new: "새 일정", task: "작업 시간", move: e.altKey ? "복제" : "이동", end: "길이 조절" }[dt.mode];
      showCue(e.clientX, e.clientY, `${action}   ${hm(a)}–${hm(b)} · ${b - a}분${dragOverlap(dt,a,b)}`);
      return;
    }
    clearGhost();
    if (edgeDir) return showCue(e.clientX, e.clientY, edgeDir < 0 ? "잠시 유지하면 전날" : "잠시 유지하면 다음 날");
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const schoolRow = target?.closest<HTMLElement>(".school-row");
    if (dt.mode === "task" && schoolRow) {
      const {a,b} = schoolRow.dataset;
      return showCue(e.clientX,e.clientY,`작업 시간 ${hm(Number(a))}–${hm(Number(b))}`);
    }
    const ar = target?.closest<HTMLElement>(".dctl .ar");
    const row = target?.closest<HTMLElement>(".tl .task[data-task]");
    if (ar && (dt.mode === "move" || dt.mode === "task")) {
      ar.classList.add("drop");
      showCue(e.clientX, e.clientY, Number(ar.dataset.nav) < 0 ? "전날로 이동" : "다음 날로 이동");
    } else if (row && dt.mode === "task" && dt.sub === undefined && row.dataset.task !== dt.id) {
      const pos = reorderTarget(row, e.clientY);
      row.classList.add(pos || "merge-target");
      showCue(e.clientX, e.clientY, pos ? "같은 그룹에서 순서 변경" : "놓으면 할 일 묶기");
    } else {
      showCue(e.clientX, e.clientY, dt.mode === "task" ? "하루표에 놓아 작업 시간 지정" : "여기에 놓으면 취소");
    }
  };
  const onDayUp = (e: PointerEvent) => {
    const d0 = dt;
    if (!d0) return;
    stopDayDrag();
    if (d0.school) {
      if (!d0.moved) return; // native click, including keyboard activation
      barJustDragged = true;
      window.setTimeout(() => { barJustDragged = false; }, 0);
      const range = schoolRange(d0,e);
      if (range) newEventDialog(range);
      return;
    }
    if (!d0.moved) {
      if (d0.mode === "new" && !adapter.recordAction) newEventDialog(d0);
      return;
    }
    barJustDragged = true;
    window.setTimeout(() => { barJustDragged = false; }, 0);
    const ar = (e.target as HTMLElement)?.closest?.<HTMLElement>(".dctl .ar");
    const grid = root.querySelector<HTMLElement>(".dtg");
    const m = grid ? gridAt(grid, e.clientX, e.clientY) : null;
    if (d0.mode === "task") {
      if (ar) return moveTo(d0.id!, ymd(addDays(cur, Number(ar.dataset.nav))));
      const schoolRow = document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>(".school-row");
      if (schoolRow) {
        const a = Number(schoolRow.dataset.a);
        return blockWork(d0.id!,ymd(cur),a,Number(schoolRow.dataset.b)-a,d0.sub,false,true);
      }
      // Onto another to-do: 묶기 (that one first, as the default 대표).
      const onto = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>(".tl .task[data-task]");
      if (onto && onto.dataset.task !== d0.id && d0.sub === undefined) {
        const pos = reorderTarget(onto, e.clientY);
        if (!pos) return openMerge([onto.dataset.task!, d0.id!]);
        const group = (t: Task) => t.noDue ? 2 : t.due > ymd(cur) ? 1 : 0;
        const list = collect([...root.querySelectorAll<HTMLElement>(".tl [data-task]")].map(el => el.dataset.task!)).filter((x): x is Task => x.kind === "task");
        const moving = list.find(t => t.id === d0.id), target = list.find(t => t.id === onto.dataset.task);
        if (moving && target && [moving, target].some((t) => !group(t) && isUrgent(t, clock(), s))) return toast("급한 일은 급한 순서로 늘 위에 있어요");
        if (!moving || !target || group(moving) !== group(target)) return toast("같은 기한 그룹 안에서만 순서를 바꿀 수 있어요");
        const rows = list.filter(t => t !== moving && group(t) === group(target));
        rows.splice(rows.indexOf(target) + Number(pos === "below"), 0, moving);
        return changeRows(rows,"순서 변경", (x,i) => { if (x.kind === "task") x.manualRank = i; });
      }
      if (grid && m !== null) return blockWork(d0.id!, grid.dataset.dtg!, slotStart(grid, m), 30, d0.sub);
      return;
    }
    if (ar && d0.mode === "move") return moveTo(d0.id!, ymd(addDays(parseDay(d0.day), Number(ar.dataset.nav))));
    if (m === null) return;
    const [a, b] = dragRange(d0, m);
    if (d0.mode === "new") {
      if (adapter.recordAction) return askNewEvent(d0.day, a, b);
      return newEventDialog({ day: d0.day, a, b });
    }
    if (d0.mode === "move" && e.altKey) {
      const original = findEntry(s, d0.id!);
      if (original?.kind === "event") return copyRows([original], ymd(cur), hm(a));
    }
    if (a !== d0.a || b !== d0.b || ymd(cur) !== d0.day) retime(d0.id!, ymd(cur), { start: hm(a), end: hm(b) });
  };
  const cancelDayDrag = () => {
    if (dt?.school) barJustDragged = true;
    if (dt || cue.isConnected) stopDayDrag();
  };
  const onDayEscape = (e: KeyboardEvent) => {
    if (dt && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      stopDayDrag();
      barJustDragged = true;
    }
  };
  window.addEventListener("pointermove", onDayMove);
  window.addEventListener("pointerup", onDayUp);
  window.addEventListener("pointercancel", cancelDayDrag);
  window.addEventListener("blur", cancelDayDrag);
  window.addEventListener("keydown", onDayEscape, true);
  // To-dos (and the 우선순위 rows) are dragged with the browser's drag and drop.
  root.addEventListener("dragstart", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-task]");
    if (!t || !e.dataTransfer) return;
    e.dataTransfer.setData("text/bh-task", t.dataset.task!);
    e.dataTransfer.effectAllowed = "move";
    hideTip();
  });
  const dropZone = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.<HTMLElement>(".quad, .dctl .ar");
  // Held over ‹ ›: one more day every 0.7 s (the arrow shows 「+2」…); dropping moves it that far.
  let flip: { el: HTMLElement; n: number; timer: ReturnType<typeof setInterval> } | null = null;
  const endFlip = () => {
    if (!flip) return;
    clearInterval(flip.timer);
    flip.el.removeAttribute("data-flip");
    flip = null;
  };
  root.addEventListener("dragover", (e) => {
    const z = dropZone(e.target);
    if (!z || !e.dataTransfer?.types.includes("text/bh-task")) return;
    e.preventDefault();
    if (z.classList.contains("ar") && flip?.el !== z) {
      endFlip();
      const f = { el: z, n: 1, timer: setInterval(() => {
        f.n++;
        z.setAttribute("data-flip", `${Number(z.dataset.nav) < 0 ? "−" : "+"}${f.n}`);
      }, 700) };
      flip = f;
      z.setAttribute("data-flip", `${Number(z.dataset.nav) < 0 ? "−" : "+"}1`);
    } else if (!z.classList.contains("ar")) endFlip();
    root.querySelectorAll(".drop").forEach((x) => x !== z && x.classList.remove("drop"));
    z.classList.add("drop");
  });
  root.addEventListener("dragleave", (e) => {
    const z = dropZone(e.target);
    z?.classList.remove("drop");
    if (z && flip?.el === z) endFlip();
  });
  root.addEventListener("dragend", endFlip);
  root.addEventListener("drop", (e) => {
    const z = dropZone(e.target);
    const id = e.dataTransfer?.getData("text/bh-task");
    root.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop"));
    if (!z || !id) return;
    e.preventDefault();
    // Onto ‹ ›: the day before / after the one shown.
    if (z.classList.contains("ar")) {
      const n = flip?.el === z ? flip.n : 1;
      endFlip();
      return moveTo(id, ymd(addDays(cur, Number(z.dataset.nav) * n)));
    }
    // 우선순위: ①② = 중요(★ at least one), ③④ = 보통; ①③ = 급함 → the deadline becomes today.
    const x = findEntry(s, id);
    if (!x || x.kind !== "task") return;
    const q = z.dataset.quad;
    const before = structuredClone(x);
    if ((q === "now" || q === "imp") && !(x.star ?? 0)) x.star = 1;
    if (q === "urgent" || q === "rest") x.star = 0;
    if ((q === "now" || q === "urgent") && (x.noDue || x.due > ymd(clock()))) {
      x.due = ymd(clock());
      x.noDue = false;
      x.dueTime = x.dueTime ?? s.settings.offWork;
    }
    x.touched = true;
    record({ label: `「${x.title}」 우선순위`, run: () => {
      Object.assign(x, before);
      void act(() => undefined);
    } });
    toast(`「${x.title}」 → ${z.querySelector("h4")?.firstChild?.textContent ?? ""}`, undefined, true);
    void act(() => undefined);
  });
  // The same number lights up in the list and on the day table.
  root.addEventListener("mouseover", (e) => {
    const n = (e.target as HTMLElement).closest<HTMLElement>("[data-num]")?.dataset.num;
    root.querySelectorAll(".no.hl").forEach((x) => x.classList.remove("hl"));
    if (n) root.querySelectorAll(`.no[data-num="${n}"]`).forEach((x) => x.classList.add("hl"));
  });
  // Right click on anything with a day: 「날짜 옮기기」.
  root.addEventListener("contextmenu", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-ev]");
    if (!t || t.closest("#bhSettings")) return;
    const x0 = findEntry(s, t.dataset.ev!);
    const x = x0?.kind === "event" && x0.workFor ? findEntry(s, x0.workFor) ?? x0 : x0;
    if (!x || (x.kind !== "event" && x.kind !== "task" && x.kind !== "period")) return;
    e.preventDefault();
    picked = x.id;
    hideTip();
    ctxMenu = { id: x.id, month: parseDay(x.kind === "event" ? x.date : x.kind === "task" ? x.due : x.from) };
    renderCtx(e.clientX, e.clientY);
  });

  // Hover card (A-4): shows within 150 ms, stays inside the window, never in the way of a drag.
  let tipTimer: number | undefined;
  let tipFor = "";
  const hideTip = () => {
    window.clearTimeout(tipTimer);
    tipFor = "";
    const t = root.querySelector<HTMLElement>("#bhTip");
    if (t) t.hidden = true;
  };
  root.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-ev]");
    if (!el || dt || barDrag || el.closest("#bhPop, .rc")) return el ? undefined : hideTip();
    const id = el.dataset.ev!;
    if (id === tipFor) return;
    hideTip();
    tipFor = id;
    const mx = (e as MouseEvent).clientX;
    const my = (e as MouseEvent).clientY;
    tipTimer = window.setTimeout(() => {
      const tip = root.querySelector<HTMLElement>("#bhTip");
      const html = tipHTML(ctx(), id, theme().fd);
      if (!tip || !html || tipFor !== id || !el.isConnected || settingsOpen) return;
      const rename = "더블클릭 또는 F2로 제목 수정";
      const hint = el.matches("[data-evbox]") ? `${rename} · 끌어서 이동 · 오른쪽 끝으로 길이 조절` :
        el.matches(".tl .task[data-task]") ? `${rename} · 하루표로 끌어 작업 시간 지정 · 다른 할 일과 묶기` :
        !adapter.recordAction && el.matches(".school-event,.focus-item,.off-hour,.dta .chip,.fc [data-ev],.tb.week [data-ev]") ? rename : "";
      tip.innerHTML = html + (hint ? `<div class="drag-hint">${hint}</div>` : "");
      tip.hidden = false;
      const base = root.getBoundingClientRect();
      const w = tip.offsetWidth;
      const h = tip.offsetHeight;
      tip.style.left = `${Math.max(6, Math.min(mx - base.left + 12, base.width - w - 6))}px`;
      tip.style.top = `${my - base.top + 16 + h > base.height ? Math.max(6, my - base.top - h - 10) : my - base.top + 16}px`;
    }, 150);
  });
  root.addEventListener("mouseout", (e) => {
    const to = (e as MouseEvent).relatedTarget as HTMLElement | null;
    if (!to?.closest?.(`[data-ev="${tipFor}"]`)) hideTip();
  });
  root.addEventListener("pointerdown", hideTip);
  root.addEventListener("focusin", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === "bhFind" && findQ.trim()) renderFind();
    if (el.matches?.("[data-desk-sc]")) {
      el.classList.add("rec");
      el.value = "키를 누르세요";
    }
  });
  root.addEventListener("focusout", (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.matches?.("[data-desk-sc]")) return;
    el.classList.remove("rec");
    const k = el.dataset.deskSc as "quick" | "clipboard" | "capture" | "widget";
    if (desk) el.value = desk.settings.shortcuts[k] ? desk.pretty[k] ?? "" : "끔";
  });
  root.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  adapter.onAlarm((a) => fireAlarm(a));
  adapter.onShared?.((shared, pendingActions) => {
    takeShared(s, shared, adapter.localDrafts?.() ?? []);
    const now = clock();
    for (const a of pendingActions) applyAction(s, a, now);
    void persist().then(syncAlarms);
    render();
  });
  /**
   * A file or folder dropped on a to-do row or a box on the day table (or on the open 상세 창) goes on that entry
   * as a link (11-11 사용자: 「상세 창 말고 바로」); anywhere else into the inbox as before.
   */
  const linkTargetAt = (at?: { x: number; y: number }): string | null => {
    if (!at) return null;
    const el = (document.elementFromPoint(at.x, at.y) as HTMLElement | null);
    if (el?.closest("#bhDetail") && detailId) return detailId;
    const row = el?.closest<HTMLElement>(".tl .task[data-task], .dtg [data-evbox], .phv .prow[data-ev], .quad .mq[data-task], .fc [data-ev]");
    const id = row?.dataset.task ?? row?.dataset.evbox ?? row?.dataset.ev;
    const x = id ? findEntry(s, id) : undefined;
    if (!x || (x.kind !== "event" && x.kind !== "task")) return null;
    return x.kind === "event" && x.workFor ? x.workFor : x.id;
  };
  adapter.onFileOver?.((at) => {
    root.querySelectorAll(".droplink").forEach((r) => r.classList.remove("droplink"));
    const id = at ? linkTargetAt(at) : null;
    if (id) root.querySelectorAll(`.tl .task[data-task="${id}"], .dtg [data-evbox="${id}"], .dtg [data-ev="${id}"], .quad .mq[data-task="${id}"], .phv .prow[data-ev="${id}"]`).forEach((r) => r.classList.add("droplink"));
  });
  adapter.onFileDrop?.((paths, at) => {
    root.querySelectorAll(".droplink").forEach((r) => r.classList.remove("droplink"));
    const id = linkTargetAt(at) ?? (detailId && findEntry(s, detailId)?.kind !== "note" ? detailId : null);
    if (id) return paths.forEach((p) => addLink(id, p));
    paths.forEach((p) => void (adapter.putPath ? adapter.putPath(p, "끌어 놓기") : submitPath(p)));
  });
  adapter.onPut?.((p) => void handlePut(p));
  adapter.onAlarmAnswer?.((a, action) => void answerNative(a, action));
  // A picture pasted into the input (⌘V) goes in like a dropped file.
  root.addEventListener("copy", e => {
    if ((e.target as Element).closest?.("input,textarea,[contenteditable=true]") || window.getSelection()?.toString() || !chosen().length || adapter.recordAction) return;
    e.preventDefault();
    copySelection();
    e.clipboardData?.setData("text/plain",copied.map(x=>x.title).join("\n"));
  });
  const onPaste = (e: ClipboardEvent) => {
    if (copied.length && !(e.target as Element).closest?.("input,textarea,[contenteditable=true]") &&
        e.clipboardData?.getData("text/plain") === copied.map(x=>x.title).join("\n")) {
      e.preventDefault();
      return pasteSelection();
    }
    // Pasted words (a school notice): not the user's own, so its appointments stay 가승인.
    if ((e.target as HTMLElement).closest?.("#bhIn, #bhChatIn")) pastedText = e.clipboardData?.getData("text/plain") ?? "";
    // The Mac may hand the same picture twice in one paste (two kinds of the same file): it went in twice.
    const seen = new Set<string>();
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => !seen.has(`${f.name}|${f.size}|${f.type}`) && !!seen.add(`${f.name}|${f.size}|${f.type}`));
    if (!files.length || !(e.target as HTMLElement).closest?.("#bhIn, #bhChatIn")) return;
    e.preventDefault();
    for (const f of files) {
      void f.arrayBuffer().then((buf) => {
        const bytes = new Uint8Array(buf);
        const name = f.name && f.name !== "image.png" ? f.name : `붙여넣기-${stamp(clock()).replace(/[:T-]/g, "")}.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`;
        return adapter.putBytes ? adapter.putBytes(name, bytes, "붙여넣기") : submitFile(name, bytes);
      });
    }
  };
  root.addEventListener("paste", onPaste);
  // Mac-standard keys: ⌘, 설정 · ⌘N 입력 · ⌘F 찾기 · ⌘Z 되돌리기 · ←/→ 날짜 · T 오늘 (by key code: works with 한글 input on).
  let copied: Timed[] = [];
  function copySelection(rows = chosen()) {
    copied = structuredClone(rows);
    toast(copied.length ? `${copied.length}개 복사 · 날짜를 골라 ⌘V` : "먼저 항목을 선택하세요");
  }
  function pasteSelection() {
    if (!copied.length) return;
    const first = parseDay(dayOf(copied[0]));
    announceCopies(copied.map(x => {
      const days = Math.round((parseDay(dayOf(x)).getTime() - first.getTime()) / 86400000);
      return insertCopy(s,x,clock(),ymd(addDays(cur,days)));
    }));
  }
  function preview(x = chosen()[0]) {
    if (!x) return;
    const box = sheet("빠른 미리보기",`<article>${tipHTML(ctx(),x.id,theme().fd)}</article><footer><button type="button">편집</button></footer>`);
    box.querySelector<HTMLButtonElement>("footer button")!.onclick = () => { box.close(); compactAt = null; setDetail(x.id); };
  }
  function commands(help = false) {
    // Opening the dialog transfers focus away from the selected calendar row.
    const rows = chosen();
    const needRow = rows.length ? "" : "항목 선택 필요";
    const viewButton = (name: ViewName) => root.querySelector<HTMLButtonElement>(`[data-v="${name}"]`)?.click();
    const items: [title:string, key:string, run:()=>void, aliases?:string, disabled?:string][] = [
      ["일정 추가","N",() => newEventDialog(),"새 일정 일정 등록 일정 만들기"],
      ["할 일 추가","",() => { openDay(ymd(cur)); root.querySelector<HTMLInputElement>(".task-entry input")?.focus(); },"새 할 일 할 일 등록"],
      ["오늘로 이동","T",()=>openDay(ymd(clock()))],
      ["달력에서 찾기","⌘F",()=>root.querySelector<HTMLInputElement>("#bhFind")?.focus(),"검색 일정 찾기"],
      ["월간 보기","⌘1",()=>viewButton("month"),"월별"],
      ["주간 보기","⌘2",()=>viewButton("week"),"주별"],
      ["하루표","⌘3",()=>viewButton("day"),"일간 보기 일별"],
      [focusedDay ? "집중 모드 종료" : "하루 집중 모드","",()=>dayFocus(!focusedDay),"지금 다음 일정 집중"],
      ["기억","⌘4",()=>viewButton("memo"),"메모"],
      ["우선순위","⌘5",()=>viewButton("pri")],
      ["선택한 항목 미리보기","Space",()=>preview(rows[0]),"",needRow],
      ["선택한 항목 편집","Enter",()=>setDetail(rows[0].id),"일정 수정 알림 수정",needRow],
      ["복제","⌘D",()=>bulkAction("dup",rows),"복사본",needRow],
      ["다음 주 복제","",()=>bulkAction("week",rows),"다음 주 복사",needRow],
      ["복사","⌘C",()=>copySelection(rows),"",needRow],
      ["선택 날짜에 붙여넣기","⌘V",pasteSelection,"",copied.length ? "" : "복사 필요"],
      ["선택 항목 일괄 수정","",()=>bulkAction("edit",rows),"일괄 변경",needRow],
      ["지우기","Delete",()=>bulkAction("del",rows),"삭제",needRow],
      ["실행 취소","⌘Z",undo,"되돌리기",undoStack.length ? "" : "변경 없음"],
      ["다시 실행","⇧⌘Z",redo,"",redoStack.length ? "" : "변경 없음"],
      ["인쇄","⌘P",()=>root.querySelector<HTMLButtonElement>("[data-print]")?.click(),"출력"],
      ["대화창 열기·접기","⌘L",()=>setChat(!chatOpen),"채팅"],
      ["설정","⌘,",()=>root.querySelector<HTMLButtonElement>("[data-settings]")?.click(),"환경설정"],
      ["단축키 안내","?",()=>commands(true),"도움말"]
    ];
    if (adapter.claude) items.push(["AI 설정 및 연결 확인","",openService,"Gemini Claude DeepSeek API 키 모델"]);
    const box = sheet(help ? "단축키" : "명령 검색",`<input type="search" placeholder="명령 이름 입력" aria-label="명령 이름" autofocus><div class="command-list"></div>${help ? "<p>Shift 클릭으로 범위 선택 · Shift 드래그로 영역 선택 · Option 드래그로 일정 복제 · Esc 취소</p>" : ""}`);
    const input = box.querySelector("input")!;
    const list = box.querySelector<HTMLElement>(".command-list")!;
    function draw() {
      list.replaceChildren();
      const normalize = (v:string) => v.normalize("NFC").replace(/\s+/g,"").toLowerCase();
      const query = normalize(input.value);
      for (const [title,key,run,aliases = "",disabled] of items) {
        if (![title,key,aliases].some(value => normalize(value).includes(query))) continue;
        const button = document.createElement("button");
        button.disabled = !!disabled;
        button.innerHTML = `${title}<kbd>${disabled && !help ? disabled : key}</kbd>`;
        button.onclick = () => { box.close(); run(); };
        list.append(button);
      }
      if (!list.children.length) list.textContent = "일치하는 명령이 없어요";
    }
    input.oninput = draw;
    box.addEventListener("keydown",e => {
      if (e.isComposing) return;
      if (e.key === "Escape") { e.preventDefault(); box.close(); return; }
      const buttons = [...list.querySelectorAll<HTMLButtonElement>("button:enabled")];
      if (!buttons.length) return;
      if (e.key === "Enter" && e.target === input) {
        e.preventDefault();
        buttons[0].click();
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? i+1 : (i < 0 ? buttons.length : i)-1;
        buttons[next % buttons.length]?.focus();
      }
    });
    draw();
  }
  const onGlobalKey = (e: KeyboardEvent) => {
    // Esc closes the 상세 창 even when the keyboard is not inside the app's box (opened from the month
    // calendar the focus stays on the page; 11-02 「무슨 키를 눌러도 안 닫힘」).
    if (e.key === "Escape" && detailId && !root.contains(e.target as Node)) {
      e.preventDefault();
      return setDetail(null);
    }
    if (alarmOn || e.isComposing || guideOpen || root.querySelector("dialog[open]")) return;
    if (focusedDay && e.key === "Escape" && !settingsOpen && !root.contains(e.target as Node)) {
      if (chatOpen) return setChat(false);
      return dayFocus(false);
    }
    const t = e.target as HTMLElement;
    const typing = !!t.closest?.("input, textarea, select, [contenteditable=true]");
    const cmd = e.metaKey || e.ctrlKey;
    const go = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (!adapter.recordAction && !settingsOpen) {
      if (cmd && e.code === "KeyK") return go(() => commands());
      if (e.key === "Escape" && (selection.size || mergeSel.size)) return go(() => bulkAction("clear"));
      if (!typing && !e.altKey) {
        if (cmd && e.code === "KeyD") return go(() => bulkAction("dup"));
        if (cmd && e.code === "KeyC" && chosen().length && !window.getSelection()?.toString()) return go(copySelection);
        if (cmd && e.code === "KeyV" && copied.length) return go(pasteSelection);
        if (!cmd && e.code === "KeyN") return go(() => newEventDialog());
        if (!cmd && (e.key === "?" || (e.shiftKey && e.code === "Slash"))) return go(() => commands(true));
        if (!cmd && !t.closest?.("button,summary,[role=checkbox],a") && chosen().length) {
          if (e.code === "Space") return go(preview);
          if (e.key === "Enter" && !e.defaultPrevented && !t.closest?.("[data-ev]")) return go(() => setDetail(chosen()[0].id));
          if (e.key === "Delete" || e.key === "Backspace") return go(() => bulkAction("del"));
        }
      }
    }
    if (cmd && e.code === "Comma") return go(() => root.querySelector<HTMLButtonElement>("[data-settings]")?.click());
    if (cmd && e.shiftKey && e.code === "KeyN" && !adapter.recordAction) return go(newEventDialog);
    if (cmd && e.code === "KeyN") return go(() => root.querySelector<HTMLInputElement>("#bhIn")?.focus());
    if (cmd && e.code === "KeyF") return go(() => {
      const f = root.querySelector<HTMLInputElement>("#bhFind");
      if (f && f.offsetParent) return void (f.focus(), f.select(), renderFind());
      return adapter.openQuick ? adapter.openQuick() : root.querySelector<HTMLInputElement>("#bhIn")?.focus();
    });
    if (cmd && e.code === "KeyZ" && !typing) return go(e.shiftKey ? redo : undo);
    if (cmd && adapter.setZoom && (e.code === "Equal" || e.code === "Minus" || e.code === "NumpadAdd" || e.code === "NumpadSubtract")) return go(() => void changeSize(e.code === "Equal" || e.code === "NumpadAdd" ? 1 : -1));
    // ⌘1–5 as in the 보기 menu: 월 주 일 기억 우선순위.
    const views: Record<string, ViewName> = { Digit1: "month", Digit2: "week", Digit3: "day", Digit4: "memo", Digit5: "pri" };
    if (cmd && !e.shiftKey && !e.altKey && views[e.code]) return go(() => root.querySelector<HTMLButtonElement>(`[data-v="${views[e.code]}"]`)?.click());
    if (e.altKey && !typing && !cmd && picked && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
      const x = findEntry(s, picked);
      const k = x?.kind === "event" ? x.date : x?.kind === "task" ? x.due : x?.kind === "period" ? x.from : null;
      if (k) return go(() => moveTo(picked!, ymd(addDays(parseDay(k), e.code === "ArrowLeft" ? -1 : 1))));
    }
    if (typing || cmd || e.altKey || settingsOpen) return;
    if (e.code === "ArrowLeft" || e.code === "ArrowRight") return go(() => root.querySelector<HTMLButtonElement>(`[data-nav="${e.code === "ArrowLeft" ? -1 : 1}"]`)?.click());
    if (e.code === "KeyT") return go(() => {
      cur = parseDay(ymd(clock()));
      render();
    });
  };
  document.addEventListener("keydown", onGlobalKey);
  // Two fingers sideways on the trackpad: the previous / next day (week, month), like turning a page.
  let swipe = 0;
  let swipeAt = 0;
  root.addEventListener("wheel", (e) => {
    if (!(e.target as HTMLElement).closest?.("#bhMain") || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5 || view === "memo") return;
    const now = Date.now();
    if (now - swipeAt < 600) return;
    swipe += e.deltaX;
    if (Math.abs(swipe) < 120) return;
    const n = swipe > 0 ? 1 : -1;
    swipe = 0;
    swipeAt = now;
    root.querySelector<HTMLButtonElement>(`[data-nav="${n}"]`)?.click();
  }, { passive: true });
  root.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (el.id !== "bhFind" || e.isComposing) return;
    if (e.key === "Enter" && el.getAttribute("aria-expanded") !== "true") return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeFind(true);
      return (el as HTMLInputElement).blur();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      findSel = Math.max(0, Math.min(findDocs.length - 1, findSel + (e.key === "ArrowDown" ? 1 : -1)));
      renderFind();
      return root.querySelector<HTMLElement>(`.fr[data-fi="${findSel}"]`)?.scrollIntoView?.({ block: "nearest" });
    }
    if (e.key === "Enter" && findDocs[findSel]) {
      e.preventDefault();
      void findOpen(findDocs[findSel].id);
    }
  });
  // Mac menu bar (its key equivalents reach the page only through here).
  adapter.onMenu?.((id) => {
    if (root.querySelector("dialog[open]")) {
      if ((id === "undo" || id === "redo") && document.activeElement?.matches("input,textarea")) document.execCommand(id);
      return;
    }
    const click = (sel: string) => root.querySelector<HTMLElement>(sel)?.click();
    if (id === "settings") return click("[data-settings]");
    if (id === "new") return root.querySelector<HTMLInputElement>("#bhIn")?.focus();
    if (id === "print") return click("[data-print]");
    if (id === "month" || id === "week" || id === "day" || id === "memo" || id === "pri") return click(`[data-v="${id}"]`);
    if (id === "today") return click('[data-nav="0"]');
    if (id === "bigger" || id === "smaller" || id === "textreset") return void changeSize(id === "bigger" ? 1 : id === "smaller" ? -1 : 0);
    if (id === "chat") return setChat(!chatOpen);
    if (id === "guide") {
      guideOpen = true;
      void loadCalendars();
      return renderGuide();
    }
    if (id === "redo") {
      if (document.activeElement?.matches("input, textarea")) return void document.execCommand("redo");
      return redo();
    }
    if (id === "undo") {
      // In a text box: the box's own undo. Otherwise: the last change on the calendar.
      const active = document.activeElement as HTMLElement | null;
      if (active?.matches?.("input, textarea") && (active as HTMLInputElement).value) return void document.execCommand("undo");
      return undo();
    }
  });

  let lastWidthCompact = false;
  const onResize = () => {
    setMore(false);
    if (autoPanel && !resizing) {
      panelW = recommendedPanel();
      root.style.setProperty("--panel-w", `${panelW}px`);
    }
    if (sideOn() !== side) relayout();
    const compact = root.clientWidth < COMPACT;
    if (compact !== lastWidthCompact) {
      lastWidthCompact = compact;
      render();
    }
  };
  window.addEventListener("online", showService);
  window.addEventListener("offline", showService);
  window.addEventListener("resize", onResize);
  // The input is always open: a focused window puts the cursor there unless something else has it.
  const onFocus = () => {
    const active = document.activeElement;
    if (alarmOn) return;
    const modal = root.querySelector<HTMLDialogElement>("dialog[open]");
    if (modal) {
      if (active === modal || active === document.body) modal.querySelector<HTMLInputElement>("[autofocus]")?.focus();
      return;
    }
    if (chatOpen || (active && active !== document.body && root.contains(active))) return;
    root.querySelector<HTMLInputElement>("#bhIn")?.focus();
  };
  window.addEventListener("focus", onFocus);

  buildShell();
  root.querySelector<HTMLInputElement>("#bhIn")?.focus();
  lastWidthCompact = root.clientWidth < COMPACT;
  if (!stored) await save();
  await refreshInbox();
  syncAlarms();
  render();
  await loadCalendars().catch(() => undefined);
  if (adapter.showMissed) {
    const missed = missedAlarms(s, clock());
    if (missed.length) {
      missed.forEach((a) => markFired(s, a.key));
      await save();
      void adapter.showMissed(missed).catch(() => undefined);
    }
  }
  if ((desk as DeskStatus | null)?.settings.onboarded === false) {
    guideOpen = true;
    renderGuide();
  }

  /**
   * 날짜가 바뀌면 오늘로 (11-11 사용자: 「알아서 날짜에 맞춰서 넘어갔으면」): the day, week or month that held
   * yesterday's today moves to the new today (a day the user went to by hand elsewhere stays).
   */
  let lastToday = ymd(clock());
  const followToday = () => {
    const now = ymd(clock());
    if (now === lastToday) return false;
    const was = parseDay(lastToday);
    const held = view === "day" || view === "pri" ? ymd(cur) === lastToday
      : view === "week" ? Math.abs(addDays(cur, -mon0(cur)).getTime() - addDays(was, -mon0(was)).getTime()) < 864e5 / 2
      : view === "month" ? cur.getMonth() === was.getMonth() && cur.getFullYear() === was.getFullYear() : true;
    lastToday = now;
    if (held) cur = parseDay(now);
    return true;
  };
  // After sleep or a night with the window open: the first look at it also follows.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && followToday()) render();
  });
  // Minute tick: move the now-line, keep alarms scheduled across midnight.
  timers.push(window.setInterval(() => {
    if (followToday()) {
      render();
      syncAlarms();
    }
    const n = clock();
    const m = n.getHours() * 60 + n.getMinutes();
    if (m !== lastNowMinute) {
      lastNowMinute = m;
      if (!alarmOn && !dt && !root.querySelector(".subadd:focus, .newev, dialog.direct-event[open]") && view === "day") render();
      if (m % 30 === 0) syncAlarms();
      briefing();
    }
  }, 15_000));
  if (restoredFrom || unreadable) {
    const day = restoredFrom ? /(\d{4})-(\d{2})-(\d{2})/.exec(restoredFrom) : null;
    const text = restoredFrom
      ? `달력 파일이 깨져 있어 ${day ? `${+day[2]}/${+day[3]}` : ""} 백업으로 되살렸어요 · 그 뒤에 넣은 것은 다시 넣어 주세요(깨진 파일은 지우지 않고 옆에 둠)`
      : `달력 자료를 읽지 못했어요(${unreadable}) · 지금 화면은 비어 있고, 원래 파일을 지키려고 저장하지 않아요 · 블랙홀을 다시 열어 주세요`;
    s.chat.push({ id: newId(s, "c"), at: stamp(clock()), who: "ai", text, error: !!unreadable });
    chatOpen = true;
    if (restoredFrom) void save();
    render();
  }
  briefing();
  timers.push(window.setInterval(() => {
    void pullInbox();
    void pullPhoneActions();
  }, 5_000));
  timers.push(window.setInterval(() => void pullDrafts(), 2_000));

  return {
    state: s,
    get lastDraftMs() {
      return lastDraftMs;
    },
    submitText,
    submitFile,
    setView(v, day) {
      view = v;
      if (day) cur = parseDay(day);
      if (focusedDay) return dayFocus(false);
      render();
    },
    setTheme(t, mode) {
      s.settings.theme = t;
      if (mode) s.settings.mode = mode;
      buildShell();
    },
    fireAlarm,
    async poll() {
      await pullDrafts();
      await pullInbox();
      await pullPhoneActions();
    },
    render,
    destroy() {
      window.clearTimeout(savedTimer);
      window.clearTimeout(pendingOpen);
      cancelTitle?.();
      queuedDraw = false;
      edgeFeedback();
      window.removeEventListener("pointermove",onSweep);
      window.removeEventListener("pointerup",finishSweep);
      window.removeEventListener("pointercancel",finishSweep);
      window.removeEventListener("blur",finishSweep);
      window.removeEventListener("pointerup", releaseControl);
      window.removeEventListener("pointercancel", releaseControl);
      window.removeEventListener("blur", releaseControl);
      timers.forEach((x) => window.clearInterval(x));
      fcHost.destroy();
      printRoot.remove();
      stopBeep();
      root.removeEventListener("click", onClick);
      root.removeEventListener("keydown", onKey);
      root.removeEventListener("paste", onPaste);
      document.removeEventListener("keydown", onGlobalKey);
      window.removeEventListener("pointermove", onDayMove);
      window.removeEventListener("pointerup", onDayUp);
      window.removeEventListener("pointercancel", cancelDayDrag);
      window.removeEventListener("blur", cancelDayDrag);
      window.removeEventListener("keydown", onDayEscape, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("online", showService);
      window.removeEventListener("offline", showService);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("focus", onFocus);
      mainObserver?.disconnect();
    }
  };
}

/** 「claude-haiku-5-5」 → 「Claude Haiku 5.5」 (the id stays in the tooltip-free API config). */
export function modelName(id: string): string {
  if (id === "deepseek-flash") return "DeepSeek Flash";
  if (id === "gemini-3.5-flash-lite") return "Gemini 3.5 Flash-Lite";
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id);
  return m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : id;
}

/** KeyboardEvent.code → the key part of a Tauri shortcut (「KeyV」 → 「V」); null for modifiers. */
export function shortcutKey(code: string): string | null {
  const m = /^(?:Key([A-Z])|Digit(\d))$/.exec(code);
  if (m) return m[1] ?? m[2];
  if (/^F([1-9]|1[0-9]|20)$/.test(code) || /^(Space|Enter|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/.test(code)) return code;
  return null;
}

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * Phone: the Mac's copy replaces the calendar, plus the phone's own drafts the Mac has not
 * answered yet (its copy neither lists the job in `sources` nor has an entry for it).
 */
export function takeShared(s: CalendarState, shared: SharedCalendar, local: Entry[]): void {
  s.events = shared.events;
  s.tasks = shared.tasks;
  s.periods = shared.periods;
  s.notes = shared.notes;
  s.appliedActions = shared.appliedActions.slice();
  const known = new Set(shared.sources ?? []);
  for (const x of [...shared.events, ...shared.tasks, ...shared.periods, ...shared.notes]) if (x.srcKey) known.add(x.srcKey);
  // The Mac's answers to questions asked here: each once, under the question.
  for (const a of shared.answers ?? []) if (!s.chat.some((m) => m.id === a.id)) s.chat.push({ id: a.id, at: a.at, who: "ai", text: a.text, scope: a.scope, hits: a.hits, src: "Mac" });
  const lists = { event: s.events, task: s.tasks, period: s.periods, note: s.notes } as Record<Entry["kind"], Entry[]>;
  for (const d of local) {
    if (!d.srcKey || known.has(d.srcKey) || lists[d.kind].some((x) => x.id === d.id)) continue;
    lists[d.kind].push(d);
  }
}
