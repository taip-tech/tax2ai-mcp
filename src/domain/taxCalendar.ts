// 세무일정: 정기 신고·납부·제출 기한 달력과 .ics(캘린더 구독) 변환.
// 이 파일은 tax2.ai 웹(src/lib/taxCalendar.ts)과 MCP 서버(src/domain/taxCalendar.ts)에 같은 내용으로 둔다.
// 외부 의존성 없이 순수 함수만 쓴다. 고칠 때는 두 곳을 함께 고친다.
//
// 기한이 토·일·공휴일·근로자의 날이면 다음 영업일로 넘긴다 (국세기본법 제5조, 지방세기본법 제24조).
// 설·추석·대체공휴일·선거일은 아래 표(HOLIDAYS)에 연도별로 넣는다. 표에 없는 연도는 고정 공휴일만 반영하고 그 사실을 알린다.

export type CalendarSegment = "restaurant" | "rental" | "manufacturing" | "freelancer" | "medical" | "ecommerce" | "construction";
export type CalendarPractice = "bookkeeping" | "corporate_advisory" | "property_estate" | "audit_appeal";
export type CalendarCategory = "원천세" | "지급명세서" | "부가가치세" | "법인세" | "소득세" | "지방세" | "보유세";

const DAY = 86_400_000;

/** 매년 같은 날짜의 공휴일 (근로자의 날 포함: 세법상 기한 순연 사유) */
const FIXED_OFF = ["01-01", "03-01", "05-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25"];

/** 연도별 음력 공휴일·대체공휴일·선거일. 임시공휴일은 지정되면 추가한다. */
export const HOLIDAYS: Record<number, string[]> = {
  2026: [
    "2026-02-16", "2026-02-17", "2026-02-18", // 설 연휴
    "2026-03-02", // 삼일절 대체
    "2026-05-24", "2026-05-25", // 부처님오신날, 대체
    "2026-06-03", // 전국동시지방선거
    "2026-08-17", // 광복절 대체
    "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-28", // 추석 연휴, 대체
    "2026-10-05", // 개천절 대체
  ],
  2027: [
    "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", // 설 연휴, 대체
    "2027-05-13", // 부처님오신날
    "2027-08-16", // 광복절 대체
    "2027-09-14", "2027-09-15", "2027-09-16", // 추석 연휴
    "2027-10-04", // 개천절 대체
    "2027-10-11", // 한글날 대체
    "2027-12-27", // 성탄절 대체
  ],
};

export const holidayTableCovers = (year: number) => year in HOLIDAYS;

interface Rule {
  id: string;
  /** 1~12, 또는 매월 */
  months: number[] | "every";
  /** 날짜, 또는 말일 */
  day: number | "end";
  title: string;
  detail: string;
  basis: string;
  category: CalendarCategory;
  local?: boolean;
  /** 이 고객층·업무가 있으면 '관련 있음'으로 표시 */
  segments?: CalendarSegment[];
  practices?: CalendarPractice[];
  /** 대부분의 기장 사무소에 해당 */
  core?: boolean;
  /** 월별로 제목을 바꿀 때 */
  titleFor?: (month: number) => string | undefined;
}

