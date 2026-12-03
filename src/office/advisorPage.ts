// 세무사 소개 페이지 데이터 형식 (advisor_pages.data).
// tax2.ai 웹(src/lib/advisorPage.ts)과 같은 형식·규칙을 그대로 옮긴 사본이다. 필드를 바꿀 때 두 곳을 함께 고친다.

export const THEMES = {
  classic: { label: "클래식 네이비", desc: "신뢰감 있는 짙은 남색 머리 영역" },
  minimal: { label: "미니멀 화이트", desc: "여백이 넓은 흰 바탕, 사진 중심" },
  warm: { label: "웜 베이지", desc: "부드러운 미색 바탕, 상담 친화적" },
} as const;
export type AdvisorTheme = keyof typeof THEMES;

export type TimelineItem = { period?: string; text: string };
export type ServiceItem = { title: string; desc?: string };
export type AdvisorContact = {
  phone?: string;
  email?: string;
  kakao?: string; // 카카오톡 채널 주소(https://pf.kakao.com/...) 또는 채널명
  website?: string;
  address?: string;
  hours?: string; // 상담 가능 시간
};

export type AdvisorData = {
  name?: string;
  title?: string; // 직함: 대표세무사, 세무사 등
  officeName?: string;
  headline?: string; // 한 줄 소개
  bio?: string; // 소개글
  specialties?: string[]; // 전문분야
  services?: ServiceItem[]; // 제공 업무
  career?: TimelineItem[]; // 경력
  education?: TimelineItem[]; // 학력
  certifications?: string[]; // 자격·등록
  activities?: string[]; // 강의·저서·위원 활동
  contact?: AdvisorContact;
  ctaLabel?: string; // 상담 버튼 문구
};

export const LIMITS = {
  name: 20,
  title: 20,
  officeName: 40,
  headline: 60,
  bio: 1200,
  specialty: 20,
  specialties: 8,
  list: 12,
  itemText: 120,
  period: 30,
  serviceTitle: 30,
  serviceDesc: 120,
  services: 8,
  contact: 120,
  ctaLabel: 20,
} as const;

export const SPECIALTY_SUGGESTIONS = [
  "기장·신고대리",
  "법인 컨설팅",
  "양도소득세",
  "상속·증여세",
  "가업승계",
  "세무조사 대응",
  "조세불복",
  "병의원 세무",
  "부동산임대",
  "음식점 세무",
  "온라인 판매·이커머스",
  "스타트업·벤처",
  "국제조세",
  "부가가치세",
  "4대보험·노무 연계",
];

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const RESERVED_SLUGS = new Set(["sample", "new", "edit", "admin", "api", "mypage", "login", "tax2", "help", "about"]);

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+\n/g, "\n").slice(0, max) : undefined);

function strList(v: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.map((x) => str(x, maxLen)).filter((x): x is string => Boolean(x)))].slice(0, maxItems);
  return out.length ? out : undefined;
}

function timeline(v: unknown): TimelineItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .map((x) => {
      if (typeof x === "string") return str(x, LIMITS.itemText) ? { text: str(x, LIMITS.itemText)! } : null;
      if (!x || typeof x !== "object") return null;
      const o = x as Record<string, unknown>;
      const text = str(o.text, LIMITS.itemText);
      if (!text) return null;
      const period = str(o.period, LIMITS.period);
      return period ? { period, text } : { text };
    })
    .filter((x): x is TimelineItem => Boolean(x))
    .slice(0, LIMITS.list);
  return out.length ? out : undefined;
}

function services(v: unknown): ServiceItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .map((x) => {
      if (typeof x === "string") return str(x, LIMITS.serviceTitle) ? { title: str(x, LIMITS.serviceTitle)! } : null;
      if (!x || typeof x !== "object") return null;
      const o = x as Record<string, unknown>;
      const title = str(o.title, LIMITS.serviceTitle);
      if (!title) return null;
      const desc = str(o.desc, LIMITS.serviceDesc);
      return desc ? { title, desc } : { title };
    })
    .filter((x): x is ServiceItem => Boolean(x))
    .slice(0, LIMITS.services);
  return out.length ? out : undefined;
}

const URLISH = /^(https?:\/\/)[^\s]+$/i;

function contact(v: unknown): AdvisorContact | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const out: AdvisorContact = {};
  const phone = str(o.phone, 30);
  if (phone && /^[0-9+()\-\s]{7,30}$/.test(phone)) out.phone = phone;
  const email = str(o.email, LIMITS.contact);
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) out.email = email;
  const kakao = str(o.kakao, LIMITS.contact);
  if (kakao) out.kakao = kakao;
  const website = str(o.website, LIMITS.contact);
  if (website) out.website = URLISH.test(website) ? website : `https://${website.replace(/^\/+/, "")}`;
  const address = str(o.address, LIMITS.contact);
  if (address) out.address = address;
  const hours = str(o.hours, 60);
  if (hours) out.hours = hours;
  return Object.keys(out).length ? out : undefined;
}

