/**
 * Everything platform-specific sits behind this interface: storage, the local worker,
 * the inbox and alarms. The desktop app passes a Tauri adapter; the phone WebView will
 * pass its own; the browser preview uses the memory adapter.
 */
import type { Proposal } from "../worker/proposal";
import type { CalendarState, Entry, SharedCalendar, UserAction } from "./model";
import type { Alarm } from "./store";

export interface RoutePart {
  kind: "put" | "ask" | "setting";
  text: string;
  question: string;
  terms: string[];
  key: string;
  value: string;
}

export interface AnalyzeInput {
  text?: string;
  file?: { name: string; bytes: Uint8Array };
  /** Dropped file path (desktop only). */
  path?: string;
  now: Date;
}

/** code "QUEUED": sent for analysis elsewhere (phone → Mac); not a failure. */
export class AnalyzeError extends Error {
  /** QUEUED: the inbox job id the upload will get on the Mac ("job-" + SHA-256 prefix). */
  constructor(readonly code: string, message: string, readonly job?: string) {
    super(message);
  }
}

/** A file in the Mac's inbox whose words are already known (a .txt, or a phone recording with
 *  the phone's own transcript): drafted at once, before the AI result for the same job. */
export interface InboxDraft {
  jobId: string;
  fileName: string;
  text: string;
  /** "text" (typed on the phone) or "voice" (phone speech recognition). */
  kind: "text" | "voice";
  /** When the phone made it (epoch ms), if known. */
  at?: number;
}

export interface InboxStatus {
  available: boolean;
  /** Drive 「블랙홀」 folder found on this machine (desktop only). */
  driveRoot?: string | null;
  testRoot?: string;
  enabled: boolean;
  root: string;
  lastScanAt: string | null;
  lastError: string | null;
  running: boolean;
}

export interface InboxResult {
  jobId: string;
  fileName: string;
  proposal: Proposal | null;
  error: string | null;
}

export interface ConnectionInfo {
  /** Short, always visible: 「로컬·미연결」. */
  label: string;
  detail: string;
}

export interface BlackholeAdapter {
  /** Source label for things typed here (데스크톱, 휴대폰). */
  readonly origin: string;
  readonly connection: ConnectionInfo;
  load(): Promise<unknown>;
  save(state: CalendarState): Promise<void>;
  analyze(input: AnalyzeInput): Promise<Proposal>;
  inboxStatus(): Promise<InboxStatus>;
  setInbox(enabled: boolean, root: string | null): Promise<InboxStatus>;
  inboxResults(): Promise<InboxResult[]>;
  /** Mac: inbox files that can be drafted right away (cheap; polled every 2 s). */
  inboxDrafts?(): Promise<InboxDraft[]>;
  /** Replace the alarm schedule. The adapter calls onFire when one is due. */
  scheduleAlarms(alarms: Alarm[]): Promise<void>;
  onAlarm(handler: (alarm: Alarm) => void): void;
  /** Start/stop the ringing sound and bring the window forward. Returns true when the adapter rings itself. */
  ring(on: boolean): Promise<boolean>;
  print(): Promise<void>;
  /** Files dropped on the window, with where (page pixels) when the platform says (11-11: on a row = a link). */
  onFileDrop?(handler: (paths: string[], at?: { x: number; y: number }) => void): void;
  /** Files dragged over the window (null = left or dropped): to light up the row they would go on. */
  onFileOver?(handler: (at: { x: number; y: number } | null) => void): void;
  /** Window glass (desktop shows through) for the current theme, where the platform has it. */
  setLook?(theme: string, mode: string): Promise<void>;