const RULES: Rule[] = [
  {
    id: "withholding",
    months: "every",
    day: 10,
    title: "원천세 신고·납부",
    titleFor: (m) => (m === 1 || m === 7 ? "원천세 신고·납부 (반기납부자 포함)" : undefined),
    detail: "전월 지급분 원천징수세액 신고·납부. 1월·7월은 반기별 납부자의 직전 반기분 포함.",
    basis: "소득세법 제128조",
    category: "원천세",
    core: true,
  },
  {
    id: "withholding-local",
    months: "every",
    day: 10,
    title: "특별징수 지방소득세 납부",
    detail: "원천세와 함께 특별징수분 개인지방소득세 납부 (위택스).",
    basis: "지방세법 제103조의13",
    category: "지방세",
    local: true,
    core: true,
  },
  {
    id: "daily-worker-statement",
    months: "every",
    day: "end",
    title: "일용근로소득 지급명세서 제출",
    detail: "전월 일용근로자 지급분 지급명세서 제출.",
    basis: "소득세법 제164조",
    category: "지급명세서",
    core: true,
    segments: ["restaurant", "construction", "manufacturing"],
  },
  {
    id: "simple-statement-business",
    months: "every",
    day: "end",
    title: "간이지급명세서 제출 (사업소득·인적용역 기타소득)",
    detail: "전월 사업소득(3.3%) 등 지급분 간이지급명세서 제출. 제출 대상·주기는 개정 여부를 확인하세요.",
    basis: "소득세법 제164조의3",
    category: "지급명세서",
    core: true,
    segments: ["freelancer"],
  },
  {
    id: "simple-statement-wage",
    months: [1, 7],
    day: "end",
    title: "근로소득 간이지급명세서 제출",
    detail: "직전 반기 근로소득 간이지급명세서. 월별 제출 전환 시기는 개정 여부를 확인하세요.",
    basis: "소득세법 제164조의3",
    category: "지급명세서",
    core: true,
  },
  {
    id: "vat-2-final",
    months: [1],
    day: 25,
    title: "부가가치세 2기 확정신고·납부",
    detail: "전년 7~12월분(법인은 10~12월분) 확정신고. 간이과세자는 전년 1~12월분 신고.",
    basis: "부가가치세법 제49조, 제67조",
    category: "부가가치세",
    core: true,
  },
  {
    id: "exempt-business-report",
    months: [2],
    day: 10,
    title: "면세사업자 사업장현황신고",
    detail: "전년 면세 수입금액 등 신고 (병의원·학원·주택임대 등).",
    basis: "소득세법 제78조",
    category: "소득세",
    segments: ["medical", "rental"],
  },
  {
    id: "statement-interest-dividend-other",
    months: [2],
    day: "end",
    title: "이자·배당·기타소득 지급명세서 제출",
    detail: "전년 지급분 이자·배당·기타소득 지급명세서 제출.",
    basis: "소득세법 제164조",
    category: "지급명세서",
    core: true,
  },
  {
    id: "statement-wage-retirement",
    months: [3],
    day: 10,
    title: "근로·퇴직·사업소득 지급명세서 제출, 연말정산분 원천세 신고",
    detail: "전년 귀속 연말정산 결과 원천세 신고·납부와 근로·퇴직·사업소득 지급명세서 제출.",
    basis: "소득세법 제164조",
    category: "지급명세서",
    core: true,
  },
  {
    id: "corporate-tax",
    months: [3],
    day: "end",
    title: "법인세 신고·납부 (12월 결산법인)",
    detail: "성실신고확인 대상 법인은 4월 말일. 분납 가능 여부 확인.",
    basis: "법인세법 제60조",
    category: "법인세",
    core: true,
    practices: ["corporate_advisory"],
  },
  {
    id: "vat-1-prelim",
    months: [4],
    day: 25,
    title: "부가가치세 1기 예정신고·납부 (법인), 개인 예정고지 납부",
    detail: "1~3월분. 개인 일반과세자는 고지 납부(예정신고 선택 가능).",
    basis: "부가가치세법 제48조",
    category: "부가가치세",
    core: true,
  },
  {
    id: "corporate-tax-diligent",
    months: [4],
    day: "end",
    title: "법인세 신고 (성실신고확인 대상 12월 결산법인)",
    detail: "성실신고확인서 제출 법인의 신고기한.",
    basis: "법인세법 제60조 제2항",
    category: "법인세",
    practices: ["corporate_advisory"],
  },
  {
    id: "corporate-local-income-tax",
    months: [4],
    day: "end",
    title: "법인지방소득세 신고·납부 (12월 결산법인)",
    detail: "사업연도 종료일부터 4개월 이내.",
    basis: "지방세법 제103조의23",
    category: "지방세",
    local: true,
    core: true,
    practices: ["corporate_advisory"],
  },
  {
    id: "income-tax-final",
    months: [5],
    day: "end",
    title: "종합소득세·개인지방소득세 확정신고·납부",
    detail: "전년 귀속 종합소득·양도소득 확정신고. 성실신고확인 대상자는 6월 말일.",
    basis: "소득세법 제70조, 제110조",
    category: "소득세",
    core: true,
    segments: ["freelancer", "restaurant", "rental", "ecommerce", "medical"],
  },
  {
    id: "income-tax-diligent",
    months: [6],
    day: "end",
    title: "종합소득세 확정신고 (성실신고확인 대상자)",
    detail: "성실신고확인서 제출 사업자의 신고기한.",
    basis: "소득세법 제70조의2",
    category: "소득세",
    core: true,
    segments: ["medical", "restaurant", "rental"],
  },
  {
    id: "car-tax-1",
    months: [6],
    day: "end",
    title: "자동차세 1기분 납부",
    detail: "1~6월분 자동차세 (고지).",
    basis: "지방세법 제128조",
    category: "지방세",
    local: true,
  },
  {
    id: "vat-1-final",
    months: [7],
    day: 25,
    title: "부가가치세 1기 확정신고·납부",
    detail: "1~6월분(법인은 4~6월분) 확정신고. 간이과세자 예정부과 기간 신고 대상 여부 확인.",
    basis: "부가가치세법 제49조",
    category: "부가가치세",
    core: true,
  },
  {
    id: "resident-tax-business",
    months: [7],
    day: "end",
    title: "주민세(사업소분) 신고·납부",
    detail: "7월 1일 현재 사업소 기준 신고·납부.",
    basis: "지방세법 제83조",
    category: "지방세",
    local: true,
    core: true,
  },
  {
    id: "property-tax-1",
    months: [7],
    day: "end",
    title: "재산세 납부 (건축물·주택 1기분)",
    detail: "6월 1일 소유자 기준 고지분.",
    basis: "지방세법 제115조",
    category: "보유세",
    local: true,
    segments: ["rental"],
    practices: ["property_estate"],
  },
  {
    id: "corporate-interim",
    months: [8],
    day: "end",
    title: "법인세 중간예납 (12월 결산법인)",
    detail: "직전 사업연도 실적 또는 가결산 방식 선택.",
    basis: "법인세법 제63조",
    category: "법인세",
    core: true,
    practices: ["corporate_advisory"],
  },
  {
    id: "property-tax-2",
    months: [9],
    day: "end",
    title: "재산세 납부 (토지·주택 2기분)",
    detail: "6월 1일 소유자 기준 고지분.",
    basis: "지방세법 제115조",
    category: "보유세",
    local: true,
    segments: ["rental"],
    practices: ["property_estate"],
  },
  {
    id: "vat-2-prelim",
    months: [10],
    day: 25,
    title: "부가가치세 2기 예정신고·납부 (법인), 개인 예정고지 납부",
    detail: "7~9월분. 개인 일반과세자는 고지 납부(예정신고 선택 가능).",
    basis: "부가가치세법 제48조",
    category: "부가가치세",
    core: true,
  },
  {
    id: "income-tax-interim",
    months: [11],
    day: 30,
    title: "종합소득세 중간예납 납부",
    detail: "11월 고지분 납부. 사업 부진 시 추계액 신고 가능 여부 확인.",
    basis: "소득세법 제65조",
    category: "소득세",
    core: true,
  },
  {
    id: "comprehensive-real-estate-tax",
    months: [12],
    day: 15,
    title: "종합부동산세 납부",
    detail: "12월 1일~15일 고지·신고 납부. 합산배제·특례 신청 여부 확인.",
    basis: "종합부동산세법 제16조",
    category: "보유세",
    segments: ["rental"],
    practices: ["property_estate"],
  },
  {
    id: "car-tax-2",
    months: [12],
    day: "end",
    title: "자동차세 2기분 납부",
    detail: "7~12월분 자동차세 (고지).",
    basis: "지방세법 제128조",
    category: "지방세",
    local: true,
  },
];

