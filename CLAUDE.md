# 블랙홀 Mac 인수인계 · 2026-12-22

## 시작 위치

이 문서는 Claude Code에서 이어갈 Mac 작업의 마지막 상태를 기록한다. 다음 작업은 사용자의 새 요청에 맞춰 진행한다.

- 작업 브랜치 `feature/blackhole-mac-polish2-20261027`, 구현 커밋 `101f45d`(직접 입력·교시표·AI 제공자)와 그 뒤 「일 보기·편집 창 정리」 커밋(이 문서를 함께 고친 커밋), 직전 기준 `e6680d0`. 인계 시점에는 로컬 커밋만 있다. 같은 Mac의 이 워크트리에서 시작한다. 다른 복제본에서는 먼저 해당 커밋이 있는지 확인한다.
- 먼저 `git status -sb`, `git log -3 --oneline`, `git diff --stat e6680d0..HEAD`로 위치와 변경 범위를 확인한다.
- 저장소 규칙은 [AGENTS.md](AGENTS.md)에 있다. [CODEX_HANDOFF.md](CODEX_HANDOFF.md), [CURRENT_RELEASE.md](CURRENT_RELEASE.md), [README.md](README.md), [desktop/DESIGN.md](desktop/DESIGN.md)를 읽는다. 이전 릴리스 문서의 Claude 단일 제공자 설명과 화면 구성은 이번 Mac 변경 전 기록이다.
- 설치본은 `/Applications/Blackhole.app`. 일 보기·편집 창 정리까지 반영했고 로컬 빌드와 일치함을 확인했다. 새 배포판을 발행하거나 Android를 업데이트하지 않았다.

## 화면에서 지킬 기준

가장 중요한 요구는 한 번에 읽고 판단할 정보량을 줄이는 것이다. 현재 상태와 다음 일정, 오늘 할 일이 먼저 보이도록 한다. 자주 쓰는 동작은 바로 접근할 수 있게 하고, 보조 기능은 해당 항목을 선택하거나 메뉴를 열 때 보여 준다.

- 일 보기 왼쪽 상단에서 교시, 07–18, 07–21 야근을 전환한다. 집중 모드와 학교 시간 설정은 상단 더보기에서 연다. 집중 모드는 Esc로 복귀한다.
- 교시표는 시간 모드처럼 상하가 붙은 격자다. 기본 시간표에서 45분 수업 9칸과 쉬는시간 2칸을 같은 행에 두고 점심 12칸, 방과 후 15:55–16:20은 5칸이다. 한 칸은 5분이며 사용자 지정 시간이 5분 배수가 아니면 마지막 칸만 실제 길이에 맞춘다. 퇴근과 퇴근길 시작은 16:20이다. 기존 개별 마감 시각은 유지한다.
- 칸 클릭 또는 드래그 → 제목 → Enter로 저장한다. 왼쪽 교시명으로 전체 구간을 선택한다. 같은 시간에 두 제목을 등록하면 별도 일정으로 저장하고 한 번에 실행 취소한다. 상세 설정은 필요할 때만 연다.
- 할 일은 제목과 기한 중심이다. 전체와 지금 할 것을 바로 보여 주고 나머지는 필터 메뉴에 둔다. 기한 선택과 추가 버튼은 입력 시 표시한다. 주요 일정은 중요도와 기간을 각각 선택한다.
- 편집 창은 한 줄 요약부터 보여 준다. 줄을 누르면 그 줄만 펼친다. 비어 있는 링크·파일·기다림·띠 이름은 「＋」로, 날짜 옮기기·루틴으로·복제·지우기는 ⋯로 연다. 작은 창도 같은 모양이고 「상세 편집」 단추는 없앴다.
- 색과 여백의 느낌은 그대로 두고 보이는 것만 줄인다. 회색 테마와 세로 시간표 시안은 사용자가 거절했다. 최종 느낌은 설치 앱으로 확인한다.
- 배경과 얇은 눈금으로 영역을 구분한다. 상시 강조색, 반복 설명, 굵은 테두리를 피한다. 기억 검색과 상단 찾기는 입력칸 안쪽의 각진 민트색 선을 제거하고 전체 검색창을 강조한다. 고대비 설정과 다른 컨트롤의 키보드 포커스는 유지한다.

## 코드 위치

아래 경로는 `desktop/` 기준이다.