  /* Mac: quick input, clipboard, Dock, capture — everything put in arrives here. */
  onPut?(handler: (put: PutItem) => void): void;
  /** Mac: copy a file into the current inbox folder (resolves to its inbox name). */
  inboxPut?(path: string): Promise<string>;
  /** Mac: a pasted picture/file from this page, sent the same way as the quick window's. */
  putBytes?(name: string, bytes: Uint8Array, via: string): Promise<void>;
  /** Mac: a dropped file path (converted where needed: m4a → wav, heic → png). */
  putPath?(path: string, via: string): Promise<void>;
  /** Mac: these inbox jobs were drafted; `skip` need no AI. Wakes the scanner. */
  inboxDrafted?(skip: string[]): Promise<void>;
  /** Mac: secrets first — "secret" kept in the keychain only, "ask" 「비밀로 저장할까요?」, "put" go on. */
  secretIntake?(text: string, secret?: boolean): Promise<"put" | "secret" | "ask">;
  /** Mac: the menu bar (설정, 새 항목, 실행 취소, 월/주/일, 오늘, 대화 기록, 출력, 처음 쓰기 안내). */
  onMenu?(handler: (id: string) => void): void;
  /** Mac: open the quick input/search window (⌘F). */
  openQuick?(): void;
  /** Mac: write the Raycast script commands and show their folder. */
  raycastInstall?(): Promise<string>;
  /** Mac: count a call that was not made (simple sentence, rule draft final). */
  aiSkipped?(reason: string): void;
  setClaudeOptions?(budgetUsd: number, skipSimple: boolean): Promise<ClaudeStatus>;
  /** Mac: zoom the window's page (1 = 100 %), like ⌘+ in a browser. */
  setZoom?(scale: number): Promise<void>;

  /* Mac: the full-screen alarm window rings by itself (the page only keeps the calendar). */
  readonly nativeAlarms?: boolean;
  onAlarmAnswer?(handler: (alarm: Alarm, answer: "done" | "snooze" | "ok") => void): void;
  showMissed?(alarms: Alarm[]): Promise<void>;

  /* Mac: menu bar, shortcuts, login item, alarm sound, first-start guide. */
  desk?(): Promise<DeskStatus>;
  setDesk?(settings: DeskSettings): Promise<DeskStatus>;
  trySound?(sound: string): void;
  speechPermission?(): Promise<string>;
  openPrivacy?(pane: "microphone" | "speech" | "screen" | "notifications" | "accessibility"): void;
  notifyTest?(): void;

  /* 질문하면 답하기 (Mac): the local index also reads secret NAMES and Obsidian notes; fuzzy
     questions go to the AI with only the few lines found. */
  askSources?(): Promise<import("./ask").AskSources>;
  askAi?(question: string, lines: string[]): Promise<{ answer: string; ids: string[] }>;
  /** 넣기·질문·설정 나누기 (Mac, one small AI call): the words cut into parts as said. */
  routeText?(text: string): Promise<{ parts: RoutePart[] }>;
  /** 할 일 묶기: a short name for the chosen titles (Mac, one small AI call). */
  nameTasks?(titles: string[]): Promise<string>;
  /** Mac: open a link in the browser, a file or folder in its own app (11-11). */
  openTarget?(target: string): Promise<void>;
  /** Mac: choose a file or folder (Finder's chooser); null when cancelled. */
  pickFile?(folder?: boolean): Promise<string | null>;
  /** Mac: the clipboard's text (「복사한 링크 붙이기」). */
  clipboardText?(): Promise<string>;
  /** 질문 답하기 over the found `[id] …` lines: answer lines with their grounds, and whether they were enough. */
  answerAi?(question: string, lines: string[]): Promise<{ lines: import("./ask").AnswerLine[]; enough: boolean }>;
  /** Copy a secret's value (Touch ID first; the clipboard is cleared after 30 s). */
  secretCopy?(name: string): Promise<void>;
  /** Keep a 기억 also as an Obsidian note (Drive 「블랙홀/노트/기억/」). */
  writeMemo?(text: string, via: string, tags?: string[]): Promise<void>;
  /** 기억 일괄 태그: `[id] 제목 — 내용` lines → the AI's topic tags (one call, same budget). Mac only. */
  tagMemos?(lines: string[], existing: string[]): Promise<{ id: string; tags: string[] }[]>;
  /** Open an Obsidian note under Drive 「블랙홀/노트/」. */
  openNote?(path: string): Promise<void>;

  /** Mac: the selected AI service (key in the macOS keychain; the page never sees it). */
  claude?(): Promise<ClaudeStatus>;
  setClaudeKey?(key: string, provider: AiProvider): Promise<ClaudeStatus>;
  clearClaudeKey?(provider: AiProvider): Promise<ClaudeStatus>;
  checkClaude?(provider: AiProvider): Promise<string>;

  /** Mac (stage 5): Discord·Slack input into the inbox (tokens live in a file outside the repo). */
  messenger?(): Promise<MessengerStatus>;
  setMessenger?(enabled: boolean): Promise<MessengerStatus>;