export interface CalendarEvent {
  /** 같은 일정 반복을 구분하는 고유값 (규칙 id + 원래 기한) */
  uid: string;
  ruleId: string;
  /** 실제 기한 (휴일이면 다음 영업일) */
  date: string;
  /** 휴일로 미뤄졌다면 원래 기한 */
  shiftedFrom?: string;
  title: string;
  detail: string;
  basis: string;
  category: CalendarCategory;
  local: boolean;
  /** 사무소 고객층·주력 업무와 관련 있는 일정 */
  relevant: boolean;
}

export interface CalendarOptions {
  segments?: string[];
  practiceAreas?: string[];
  /** 지방세 포함 (기본 포함) */
  includeLocal?: boolean;
  /** true면 관련 일정만 (core 일정은 항상 포함) */
  onlyRelevant?: boolean;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function parseIsoDay(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) throw new RangeError(`날짜 형식은 YYYY-MM-DD 이어야 합니다: ${s}`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1) throw new RangeError(`존재하지 않는 날짜입니다: ${s}`);
  return d;
}

export function isOffDay(d: Date): boolean {
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return true;
  const s = iso(d);
  return FIXED_OFF.includes(s.slice(5)) || (HOLIDAYS[d.getUTCFullYear()] ?? []).includes(s);
}

export function nextBusinessDay(d: Date): Date {
  let cur = d;
  while (isOffDay(cur)) cur = new Date(cur.getTime() + DAY);
  return cur;
}

