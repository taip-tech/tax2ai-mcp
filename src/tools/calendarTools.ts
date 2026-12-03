// 세무일정 도구: 다가오는 신고·납부 기한 목록 (휴일 순연 반영) 또는 .ics.
// 사무소 고객층·주력 업무와 관련된 일정에 ★. 계산은 오프라인, 프로필 조회만 저장소를 쓴다.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  calendarEvents,
  daysUntil,
  holidayTableCovers,
  kstToday,
  koreanDay,
  monthRange,
  rangeFromToday,
  toICS,
  type CalendarEvent,
} from "../domain/taxCalendar.js";
import { loadEffectiveProfile } from "../office/team.js";
import { effectiveToolPrefs, type EffectiveToolPrefs } from "../office/toolPrefs.js";
import { OFFLINE, type Desks } from "./context.js";
import { guarded, text } from "./reply.js";

export function dday(n: number): string {
  if (n === 0) return "D-day";
  return n > 0 ? `D-${n}` : `D+${-n}(지남)`;
}

/** 캘린더 구독 주소. seg·prac는 쉼표 목록, local=0이면 지방세 제외 (웹 /tax-calendar.ics와 맞춘다) */
export function subscribeUrl(brandUrl: string, segments: string[], practices: string[], includeLocal: boolean): string {
  const q: string[] = [];
  if (segments.length) q.push(`seg=${segments.map(encodeURIComponent).join(",")}`);
  if (practices.length) q.push(`prac=${practices.map(encodeURIComponent).join(",")}`);
  if (!includeLocal) q.push("local=0");
  return `${brandUrl.replace(/\/+$/, "")}/tax-calendar.ics${q.length ? `?${q.join("&")}` : ""}`;
}

export function renderCalendar(events: CalendarEvent[], today: string, from: string, to: string): string {
  const lines: string[] = [];
  let month = "";
  for (const e of events) {
    const ym = e.date.slice(0, 7);
    if (ym !== month) {
      month = ym;
      lines.push("", `■ ${+ym.slice(0, 4)}년 ${+ym.slice(5)}월`);
    }
    const shifted = e.shiftedFrom ? ` (휴일로 ${koreanDay(e.shiftedFrom)}에서 순연)` : "";
    lines.push(`${e.relevant ? "★ " : "- "}${koreanDay(e.date)} ${dday(daysUntil(e.date, today))} [${e.category}] ${e.title}${shifted} — ${e.basis}`);
  }
  const years = new Set<number>();
  for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) years.add(y);
  const uncovered = [...years].filter((y) => !holidayTableCovers(y));
  if (uncovered.length) lines.push("", `※ ${uncovered.join("·")}년은 설·추석 등 음력 공휴일이 반영되지 않아, 그 휴일에 걸린 기한은 순연이 빠졌을 수 있습니다.`);
  return lines.join("\n").trim();
}

export function registerCalendarTools(server: McpServer, d: Desks, prefs: EffectiveToolPrefs = effectiveToolPrefs(undefined)): void {
  server.registerTool(
    "tax_calendar",
    {
      title: "세무일정",
      description:
        "다가오는 세무 신고·납부 기한(원천세·부가세·법인세·소득세·지급명세서·지방세·보유세)을 월별로 보여 줍니다. 주말·공휴일이면 다음 영업일로 순연해 D-day를 붙이고, 사무소 프로필의 고객층·주력 업무와 관련된 일정에는 ★를 붙입니다. month(YYYY-MM)로 특정 달, months로 오늘부터 n개월을 봅니다. format=ics면 캘린더 파일(.ics) 본문을 돌려줍니다. 사용자의 AI에 캘린더 연결(예: Google Calendar)이 있으면 결과 일정을 직접 등록해 줄 수 있습니다.",
      inputSchema: {
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional()
          .describe("특정 달만 (예: 2027-01). 주면 months는 무시"),
        months: z.number().int().min(1).max(12).optional().describe("오늘(한국 시간)부터 몇 개월. 빼면 사용자 설정 (기본 2: 이번 달·다음 달)"),
        onlyRelevant: z.boolean().optional().describe("true면 사무소 고객층·주력 업무 관련 일정과 공통 핵심 일정만. 빼면 사용자 설정 (기본 false)"),
        includeLocal: z.boolean().optional().describe("지방세 일정 포함. 빼면 사용자 설정 (기본 포함)"),
        format: z.enum(["list", "ics"]).default("list"),
      },
      annotations: OFFLINE,
    },
    guarded(async ({ month, months: monthsArg, onlyRelevant: onlyArg, includeLocal: localArg, format }) => {
      const months = monthsArg ?? prefs.calendar.months;
      const onlyRelevant = onlyArg ?? prefs.calendar.onlyRelevant;
      const includeLocal = localArg ?? prefs.calendar.includeLocal;
      const today = kstToday();
      const { from, to } = month ? monthRange(month) : rangeFromToday(months, today);
      // 프로필은 있으면 쓰고, 없거나 실패하면 조용히 넘어간다
      const { profile } = await loadEffectiveProfile(d.profiles, d.team);
      const segments = profile.clientSegments ?? [];
      const practices = profile.practiceAreas ?? [];
      const events = calendarEvents(from, to, { segments, practiceAreas: practices, includeLocal, onlyRelevant });
      const sub = subscribeUrl(d.cfg.brandUrl, segments, practices, includeLocal);
      if (format === "ics") return text(toICS(events, { url: sub }));

      const tailored = segments.length || practices.length;
      const lines = [
        `■ 세무일정 ${koreanDay(from)} ~ ${koreanDay(to)} (오늘 ${koreanDay(today)}, 한국 시간)`,
        tailored ? "★ = 사무소 고객층·주력 업무 관련 일정" : "※ 사무소 프로필에 고객층·주력 업무를 등록(office_profile)하면 관련 일정에 ★가 붙습니다.",
        "",
        events.length ? renderCalendar(events, today, from, to) : "이 기간에 해당하는 일정이 없습니다.",
        "",
        `캘린더 구독(자동 갱신): ${sub}`,
        "사용자의 AI에 캘린더 연결(예: Google Calendar)이 있으면 위 일정을 그 캘린더에 직접 등록할 수 있습니다. 구독 주소를 캘린더 앱의 'URL로 추가'에 넣어도 됩니다.",
        "※ 기한은 법정 원칙 기준입니다. 개별 연장·특례·예정고지 여부는 따로 확인하세요.",
      ];
      return text(lines.join("\n"));
    }, "국세기본법·각 세법의 신고·납부기한 규정"),
  );
}