  /* Mac ↔ phone sharing (optional). */
  /** Mac: write the shared copy. Resolves to a short status line. */
  publishShared?(shared: SharedCalendar): Promise<string>;
  /** Mac: actions the phone sent (read from the inbox; files are never deleted). */
  phoneActions?(): Promise<UserAction[]>;
  /** Phone: a hand-made change to send to the Mac. */
  recordAction?(action: UserAction): void;
  /** Phone (stage 5): lock-screen calendar wallpaper and hiding school titles (widget + lock screen). */
  board?(): Promise<BoardOptions>;
  setBoard?(lock: boolean, hideSchool: boolean): Promise<void>;
  /** Phone: widget·lock-screen picture brightness (-50…50) and panel opacity (0…150 %). */
  setBoardLook?(bright: number, opacity: number): Promise<void>;
  /** Phone: today's to-dos in the lock-screen notification (완료 there), and hiding their titles. */
  setLockTasks?(show: boolean, hideTitles: boolean): Promise<void>;
  /** Phone: ask the launcher to add the 블랙홀 widget to the home screen. */
  pinWidget?(): Promise<boolean>;
  /** Phone: opens the native 녹음 대기 screen (it was the first screen until 2026-10-27). */
  openRecording?(): Promise<void>;
  /** Phone (stage 4): calendars to mirror into, and the current choice. */
  googleCalendars?(): Promise<GoogleCalendars>;
  setGoogleCalendars?(enabled: boolean, provisional: string, main: string): Promise<void>;
  /** Phone: called when a newer shared copy from the Mac arrives, with the phone's
   *  changes the Mac has not applied yet (to replay on top). */
  onShared?(handler: (shared: SharedCalendar, pending: UserAction[]) => void): void;
  /** Phone: drafts made on the phone that the Mac has not answered yet (kept natively). */
  localDrafts?(): Entry[];
  /** Phone: keep drafts made in this page until the Mac's copy covers their job. */
  keepDrafts?(entries: Entry[]): void;
}

export interface BoardOptions {
  lock: boolean;
  hideSchool: boolean;
  status: string;
  bright?: number;
  opacity?: number;
  lockTasks?: boolean;
  lockHideTitles?: boolean;
}

/** Stage 4: provisional events go to `provisional`, confirmed events and periods to `main`. */
export interface GoogleCalendars {
  permission: boolean;
  enabled: boolean;
  provisional: string;
  main: string;
  status: string;
  calendars: { id: string; name: string }[];
}

export type AiProvider = "claude" | "deepseek" | "gemini";
export interface ClaudeStatus {
  savedProviders?: AiProvider[];
  analyzer: string;
  model: string;
  hasKey: boolean;
  monthRequests: number;
  monthUsd: number;
  /** Monthly limit in USD (0 = none); at the limit the AI stops and drafts stay. */
  budgetUsd?: number;
  /** 「간단한 문장은 AI 생략」 */
  skipSimple?: boolean;
  month?: {
    requests: number; usd: number; input: number; output: number; cacheRead: number; cacheWrite: number;
    skippedCache: number; skippedRule: number; skippedShort: number; skippedBudget: number;
  };
}

/** Something put in from outside the page (quick window, clipboard, Dock, capture). */
export interface PutItem {
  text?: string;
  path?: string;
  /** ⌘Enter in the quick window: a 기억 as typed (no AI). */
  memo?: string;
  /** Open this entry (search result). */
  open?: string;
  /** Check or uncheck this to-do (the desktop board). */
  toggle?: string;
  link?: { url: string; title: string; text: string };
  via: string;
}

export interface DeskSettings {
  shortcuts: { quick: string; clipboard: string; capture: string; widget?: string };
  autostart: boolean;
  alarmSound: string;
  onboarded: boolean;
  autostartOffered?: boolean;
  rightCmdTwice: boolean;
  /** The widget (small/large) on the desktop. */
  board?: boolean;
  boardSize?: "small" | "large";
  /** desktop: under other windows · top: above them · peek: desktop, ⌃⌥⌘W brings it up. */
  boardMode?: "desktop" | "top" | "peek";
  /** The main window also sits on the desktop like a widget. */
  mainWidget?: boolean;
}

export interface DeskStatus {
  settings: DeskSettings;
  autostartOn: boolean;
  pretty: { quick: string; clipboard: string; capture: string; widget?: string };
  problems: string[];
  sounds: string[];
  /** 손쉬운 사용 allowed (right ⌘ twice needs it). */
  accessibility: boolean;
  raycastDir: string;
}

export interface MessengerStatus {
  configured: boolean;
  configPath: string;
  enabled: boolean;
  lastPollAt: string | null;
  lastError: string | null;
  written: number;
}