/** 오늘(한국 시간) YYYY-MM-DD */
export const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/** from~to(포함) 사이 기한이 오는 일정. 휴일 순연 후 날짜 기준으로 거른다. */
export function calendarEvents(from: string, to: string, opts: CalendarOptions = {}): CalendarEvent[] {
  const start = parseIsoDay(from);
  const end = parseIsoDay(to);
  if (end < start) return [];
  const segs = new Set(opts.segments ?? []);
  const prac = new Set(opts.practiceAreas ?? []);
  const out: CalendarEvent[] = [];
  // 순연으로 다음 달 초로 넘어오는 일정을 놓치지 않도록 한 달 앞부터 본다
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth(); // 0-based
  m -= 1;
  if (m < 0) {
    m = 11;
    y -= 1;
  }
  while (Date.UTC(y, m, 1) <= end.getTime()) {
    const month = m + 1;
    for (const r of RULES) {
      if (r.local && opts.includeLocal === false) continue;
      if (r.months !== "every" && !r.months.includes(month)) continue;
      const raw = r.day === "end" ? new Date(Date.UTC(y, m + 1, 0)) : new Date(Date.UTC(y, m, r.day));
      const due = nextBusinessDay(raw);
      if (due < start || due > end) continue;
      const relevant = Boolean(r.segments?.some((s) => segs.has(s)) || r.practices?.some((p) => prac.has(p)));
      if (opts.onlyRelevant && !r.core && !relevant) continue;
      out.push({
        uid: `${r.id}-${iso(raw)}`,
        ruleId: r.id,
        date: iso(due),
        shiftedFrom: due.getTime() === raw.getTime() ? undefined : iso(raw),
        title: r.titleFor?.(month) ?? r.title,
        detail: r.detail,
        basis: r.basis,
        category: r.category,
        local: Boolean(r.local),
        relevant,
      });
    }
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || Number(a.local) - Number(b.local));
}

/** 기준일부터 기한까지 남은 날 (음수면 지남) */
export function daysUntil(date: string, today: string = kstToday()): number {
  return Math.round((parseIsoDay(date).getTime() - parseIsoDay(today).getTime()) / DAY);
}

/** YYYY-MM의 첫날·말일 */
export function monthRange(ym: string): { from: string; to: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) throw new RangeError(`월 형식은 YYYY-MM 이어야 합니다: ${ym}`);
  const y = +m[1];
  const mo = +m[2] - 1;
  return { from: iso(new Date(Date.UTC(y, mo, 1))), to: iso(new Date(Date.UTC(y, mo + 1, 0))) };
}

/** 오늘 기준 n개월 뒤 말일까지 */
export function rangeFromToday(months: number, today: string = kstToday()): { from: string; to: string } {
  const t = parseIsoDay(today);
  return { from: today, to: iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + months, 0))) };
}

const WEEKDAYS = "일월화수목금토";
export function koreanDay(date: string): string {
  const d = parseIsoDay(date);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEKDAYS[d.getUTCDay()]})`;
}

// ── iCalendar (.ics) ──────────────────────────────────────

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** RFC 5545: 한 줄 75바이트 이하로 접는다 (UTF-8 글자를 자르지 않게) */
function fold(line: string): string {
  const enc = new TextEncoder();
  const parts: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    const limit = parts.length ? 74 : 75; // 이어지는 줄은 앞 공백 1바이트
    if (bytes + n > limit) {
      parts.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

const compact = (date: string) => date.replace(/-/g, "");

export function toICS(events: CalendarEvent[], opts: { calendarName?: string; url?: string; stamp?: Date } = {}): string {
  const stamp = (opts.stamp ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TAX2.AI//Tax Calendar//KO",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(opts.calendarName ?? "TAX2.AI 세무일정")}`,
    "X-WR-TIMEZONE:Asia/Seoul",
    "REFRESH-INTERVAL;VALUE=DURATION:P1D",
    "X-PUBLISHED-TTL:P1D",
  ];
  for (const e of events) {
    const next = new Date(parseIsoDay(e.date).getTime() + DAY).toISOString().slice(0, 10);
    const desc = [e.detail, `근거: ${e.basis}`, e.shiftedFrom ? `휴일로 ${e.shiftedFrom}에서 순연` : "", opts.url ? `세무일정: ${opts.url}` : ""]
      .filter(Boolean)
      .join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.uid}@tax2.ai`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(e.date)}`,
      `DTEND;VALUE=DATE:${compact(next)}`,
      `SUMMARY:${esc(`[${e.category}] ${e.title}`)}`,
      `DESCRIPTION:${esc(desc)}`,
      "TRANSP:TRANSPARENT",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${esc(e.title)} D-3`,
      "TRIGGER:-P3D",
      "END:VALARM",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