| 영역 | 먼저 읽을 곳 |
| --- | --- |
| 직접 입력·드래그·단축키 | `src/calendar/app.ts`의 `newEventDialog`, `schoolRange`, `onDayMove`, `onDayUp`, `onKey` |
| 교시·시간표·할 일 | `src/calendar/views/today.ts`의 `schoolSlots`, `schoolTable`, `dayTable`, `taskList`, `rightStack`과 `views/focus.ts` |
| 편집 창 | `src/calendar/views/detail.ts`의 `fold`, `isOpen`, `app.ts`의 `openDetailRow`, `styles/base.css` 끝의 「상세 편집 창」 묶음 |
| 여러 날짜 확인·수정·복제 | `src/calendar/intake-check.ts`, `edit-operations.ts`, `fc.ts`, `model.ts`의 선택 필드 `manualRank`와 `intake` |
| 검색과 스타일 | `src/calendar/views/common.ts`의 `.msearch`, `glass.ts`와 `doc.ts`의 `.find`. `src/main.ts`의 CSS 로드 순서를 확인한다. 데스크톱 전용 규칙은 `src/calendar/styles/interaction.css`와 `desktop.css`에 있다. |
| AI 서비스 | `src/adapters/tauri.ts`, `src-tauri/src/desk.rs`, `find.rs`, `worker/config.rs`, `worker/provider.rs`, `worker/claude.rs` |
| 회귀 검사 | `tests/today.test.ts`, `detail-panel.test.ts`, `side-panel.test.ts`, `ux-suite.test.ts`, `scripts/layout-check.mjs` |

Claude, DeepSeek, Gemini와 기존 로컬 모드를 지원한다. `BLACKHOLE_ANALYZER`가 저장한 선택보다 우선한다. 키는 서비스별로 분리하고 실패한 요청을 다른 서비스로 재전송하지 않는다. ‘키 저장됨’과 실제 연결 성공을 구분한다. 사용자가 Claude Code에서 개발하겠다는 말은 앱의 AI 제공자를 변경하라는 의미가 아니다.

## 검증과 남은 확인

2026-12-22 구현 커밋 직전 기존 의존성을 사용해 아래 명령을 순서대로 실행했다. 깨끗한 환경에서는 먼저 `desktop/`에서 `npm ci`로 준비한다.

```sh
cd desktop
npm test
npm run build
npm run acceptance
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

- 프론트엔드 638개 통과, 유료 실연동 검사 `route-live.test.ts` 1개 건너뜀. 빌드와 acceptance 통과, Rust 143개 통과. Vite의 큰 번들 경고가 있다. 동시 부하에서 초안 표시 1초 검사 한 번 실패 후 순차 실행으로 통과했다.
- 검색창 수정 전 `LAYOUT_SCREENSHOTS=0 npm run layout` 48/48 통과. 이 검사는 가짜 데이터로 일·주·월 보기를 확인한다. `PLAYWRIGHT_CORE`와 필요 시 `CHROMIUM` 경로를 지정하고 검사 건너뜀 메시지가 없는지 확인한다. 마지막 수정 후에는 유리 밝음·어두움과 문서 테마에서 두 검색창을 별도로 검사했다.
- Mac 번들 명령은 `npm run tauri build -- --bundles app`. 실제 설치본에서 집중 모드 진입·복귀, 시간표 전환, 기억 검색어 ‘메일’ 입력 시 이중 테두리 제거를 확인했다. 두 일정 저장과 필터 선택은 가짜 자료에서도 검증했다.
- 일 보기·편집 창 정리 뒤: 프론트엔드 647개 통과(유료 검사 1개 건너뜀), 레이아웃 48/48, 빌드·acceptance·Mac 번들 통과. Rust는 고치지 않아 다시 돌리지 않았다. 편집 창 조작은 가짜 자료로만 확인했고, 설치 앱에서 편집 창 열기와 파일 고르기·날짜 옮기기·루틴으로·지우기 실행은 확인하지 않았다.
- 사용자가 지적했지만 아직 고치지 않은 것: 보기 전환 단추 모양, 기억 화면 UI 전면 수정. 지시 전에는 고치지 않는다.
- 다음 실기 점검은 할 일 필터 → 중요 → 전체 복귀, 교시 모드 복귀, Esc로 메뉴 닫기를 우선한다. 이전 Mac 조작 세션이 중간에 끊겨 필터 왕복은 설치본에서 끝까지 확인하지 못했다.
- 이번 인계에서 유료 API 실호출과 Android·Windows 설치는 검증하지 않았다. 실데이터에 테스트 일정을 만들지 않는다. 개인 기록, 실제 키, 개인 경로, 로그, 화면 캡처, 빌드 결과물은 커밋하지 않는다.
