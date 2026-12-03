// MCP 기능개선 요청과 사용 사례 공유. 웹 src/lib/mcpCommunity.ts 와 값·규칙이 같아야 한다 (아래 저장소 부분은 MCP 전용).

import type { Settings } from "../config.js";
import { currentUser } from "./caller.js";
import { ProfileUnavailable } from "./profile.js";
import { SupaRest } from "./rest.js";

export const FEEDBACK_KINDS = {
  feature: "기능 추가·개선",
  bug: "오류·잘못된 답",
  idea: "건의·아이디어",
  other: "기타",
} as const;
export type FeedbackKind = keyof typeof FEEDBACK_KINDS;

export const FEEDBACK_STATUS = {
  new: "접수",
  reviewing: "검토 중",
  planned: "반영 예정",
  done: "반영 완료",
  declined: "보류",
} as const;
export type FeedbackStatus = keyof typeof FEEDBACK_STATUS;

export const CASE_CATEGORIES = {
  statute: "법령·조문 조사",
  ruling: "결정례·쟁점 검토",
  calc: "계산·기한",
  client_doc: "자료요청·고객 안내",
  hiring: "채용",
  fx_realty: "환율·공시가격",
  office: "사무소 운영",
  other: "기타",
} as const;
export type CaseCategory = keyof typeof CASE_CATEGORIES;

export const CASE_STATUS = {
  pending: "검토 대기",
  approved: "공유 승인",
  rejected: "반려",
  hidden: "숨김",
} as const;
export type CaseStatus = keyof typeof CASE_STATUS;

export const COMMUNITY_LIMITS = { title: 100, body: 4000, caseSummary: 500, caseBody: 12000 } as const;

// ── 개인정보·민감정보 가리기 ─────────────────────────────
// 형식이 분명한 번호는 서버가 자동으로 가린다. 이름·상호·주소처럼 형식이 없는 정보는
// AI가 먼저 '고객A' 등으로 바꾸고, 저장 전에 사용자가 미리보기로 확인한다.

export const REDACT_RULES = [
  { key: "rrn", label: "주민·외국인등록번호", re: /\b\d{6}\s*-\s*[1-8]\d{6}\b/g, mask: "[주민번호]" },
  { key: "card", label: "카드번호", re: /\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{3,4}\b/g, mask: "[카드번호]" },
  { key: "brn", label: "사업자등록번호", re: /\b\d{3}-\d{2}-\d{5}\b/g, mask: "[사업자번호]" },
  { key: "email", label: "이메일", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, mask: "[이메일]" },
  { key: "phone", label: "전화번호", re: /(?<!\d)(?:\+82[- ]?)?0\d{1,2}[- .]?\d{3,4}[- .]?\d{4}(?!\d)/g, mask: "[전화번호]" },
  { key: "account", label: "계좌번호", re: /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,8}(?:-\d{1,6})?(?![\d-])/g, mask: "[계좌번호]" },
] as const;
export type RedactKey = (typeof REDACT_RULES)[number]["key"];

/** 형식이 분명한 개인정보를 가리고, 가린 개수를 돌려준다. 이미 가린 표시는 건드리지 않는다. */
export function redactText(input: string): { text: string; counts: Partial<Record<RedactKey, number>> } {
  let text = input;
  const counts: Partial<Record<RedactKey, number>> = {};
  for (const r of REDACT_RULES) {
    text = text.replace(r.re, (m) => {
      // 날짜(2026-11-30)·조문번호 같은 짧은 형식은 계좌로 보지 않는다
      if (r.key === "account" && /^\d{4}-\d{1,2}-\d{1,2}$/.test(m)) return m;
      counts[r.key] = (counts[r.key] ?? 0) + 1;
      return r.mask;
    });
  }
  return { text, counts };
}

export function redactionSummary(counts: Partial<Record<RedactKey, number>>): string {
  const parts = REDACT_RULES.filter((r) => counts[r.key]).map((r) => `${r.label} ${counts[r.key]}건`);
  return parts.length ? `자동으로 가린 항목: ${parts.join(", ")}` : "자동으로 가린 번호 형식 정보는 없습니다.";
}

// ── 저장소 (MCP 전용) ─────────────────────────────────────
// 사용자 토큰으로 insert. 열 단위 권한에 맞춰 허용된 열만 보낸다 (status·admin_note·user_id는 서버 기본값).

export const COMMUNITY_LOGIN_NEEDED =
  "기능개선 요청·사례 공유는 TAX2 회원 기능입니다. 주소에서 ?oc= 를 뺀 https://mcp.tax2.ai/mcp 로 연결해 TAX2 로그인 후 다시 시도해 주세요.";

export interface FeedbackInsert {
  kind: FeedbackKind;
  title: string;
  body: string;
  tool: string;
  source: "mcp";
}

export interface CaseInsert {
  title: string;
  category: CaseCategory;
  summary: string;
  body: string;
  tools: string[];
  redactions: Partial<Record<RedactKey, number>>;
  source: "mcp";
  author_label: string;
  share_ok: boolean;
}

export interface CommunityStore {
  readonly enabled: boolean;
  sendFeedback(row: FeedbackInsert): Promise<void>;
  shareCase(row: CaseInsert): Promise<void>;
}

class RemoteCommunity implements CommunityStore {
  readonly enabled = true;
  constructor(private readonly rest: SupaRest) {}
  private user() {
    const u = currentUser();
    if (!u) throw new ProfileUnavailable(COMMUNITY_LOGIN_NEEDED);
    return u;
  }
  async sendFeedback(row: FeedbackInsert): Promise<void> {
    await this.rest.post(this.user(), "mcp_feedback", row, "return=minimal");
  }
  async shareCase(row: CaseInsert): Promise<void> {
    await this.rest.post(this.user(), "mcp_cases", row, "return=minimal");
  }
}

class NoCommunity implements CommunityStore {
  readonly enabled = false;
  async sendFeedback(): Promise<void> {
    throw new ProfileUnavailable(COMMUNITY_LOGIN_NEEDED);
  }
  async shareCase(): Promise<void> {
    throw new ProfileUnavailable(COMMUNITY_LOGIN_NEEDED);
  }
}

export function openCommunity(cfg: Settings, remote: boolean, fetcher?: typeof fetch): CommunityStore {
  if (remote && cfg.authMode === "oauth" && cfg.supabaseUrl && cfg.supabaseAnonKey) {
    return new RemoteCommunity(new SupaRest(cfg.supabaseUrl, cfg.supabaseAnonKey, fetcher));
  }
  return new NoCommunity();
}
