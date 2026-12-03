// MCP 도구 세부 설정 (mcp_tool_prefs.prefs). 웹 src/lib/toolPrefs.ts 와 모양·값이 같아야 한다 (아래 "MCP 전용" 구역 제외).
// 사용자가 대화에서 따로 말하면 그 값이 우선이고, 여기 값은 말하지 않았을 때의 기본값이다.

export const TOOL_GROUPS = {
  fx: { label: "외국환 환율", tools: ["exchange_rate"], desc: "서울외국환중개 매매기준율 조회·엑셀 원화 환산" },
  realty: { label: "부동산 공시가격", tools: ["public_price"], desc: "공동주택가격·개별공시지가·개별주택가격 (기준시가)" },
  calendar: { label: "세무일정", tools: ["tax_calendar"], desc: "월별 신고·납부 기한과 캘린더 구독" },
  hiring: { label: "채용공고", tools: ["draft_job_posting", "check_job_posting"], desc: "채용공고 작성·법률 점검" },
  intro: { label: "소개 페이지", tools: ["intro_page"], desc: "대화로 세무사 소개 페이지 만들기" },
  lesson: { label: "강의 AI비서", tools: ["read_lesson", "join_class", "submit_learning_result", "capture_upload_link"], desc: "강의 교재 읽기·반 참여·학습 제출" },
} as const;
export type ToolGroup = keyof typeof TOOL_GROUPS;

export const FX_HOLIDAY = { previous: "직전 고시일 환율 적용", none: "비워 두고 표시만" } as const;
export const FX_ROUNDING = { floor: "원 미만 절사", round: "원 미만 반올림", none: "소수 둘째 자리까지" } as const;
/** 설정 화면에서 고르기 쉬운 순서 (서울외국환중개 고시 통화 중 실무에서 자주 쓰는 것) */
export const FX_CURRENCY_CHOICES = {
  USD: "미국 달러",
  JPY: "일본 엔(100)",
  EUR: "유로",
  CNH: "위안(역외)",
  GBP: "영국 파운드",
  HKD: "홍콩 달러",
  VND: "베트남 동(100)",
  AUD: "호주 달러",
  CAD: "캐나다 달러",
  SGD: "싱가포르 달러",
  THB: "태국 바트",
  CHF: "스위스 프랑",
  TWD: "대만 달러",
  IDR: "인도네시아 루피아(100)",
  PHP: "필리핀 페소",
  MYR: "말레이시아 링깃",
} as const;
export const FX_DEFAULT_CURRENCIES = ["USD", "JPY", "EUR", "CNH", "GBP", "HKD", "VND"];

export const REALTY_BASIS = {
  notice: "평가일 현재 공시된 가격 (공시 전이면 직전 가격)",
  year: "평가일이 속한 해의 공시가격",
} as const;
export const REALTY_YEARS = { 3: "최근 3년", 5: "최근 5년", 10: "최근 10년", 0: "전체" } as const;

export const CALENDAR_MONTHS = { 1: "1개월", 2: "2개월", 3: "3개월", 6: "6개월" } as const;

export type ToolPrefs = {
  disabled?: ToolGroup[];
  fx?: {
    holiday?: keyof typeof FX_HOLIDAY;
    rounding?: keyof typeof FX_ROUNDING;
    currencies?: string[];
    notes?: boolean;
  };
  realty?: {
    basis?: keyof typeof REALTY_BASIS;
    years?: 0 | 3 | 5 | 10;
    pyeong?: boolean;
    notes?: boolean;
  };
  calendar?: {
    months?: 1 | 2 | 3 | 6;
    onlyRelevant?: boolean;
    includeLocal?: boolean;
  };
};

/** 아무 것도 저장하지 않았을 때 MCP가 쓰는 값 */
export const DEFAULT_TOOL_PREFS = {
  disabled: [] as ToolGroup[],
  fx: { holiday: "previous", rounding: "floor", currencies: FX_DEFAULT_CURRENCIES, notes: true },
  realty: { basis: "notice", years: 0, pyeong: false, notes: true },
  calendar: { months: 2, onlyRelevant: false, includeLocal: true },
} as const;

