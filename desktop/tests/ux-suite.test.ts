import { describe, expect, it } from "vitest";
import { alarmSummary, explicitAlarm, requestedDays } from "../src/calendar/intake-check";
import { captureRedo, insertCopy, place, plusWeek, restoreRow } from "../src/calendar/edit-operations";
import { emptyState, type CalEvent } from "../src/calendar/model";

const now = new Date(2026, 11, 22, 10, 40);
function sample(): CalEvent {
  return {
    id: "e0", title: "상담", source: "입력", area: "school", kind: "event",
    date: "2026-12-29", start: "12:20", end: "13:05", createdAt: "2026-12-22T09:05",
    provisional: false, srcKey: "original", reminders: ["2026-12-29T12:10"],
  };
}

describe("여러 날짜의 등록 결과 대조", () => {
  it("연말의 짧은 날짜 목록과 알람 시각을 구분한다", () => {
    const text = "1222 복도 1223 왼쪽 1224 왼쪽 1228 오른쪽 1229 오른쪽 27년 0104 오른쪽 12시 20분에 시작, 1210에 알람";
    expect(requestedDays(text, now)).toEqual(["2026-12-22","2026-12-23","2026-12-24","2026-12-28","2026-12-29","2027-01-04"]);
    expect(explicitAlarm(text)).toBe("12:10");
  });
  it("날짜별 시간 범위는 허용하며 날짜 범위는 개별 일정으로 세지 않는다", () => {
    expect(requestedDays("12월 23일, 24일, 24일 12시부터 1시",now)).toEqual(["2026-12-23","2026-12-24"]);
    expect(requestedDays("12월 23일부터 12월 28일까지", now)).toEqual([]);
    expect(requestedDays("2026-12-23, 2027-01-05, 2027-02-29",now)).toEqual(["2026-12-23","2027-01-05"]);
  });
  it("알림이 설정돼 있어도 원하는 시각과 다르면 표시한다", () => {
    expect(alarmSummary(sample(),10)).toBe("알림 12:10");
    expect(alarmSummary(sample(),5)).toContain("확인 필요");
    expect(alarmSummary(sample(),undefined,explicitAlarm("오후 1시 10분에 알림"))).toContain("13:10 확인 필요");
  });
});

describe("여러 일정의 수정과 복제", () => {
  it("다음 주로 복제할 때 알림과 길이는 유지하고 원본 참조를 분리한다", () => {
    const s = emptyState();
    const x = sample();
    s.events.push(x);
    const clone = insertCopy(s,x,now,plusWeek(x.date),"00:05");
    expect(clone.id).not.toBe(x.id);
    expect(clone.srcKey).toBeUndefined();
    expect(clone).toMatchObject({date:"2027-01-05", end:"00:50", reminders:["2027-01-04T23:55"]});
    expect(x).toEqual(sample());
  });
  it("다시 실행해도 그 사이 바뀐 다른 값이 유지된다", () => {
    const s = emptyState();
    const x = sample();
    s.events.push(x);
    place(x,"2026-12-30");
    const redo = captureRedo(s, () => restoreRow(x,sample()));
    expect(x.date).toBe("2026-12-29");
    x.title = "바뀐 제목";
    redo();
    expect(x).toMatchObject({title:"바뀐 제목", date:"2026-12-30",reminders:["2026-12-30T12:10"]});
  });
});