/** 입력 정리: 모르는 키는 버리고 길이를 자르며, 빈 값은 지운다 */
export function cleanAdvisorData(input: unknown): AdvisorData {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: AdvisorData = {
    name: str(o.name, LIMITS.name),
    title: str(o.title, LIMITS.title),
    officeName: str(o.officeName, LIMITS.officeName),
    headline: str(o.headline, LIMITS.headline),
    bio: str(o.bio, LIMITS.bio),
    specialties: strList(o.specialties, LIMITS.specialties, LIMITS.specialty),
    services: services(o.services),
    career: timeline(o.career),
    education: timeline(o.education),
    certifications: strList(o.certifications, LIMITS.list, LIMITS.itemText),
    activities: strList(o.activities, LIMITS.list, LIMITS.itemText),
    contact: contact(o.contact),
    ctaLabel: str(o.ctaLabel, LIMITS.ctaLabel),
  };
  for (const k of Object.keys(out) as (keyof AdvisorData)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** 입력 순서 (웹 단계별 입력·MCP 질문 순서) */
export const STEPS = [
  { key: "basic", label: "기본 정보", fields: ["name", "title", "officeName"] },
  { key: "photo", label: "사진", fields: [] },
  { key: "intro", label: "소개", fields: ["headline", "bio"] },
  { key: "specialties", label: "전문분야", fields: ["specialties", "services"] },
  { key: "career", label: "경력", fields: ["career"] },
  { key: "education", label: "학력·자격", fields: ["education", "certifications", "activities"] },
  { key: "contact", label: "연락처", fields: ["contact", "ctaLabel"] },
  { key: "publish", label: "디자인·공개", fields: [] },
] as const;

/** 공개 전에 꼭 있어야 하는 항목 */
export function missingForPublish(d: AdvisorData): string[] {
  const miss: string[] = [];
  if (!d.name) miss.push("이름");
  if (!d.headline) miss.push("한 줄 소개");
  if (!d.specialties?.length) miss.push("전문분야");
  if (!d.contact?.phone && !d.contact?.email && !d.contact?.kakao) miss.push("연락처(전화·이메일·카카오톡 중 하나)");
  return miss;
}

// 세무사 광고에서 문제가 될 수 있는 표현 (한국세무사회 광고 관련 규정·표시광고법 취지). 막지 않고 알려만 준다.
const RISKY: { re: RegExp; why: string }[] = [
  { re: /(최고|최상|최초|유일|1위|넘버원|No\.?\s?1)/i, why: "객관적 근거 없는 최상급·순위 표현" },
  { re: /(100\s?%|무조건|반드시|확실히)\s*(환급|절세|승소|해결|감면)?/, why: "결과를 보장하는 표현" },
  { re: /(환급|절세|감면)\s*(보장|약속)/, why: "결과를 보장하는 표현" },
  { re: /(국세청|세무서)\s*(출신|인맥|연줄)/, why: "공무원 관계를 내세워 영향력을 암시하는 표현" },
  { re: /(타\s?사무소|다른\s?세무사)보다/, why: "다른 세무사와 비교·비방하는 표현" },
  { re: /(무료|공짜)\s*(기장|신고)/, why: "보수 덤핑으로 오해될 수 있는 표현 (보수 기준 확인)" },
];

export function adCopyWarnings(d: AdvisorData): { text: string; why: string }[] {
  const texts = [
    d.headline,
    d.bio,
    ...(d.specialties ?? []),
    ...(d.services ?? []).flatMap((s) => [s.title, s.desc]),
    ...(d.activities ?? []),
    d.ctaLabel,
  ].filter((x): x is string => Boolean(x));
  const out: { text: string; why: string }[] = [];
  for (const t of texts) {
    for (const r of RISKY) {
      const m = r.re.exec(t);
      if (m) out.push({ text: m[0], why: r.why });
    }
  }
  return out.filter((w, i) => out.findIndex((x) => x.text === w.text && x.why === w.why) === i);
}

/** 이름으로 주소(slug) 후보 만들기: 영문·숫자만 남긴다. 한글 이름이면 빈 문자열. */
export function suggestSlug(base: string): string {
  return base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function slugProblem(slug: string): string | null {
  if (!SLUG_PATTERN.test(slug)) return "주소는 영문 소문자·숫자·하이픈(-) 3~40자로, 하이픈으로 시작하거나 끝날 수 없습니다.";
  if (RESERVED_SLUGS.has(slug)) return "이 주소는 쓸 수 없습니다. 다른 주소를 골라 주세요.";
  return null;
}