const pickKey = <T extends Record<string, unknown>>(opts: T, v: unknown): keyof T | undefined =>
  typeof v === "string" && Object.hasOwn(opts, v) ? (v as keyof T) : undefined;
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** 저장 전 정리: 모르는 키·범위 밖 값은 버린다 */
export function cleanToolPrefs(input: unknown): ToolPrefs {
  const x = obj(input);
  const out: ToolPrefs = {};

  if (Array.isArray(x.disabled)) {
    const d = [...new Set(x.disabled.filter((g): g is ToolGroup => typeof g === "string" && Object.hasOwn(TOOL_GROUPS, g)))];
    if (d.length) out.disabled = d;
  }

  const fx = obj(x.fx);
  const fxOut: NonNullable<ToolPrefs["fx"]> = {};
  const holiday = pickKey(FX_HOLIDAY, fx.holiday);
  if (holiday) fxOut.holiday = holiday;
  const rounding = pickKey(FX_ROUNDING, fx.rounding);
  if (rounding) fxOut.rounding = rounding;
  if (Array.isArray(fx.currencies)) {
    const c = [...new Set(fx.currencies.filter((v): v is string => typeof v === "string" && /^[A-Z]{3}$/.test(v)))].slice(0, 12);
    if (c.length) fxOut.currencies = c;
  }
  if (bool(fx.notes) !== undefined) fxOut.notes = bool(fx.notes);
  if (Object.keys(fxOut).length) out.fx = fxOut;

  const re = obj(x.realty);
  const reOut: NonNullable<ToolPrefs["realty"]> = {};
  const basis = pickKey(REALTY_BASIS, re.basis);
  if (basis) reOut.basis = basis;
  if (typeof re.years === "number" && [0, 3, 5, 10].includes(re.years)) reOut.years = re.years as 0 | 3 | 5 | 10;
  if (bool(re.pyeong) !== undefined) reOut.pyeong = bool(re.pyeong);
  if (bool(re.notes) !== undefined) reOut.notes = bool(re.notes);
  if (Object.keys(reOut).length) out.realty = reOut;

  const cal = obj(x.calendar);
  const calOut: NonNullable<ToolPrefs["calendar"]> = {};
  if (typeof cal.months === "number" && [1, 2, 3, 6].includes(cal.months)) calOut.months = cal.months as 1 | 2 | 3 | 6;
  if (bool(cal.onlyRelevant) !== undefined) calOut.onlyRelevant = bool(cal.onlyRelevant);
  if (bool(cal.includeLocal) !== undefined) calOut.includeLocal = bool(cal.includeLocal);
  if (Object.keys(calOut).length) out.calendar = calOut;

  return out;
}

/** 저장값 위에 기본값을 채운 실제 적용값 */
export function effectiveToolPrefs(p: ToolPrefs | null | undefined) {
  const c = cleanToolPrefs(p);
  return {
    disabled: c.disabled ?? [...DEFAULT_TOOL_PREFS.disabled],
    fx: { ...DEFAULT_TOOL_PREFS.fx, ...c.fx, currencies: c.fx?.currencies ?? [...DEFAULT_TOOL_PREFS.fx.currencies] },
    realty: { ...DEFAULT_TOOL_PREFS.realty, ...c.realty },
    calendar: { ...DEFAULT_TOOL_PREFS.calendar, ...c.calendar },
  };
}
export type EffectiveToolPrefs = ReturnType<typeof effectiveToolPrefs>;

// ── MCP 전용 ───────────────────────────────────────────────

/** 이 그룹 설정으로 꺼진 도구 이름들 */
export function disabledToolNames(p: EffectiveToolPrefs): Set<string> {
  return new Set(p.disabled.flatMap((g) => [...TOOL_GROUPS[g].tools]));
}

/** my_guidelines·안내문용 짧은 요약 */
export function toolPrefsSummary(p: EffectiveToolPrefs): string[] {
  const lines = [
    `- 환율(exchange_rate): 휴일 ${FX_HOLIDAY[p.fx.holiday]}, ${FX_ROUNDING[p.fx.rounding]}, 여러 날짜 표 기본 통화 ${p.fx.currencies.join("·")}${p.fx.notes ? "" : ", 세무 유의사항 생략"}`,
    `- 공시가격(public_price): 평가일 기준 ${REALTY_BASIS[p.realty.basis]}, 표 ${REALTY_YEARS[p.realty.years]}${p.realty.pyeong ? ", 평 환산 함께" : ""}${p.realty.notes ? "" : ", 세무 유의사항 생략"}`,
    `- 세무일정(tax_calendar): ${CALENDAR_MONTHS[p.calendar.months]}${p.calendar.onlyRelevant ? ", 사무소 관련 일정만" : ""}${p.calendar.includeLocal ? "" : ", 지방세 제외"}`,
  ];
  if (p.disabled.length) {
    lines.push(`- 꺼 둔 도구: ${p.disabled.map((g) => `${TOOL_GROUPS[g].label}(${TOOL_GROUPS[g].tools.join(", ")})`).join(" · ")}`);
  }
  return lines;
}
