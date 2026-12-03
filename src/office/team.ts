// 우리 사무소(팀): 사무소 공용 정보·지침과 구성원.
// - 원격(로그인)에서만 동작. 로컬(stdio)·비로그인은 '소속 없음'으로 조용히 넘어간다
// - 읽기는 사용자별 60초 캐시 (연결 안내문 주입용), 쓰기 후에는 캐시를 지운다

import type { Settings } from "../config.js";
import { currentUser, type SignedInUser } from "./caller.js";
import { MY_ROLES, mergeProfile, ProfileUnavailable, type MyRole, type OfficeProfile, type ProfileStore } from "./profile.js";
import { SupaRest, TeamError } from "./rest.js";
import { effectiveToolPrefs, type EffectiveToolPrefs } from "./toolPrefs.js";

export { TeamError };

export const OFFICE_ROLES = { owner: "대표", admin: "관리자", tax_accountant: "세무사", staff: "직원" } as const;
export type OfficeRole = keyof typeof OFFICE_ROLES;

export interface OfficeMember {
  user_id: string;
  role: OfficeRole;
  display_name?: string | null;
  title?: string | null;
  duties?: string | null;
  guidelines?: string | null;
}

export interface MyOffice {
  office: { id: string; name: string; profile: OfficeProfile; guidelines?: string | null; invite_code?: string; role_rules?: unknown };
  me: OfficeMember;
  members: OfficeMember[];
}

export const canManage = (role: OfficeRole) => role === "owner" || role === "admin";
export const roleLabel = (role: string) => OFFICE_ROLES[role as OfficeRole] ?? role;

const TTL_MS = 60_000;
const LOGIN_NEEDED =
  "로그인 정보가 없어 우리 사무소 기능을 쓸 수 없습니다. TAX2 회원 기능이므로 주소에서 ?oc= 를 뺀 https://mcp.tax2.ai/mcp 로 연결해 로그인해 주세요.";

export interface OfficeTeam {
  /** 로그인 + 저장소 설정이 있어 사무소 기능을 쓸 수 있는가 */
  readonly enabled: boolean;
  /** 소속 사무소. 소속 없음·로컬·비로그인이면 undefined */
  load(user?: SignedInUser): Promise<MyOffice | undefined>;
  join(code: string, displayName?: string): Promise<MyOffice | undefined>;
  create(name: string, displayName?: string): Promise<MyOffice | undefined>;
  saveSharedProfile(my: MyOffice, profile: OfficeProfile): Promise<void>;
  /** 연결 안내문용 지침. 실패·시간 초과면 undefined (요청을 깨뜨리지 않는다) */
  guidance(user: SignedInUser, timeoutMs?: number): Promise<string | undefined>;
  /** 도구 세부 설정 (mcp_tool_prefs). 없음·실패·시간 초과면 기본값 */
  toolPrefs(user: SignedInUser, timeoutMs?: number): Promise<EffectiveToolPrefs>;
  /** 대기 중(미사용·미만료) 개인 초대 목록. 대표·관리자만 (RLS) */
  listInvites(my: MyOffice): Promise<InviteRow[]>;
  createInvite(input: InviteInput): Promise<{ id: string; code: string; expires_at: string }>;
  deleteInvite(id: string): Promise<void>;
  /** null·undefined 항목은 그대로 둔다 */
  updateMember(userId: string, change: MemberChange): Promise<MyOffice | undefined>;
  /** 사무소 공통 지침 저장. 대표·관리자만 */
  setOfficeGuidelines(my: MyOffice, guidelines: string): Promise<MyOffice | undefined>;
  /** 역할별 특징 저장 (offices.role_rules 전체를 바꾼다). 대표·관리자만 */
  setRoleRules(my: MyOffice, rules: RoleRules): Promise<MyOffice | undefined>;
}

export type AssignableRole = Exclude<OfficeRole, "owner">;

export interface InviteRow {
  id: string;
  code: string;
  role: AssignableRole;
  display_name: string;
  title: string;
  duties: string;
  guidelines?: string;
  created_at?: string;
  expires_at: string;
  used_at?: string | null;
}

export interface InviteInput {
  displayName: string;
  role: AssignableRole;
  title?: string;
  duties?: string;
  guidelines?: string;
}

export interface MemberChange {
  displayName?: string;
  title?: string;
  duties?: string;
  guidelines?: string;
  role?: AssignableRole;
}

class RemoteOfficeTeam implements OfficeTeam {
  readonly enabled = true;
  private readonly cache = new Map<string, { at: number; value: MyOffice | undefined }>();
  private readonly prefsCache = new Map<string, { at: number; value: EffectiveToolPrefs }>();
  constructor(private readonly rest: SupaRest) {}

  private user(): SignedInUser {
    const u = currentUser();
    if (!u) throw new ProfileUnavailable(LOGIN_NEEDED);
    return u;
  }

  async load(user = currentUser()): Promise<MyOffice | undefined> {
    if (!user) return undefined;
    const hit = this.cache.get(user.userId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const value = await this.fetchOffice(user);
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(user.userId, { at: Date.now(), value });
    return value;
  }

  private async fetchOffice(user: SignedInUser): Promise<MyOffice | undefined> {
    const mine = await this.rest.get<(OfficeMember & { office_id: string })[]>(
      user,
      `office_members?select=office_id,user_id,role,display_name,title,duties,guidelines&user_id=eq.${encodeURIComponent(user.userId)}`,
    );
    const me = mine[0];
    if (!me) return undefined;
    const id = encodeURIComponent(me.office_id);
    const [offices, members] = await Promise.all([
      this.fetchOfficeRow(user, id),
      this.rest.get<OfficeMember[]>(user, `office_members?select=user_id,role,display_name,title,duties&office_id=eq.${id}&order=joined_at.asc`),
    ]);
    const o = offices[0];
    if (!o) return undefined;
    const { office_id: _drop, ...meRow } = me;
    return {
      office: {
        id: o.id,
        name: o.name,
        profile: o.profile ?? {},
        guidelines: o.guidelines,
        role_rules: o.role_rules ?? {},
        // 참여 코드는 대표·관리자에게만 보여 준다
        ...(canManage(me.role) && o.invite_code ? { invite_code: o.invite_code } : {}),
      },
      me: meRow,
      members,
    };
  }

  /** role_rules 열이 아직 없는 저장소(마이그레이션 전)에서도 사무소 정보는 읽히게 한 번 더 시도한다 */
  private async fetchOfficeRow(user: SignedInUser, id: string) {
    type Row = { id: string; name: string; profile?: OfficeProfile | null; guidelines?: string | null; invite_code?: string | null; role_rules?: unknown };
    try {
      return await this.rest.get<Row[]>(user, `offices?select=id,name,profile,guidelines,invite_code,role_rules&id=eq.${id}`);
    } catch (err) {
      if (!(err instanceof TeamError) || err.code !== "42703") throw err;
      return this.rest.get<Row[]>(user, `offices?select=id,name,profile,guidelines,invite_code&id=eq.${id}`);
    }
  }

  async join(code: string, displayName?: string): Promise<MyOffice | undefined> {
    const u = this.user();
    await this.rest.rpc(u, "join_office", { p_code: code.trim(), p_display_name: displayName?.trim() || null });
    this.cache.delete(u.userId);
    return this.load(u);
  }

  async create(name: string, displayName?: string): Promise<MyOffice | undefined> {
    const u = this.user();
    await this.rest.rpc(u, "create_office", { p_name: name.trim(), p_display_name: displayName?.trim() || null });
    this.cache.delete(u.userId);
    return this.load(u);
  }

  async saveSharedProfile(my: MyOffice, profile: OfficeProfile): Promise<void> {
    const u = this.user();
    if (!canManage(my.me.role)) throw new TeamError(SHARED_ONLY_MANAGERS);
    const rows = await this.rest.patch<unknown[]>(u, `offices?id=eq.${encodeURIComponent(my.office.id)}`, {
      profile: sharedOnly(profile),
      updated_at: new Date().toISOString(),
    });
    this.cache.delete(u.userId);
    if (Array.isArray(rows) && !rows.length) throw new TeamError(SHARED_ONLY_MANAGERS);
  }

  async guidance(user: SignedInUser, timeoutMs = 1500): Promise<string | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const my = await Promise.race([
        this.load(user),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), timeoutMs);
        }),
      ]);
      return my ? officeGuidance(my) : undefined;
    } catch (err) {
      console.error(`[office] 지침 조회 실패: ${err instanceof Error ? err.message : "unknown"}`);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async toolPrefs(user: SignedInUser, timeoutMs = 1500): Promise<EffectiveToolPrefs> {
    const hit = this.prefsCache.get(user.userId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    let timer: NodeJS.Timeout | undefined;
    try {
      const rows = await Promise.race([
        this.rest.get<{ prefs?: unknown }[]>(user, `mcp_tool_prefs?select=prefs&user_id=eq.${encodeURIComponent(user.userId)}`, timeoutMs),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), timeoutMs);
        }),
      ]);
      // 시간 초과면 기본값만 돌려주고 캐시하지 않는다 (다음 요청에서 다시 시도)
      if (!rows) return effectiveToolPrefs(undefined);
      const value = effectiveToolPrefs(rows[0]?.prefs as never);
      if (this.prefsCache.size > 2000) this.prefsCache.clear();
      this.prefsCache.set(user.userId, { at: Date.now(), value });
      return value;
    } catch (err) {
      console.error(`[office] 도구 설정 조회 실패: ${err instanceof Error ? err.message : "unknown"}`);
      return effectiveToolPrefs(undefined);
    } finally {
      clearTimeout(timer);
    }
  }

  async listInvites(my: MyOffice): Promise<InviteRow[]> {
    const u = this.user();
    const now = encodeURIComponent(new Date().toISOString());
    return this.rest.get<InviteRow[]>(
      u,
      `office_invites?select=id,code,role,display_name,title,duties,created_at,expires_at,used_at&office_id=eq.${encodeURIComponent(my.office.id)}&used_at=is.null&expires_at=gt.${now}&order=created_at.desc`,
    );
  }

  async createInvite(x: InviteInput): Promise<{ id: string; code: string; expires_at: string }> {
    const u = this.user();
    const out = await this.rest.rpc<{ id: string; code: string; expires_at: string }[] | { id: string; code: string; expires_at: string }>(u, "create_office_invite", {
      p_display_name: x.displayName.trim(),
      p_role: x.role,
      p_title: x.title?.trim() ?? "",
      p_duties: x.duties?.trim() ?? "",
      p_guidelines: x.guidelines ?? "",
    });
    this.cache.delete(u.userId);
    const row = Array.isArray(out) ? out[0] : out;
    if (!row?.code) throw new TeamError("초대 코드를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    return row;
  }

  async deleteInvite(id: string): Promise<void> {
    const u = this.user();
    await this.rest.rpc(u, "delete_office_invite", { p_id: id });
    this.cache.delete(u.userId);
  }

  async updateMember(userId: string, c: MemberChange): Promise<MyOffice | undefined> {
    const u = this.user();
    const v = (s: string | undefined) => (s === undefined ? null : s);
    await this.rest.rpc(u, "update_office_member", {
      p_user: userId,
      p_display_name: v(c.displayName?.trim()),
      p_title: v(c.title?.trim()),
      p_duties: v(c.duties?.trim()),
      p_guidelines: v(c.guidelines),
      p_role: c.role ?? null,
    });
    this.cache.delete(u.userId);
    return this.load(u);
  }

  async setOfficeGuidelines(my: MyOffice, guidelines: string): Promise<MyOffice | undefined> {
    const u = this.user();
    if (!canManage(my.me.role)) throw new TeamError(GUIDELINES_ONLY_MANAGERS);
    const rows = await this.rest.patch<unknown[]>(u, `offices?id=eq.${encodeURIComponent(my.office.id)}`, {
      guidelines,
      updated_at: new Date().toISOString(),
    });
    this.cache.delete(u.userId);
    if (Array.isArray(rows) && !rows.length) throw new TeamError(GUIDELINES_ONLY_MANAGERS);
    return this.load(u);
  }

  async setRoleRules(my: MyOffice, rules: RoleRules): Promise<MyOffice | undefined> {
    const u = this.user();
    if (!canManage(my.me.role)) throw new TeamError(ROLE_RULES_ONLY_MANAGERS);
    const rows = await this.rest.patch<unknown[]>(u, `offices?id=eq.${encodeURIComponent(my.office.id)}`, {
      role_rules: cleanRoleRules(rules),
      updated_at: new Date().toISOString(),
    });
    this.cache.delete(u.userId);
    if (Array.isArray(rows) && !rows.length) throw new TeamError(ROLE_RULES_ONLY_MANAGERS);
    return this.load(u);
  }
}

class NoOfficeTeam implements OfficeTeam {
  readonly enabled = false;
  async load() {
    return undefined;
  }
  async join(): Promise<MyOffice | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async create(): Promise<MyOffice | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async saveSharedProfile(): Promise<void> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async guidance() {
    return undefined;
  }
  async toolPrefs(): Promise<EffectiveToolPrefs> {
    return effectiveToolPrefs(undefined);
  }
  async listInvites(): Promise<InviteRow[]> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async createInvite(): Promise<{ id: string; code: string; expires_at: string }> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async deleteInvite(): Promise<void> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async updateMember(): Promise<MyOffice | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async setOfficeGuidelines(): Promise<MyOffice | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async setRoleRules(): Promise<MyOffice | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
}

export function openOfficeTeam(cfg: Settings, remote: boolean, fetcher?: typeof fetch): OfficeTeam {
  if (remote && cfg.authMode === "oauth" && cfg.supabaseUrl && cfg.supabaseAnonKey) {
    return new RemoteOfficeTeam(new SupaRest(cfg.supabaseUrl, cfg.supabaseAnonKey, fetcher));
  }
  return new NoOfficeTeam();
}

// ── 프로필 겹치기 ──────────────────────────────────────────

export const GUIDELINES_ONLY_MANAGERS = "사무소 공통 지침은 대표·관리자만 바꿀 수 있습니다. 대표·관리자에게 수정을 요청해 주세요.";
export const ROLE_RULES_ONLY_MANAGERS = "역할별 특징은 대표·관리자만 바꿀 수 있습니다. 대표·관리자에게 수정을 요청해 주세요.";
export const SHARED_ONLY_MANAGERS = "사무소 공용 정보는 대표·관리자만 바꿀 수 있습니다. 대표·관리자에게 수정을 요청해 주세요.";

/** 사무소 공용 항목만 남긴다 (내 역할은 개인 항목) */
export function sharedOnly(p: OfficeProfile | undefined): OfficeProfile {
  const { myRole: _personal, ...rest } = p ?? {};
  return rest;
}

const ROLE_TO_MY: Partial<Record<OfficeRole, MyRole>> = { owner: "owner", tax_accountant: "tax_accountant", staff: "staff" };

/** 개인 프로필 위에 사무소 공용 정보를 덮는다. 내 역할은 개인 값 → 없으면 사무소 역할 */
export function layerOfficeProfile(personal: OfficeProfile | undefined, my: MyOffice | undefined): OfficeProfile {
  if (!my) return personal ?? {};
  const shared = sharedOnly(mergeProfile({}, my.office.profile ?? {}));
  const out: OfficeProfile = { ...(personal ?? {}), ...shared };
  const role = personal?.myRole ?? ROLE_TO_MY[my.me.role];
  if (role && role in MY_ROLES) out.myRole = role;
  else delete out.myRole;
  return out;
}

/** 문서 도구용: 개인 + 사무소 공용 정보를 합친 프로필. 실패하면 빈 프로필과 안내 문구 */
export async function loadEffectiveProfile(
  store: ProfileStore,
  team: OfficeTeam,
): Promise<{ profile: OfficeProfile; office?: MyOffice; note?: string }> {
  try {
    const personal = await store.load();
    let office: MyOffice | undefined;
    try {
      office = await team.load();
    } catch (err) {
      return { profile: personal ?? {}, note: `※ 사무소 공용 정보를 불러오지 못해 개인 프로필만 썼습니다: ${err instanceof Error ? err.message : err}` };
    }
    return { profile: layerOfficeProfile(personal, office), office };
  } catch (err) {
    return { profile: {}, note: `※ 사무소 프로필을 불러오지 못했습니다: ${err instanceof Error ? err.message : err}` };
  }
}

// ── 지침 ──────────────────────────────────────────────────

const clean = (s: string | null | undefined) => (s ?? "").trim();

/** 사무소 공통 지침 < 역할 특징 < 내 지침 순으로 조립한다 (뒤의 것이 우선) */
export function officeGuidance(my: MyOffice): string {
  const me = my.me;
  const lines = [`사무소: ${my.office.name} · 내 역할: ${roleLabel(me.role)}${clean(me.title) ? ` (${clean(me.title)})` : ""}`];
  if (clean(me.duties)) lines.push(`담당 업무: ${clean(me.duties)}`);
  const rule = OFFICE_ROLES[me.role] ? effectiveRoleRules(my.office.role_rules)[me.role] : undefined;
  const roleLines = rule ? roleRuleLines(rule) : [];
  const sections = [clean(my.office.guidelines), roleLines.length, clean(me.guidelines)].filter(Boolean).length;
  if (sections > 1) lines.push("적용 순서: 사무소 공통 지침 < 역할 특징 < 내 지침 (서로 다르면 뒤의 지침을 따른다)");
  if (clean(my.office.guidelines)) lines.push("", "· 사무소 공통 지침", clean(my.office.guidelines));
  if (roleLines.length) lines.push("", `[역할 특징: ${roleLabel(me.role)}]`, ...roleLines);
  if (clean(me.guidelines)) lines.push("", "· 내 지침", clean(me.guidelines));
  return lines.join("\n");
}

// ── 역할별 특징 (offices.role_rules) ───────────────────────
// 웹 src/lib/officeTeam.ts 의 ROLE_TRAITS·DEFAULT_ROLE_RULES·cleanRoleRules·effectiveRoleRules·roleRuleLines 와 같아야 한다.
// 사무소 공통 지침 < 역할 특징 < 개인 지침 순으로 Claude 안내문에 들어간다.

export const ROLE_TRAITS = {
  review_flag: "고객에게 나갈 판단·문안에는 '담당 세무사 검토 필요'를 표시한다.",
  explain_terms: "세무 용어는 처음 나올 때 한 줄로 쉽게 풀어 쓴다.",
  step_calc: "계산은 과정을 단계별로 보여 준다.",
  hometax_path: "홈택스·위택스에서 확인할 메뉴 경로를 함께 알려 준다.",
  issues_first: "기초 설명은 줄이고 쟁점·예외·최근 개정 위주로 답한다.",
  risk_summary: "결론·리스크·결정이 필요한 점을 첫머리에 3줄로 요약한다.",
  client_draft: "고객 안내가 필요하면 바로 보낼 수 있는 문안을 함께 쓴다.",
  schedule_focus: "기한·업무 분담·고객 자료 수집 일정을 함께 정리한다.",
  no_fee: "수수료·계약 판단은 하지 않고 대표에게 넘긴다고 안내한다.",
} as const;
export type RoleTrait = keyof typeof ROLE_TRAITS;
export type RoleRule = { traits: RoleTrait[]; note: string };
export type RoleRules = Partial<Record<OfficeRole, RoleRule>>;

/** 사무소가 따로 정하지 않았을 때의 기본값 (예전 동작: 직원만 검토 표시) */
export const DEFAULT_ROLE_RULES: Record<OfficeRole, RoleRule> = {
  owner: { traits: ["risk_summary", "issues_first"], note: "" },
  admin: { traits: ["schedule_focus", "client_draft"], note: "" },
  tax_accountant: { traits: ["issues_first"], note: "" },
  staff: { traits: ["review_flag", "explain_terms", "step_calc", "hometax_path", "no_fee"], note: "" },
};

export const ROLE_NOTE_MAX = 600;

export function cleanRoleRules(input: unknown): RoleRules {
  const x = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: RoleRules = {};
  for (const role of Object.keys(OFFICE_ROLES) as OfficeRole[]) {
    const r = x[role];
    if (!r || typeof r !== "object") continue;
    const rr = r as { traits?: unknown; note?: unknown };
    const traits = Array.isArray(rr.traits) ? [...new Set(rr.traits.filter((t): t is RoleTrait => typeof t === "string" && Object.hasOwn(ROLE_TRAITS, t)))] : [];
    const note = typeof rr.note === "string" ? rr.note.trim().slice(0, ROLE_NOTE_MAX) : "";
    out[role] = { traits, note };
  }
  return out;
}

/** 저장값이 있으면 그 역할은 저장값, 없으면 기본값 */
export function effectiveRoleRules(saved: unknown): Record<OfficeRole, RoleRule> {
  const c = cleanRoleRules(saved);
  return Object.fromEntries((Object.keys(OFFICE_ROLES) as OfficeRole[]).map((r) => [r, c[r] ?? DEFAULT_ROLE_RULES[r]])) as Record<OfficeRole, RoleRule>;
}

export function roleRuleLines(rule: RoleRule): string[] {
  const lines = rule.traits.map((t) => `- ${ROLE_TRAITS[t]}`);
  for (const l of rule.note.split("\n").map((s) => s.trim()).filter(Boolean)) lines.push(l.startsWith("-") ? l : `- ${l}`);
  return lines;
}

// ── 직원 미리 등록·지침 초안 ───────────────────────────────
// 웹 src/lib/officeTeam.ts 의 GUIDE_*·draftMemberGuidelines·STAFF_PRESETS·OFFICE_RULES·inviteMessage 와 내용이 같아야 한다.

export const GUIDE_LEVELS = {
  junior: "신입 (1년 미만)",
  mid: "경력 (1~5년)",
  senior: "숙련 (5년 이상)",
} as const;
export const GUIDE_FOCUS = {
  vat: "부가세",
  withholding: "원천세·4대보험",
  income: "종합소득세",
  corporate: "법인세",
  property: "양도·상속·증여",
  audit: "세무조사·불복",
} as const;
export const GUIDE_STYLE = {
  easy: "쉬운 말로 풀어서",
  concise: "결론부터 짧게",
} as const;

export type GuideDraftInput = {
  level?: keyof typeof GUIDE_LEVELS;
  focus?: (keyof typeof GUIDE_FOCUS)[];
  segments?: string[]; // 고객층 라벨
  style?: keyof typeof GUIDE_STYLE;
  reviewRequired?: boolean;
};

/** 구성원 지침 초안 (대표가 고쳐 쓰는 출발점) */
export function draftMemberGuidelines(x: GuideDraftInput): string {
  const lines: string[] = [];
  if (x.focus?.length) lines.push(`- 주 담당: ${x.focus.map((f) => GUIDE_FOCUS[f]).join(", ")}. 이 분야 질문은 관련 조문·예규를 먼저 확인하고 답한다.`);
  if (x.segments?.length) lines.push(`- 주요 고객: ${x.segments.join(", ")}. 업종별 특례·필요 서류를 함께 짚는다.`);
  if (x.level === "junior") {
    lines.push("- 용어는 처음 나올 때 한 줄로 풀어 설명한다.");
    lines.push("- 계산은 과정을 단계별로 보여 주고, 실무 프로그램(홈택스·세무사랑 등)에서 어디를 확인하는지도 알려 준다.");
  } else if (x.level === "senior") {
    lines.push("- 기초 설명은 생략하고 쟁점·예외·최근 개정 위주로 답한다.");
  }
  if (x.style === "easy") lines.push("- 답변은 쉬운 말로, 표나 번호 목록을 활용한다.");
  if (x.style === "concise") lines.push("- 결론을 첫 줄에 쓰고 근거는 짧게 덧붙인다.");
  lines.push("- 결론마다 근거 조문과 시행일을 적고, 확인되지 않은 내용은 단정하지 않는다.");
  if (x.reviewRequired ?? x.level === "junior") lines.push("- 고객에게 나갈 판단·문안에는 '담당 세무사 검토 필요'를 표시한다.");
  return lines.join("\n");
}

/** 자주 쓰는 자리 묶음: 고르면 역할·직함·지침 초안이 한 번에 채워진다 */
export const STAFF_PRESETS = {
  new_staff: {
    label: "신입 직원",
    role: "staff",
    title: "사원",
    draft: { level: "junior", style: "easy", reviewRequired: true },
  },
  bookkeeper: {
    label: "기장 담당 직원",
    role: "staff",
    title: "주임",
    draft: { level: "mid", focus: ["vat", "withholding", "income"], style: "concise", reviewRequired: true },
  },
  senior_staff: {
    label: "사무장·실장",
    role: "admin",
    title: "사무장",
    draft: { level: "senior", style: "concise", reviewRequired: false },
  },
  tax_accountant: {
    label: "근무세무사",
    role: "tax_accountant",
    title: "세무사",
    draft: { level: "senior", focus: ["corporate", "property"], style: "concise", reviewRequired: false },
  },
} as const satisfies Record<string, { label: string; role: AssignableRole; title: string; draft: GuideDraftInput }>;
export type StaffPreset = keyof typeof STAFF_PRESETS;

export function presetGuidelines(preset: StaffPreset, segments: string[] = []): string {
  return draftMemberGuidelines({ ...(STAFF_PRESETS[preset].draft as GuideDraftInput), segments });
}

/** 사무소 공통 지침: 체크만 하면 문장이 만들어지는 규칙 목록 */
export const OFFICE_RULES = {
  privacy: "고객 실명·주민등록번호·계좌번호는 AI에 입력하지 않는다. 필요하면 '고객A'처럼 바꿔 쓴다.",
  fee: "수수료·계약 관련 문의는 직접 답하지 말고 대표세무사에게 연결한다고 안내한다.",
  citation: "결론마다 근거 조문과 시행일을 적고, 확인되지 않은 내용은 단정하지 않는다.",
  review: "고객에게 나가는 문안은 담당 세무사가 확인한 뒤 보낸다는 점을 답변 끝에 적는다.",
  formal: "고객 안내문은 격식체로 쓰고, 사무소명과 담당자 이름을 맺음말에 넣는다.",
  deadline: "고객 자료 마감일은 신고기한 10일 전으로 잡는다.",
  hometax: "홈택스·위택스에서 확인할 메뉴 경로를 함께 알려 준다.",
  latest: "최근 2년 안에 개정된 조문이면 개정 전후 적용 시기를 함께 적는다.",
} as const;
export type OfficeRule = keyof typeof OFFICE_RULES;

export const buildOfficeGuidelines = (rules: OfficeRule[]) => rules.map((r) => `- ${OFFICE_RULES[r]}`).join("\n");

/** 카톡·메일로 보낼 초대 문구 */
export function inviteMessage(x: { officeName: string; name: string; code: string; roleLabel: string; siteUrl?: string; mcpUrl?: string }): string {
  const site = x.siteUrl ?? "https://tax2.ai";
  const mcp = x.mcpUrl ?? "https://mcp.tax2.ai/mcp";
  return [
    `[${x.officeName}] TAX2 AI 비서 초대`,
    `${x.name}님(${x.roleLabel}), 아래 순서대로 한 번만 설정해 주세요.`,
    "",
    `1. ${site} 회원가입·로그인`,
    `2. 아래 링크를 열고 '참여하기'`,
    `   ${site}/mypage/office?code=${x.code}`,
    `   (참여 코드: ${x.code})`,
    `3. Claude → 설정 → 커넥터 → 사용자 지정 커넥터 추가`,
    `   주소: ${mcp} → 연결 → TAX2 로그인 → 허용`,
    "",
    "연결하면 사무소 정보와 내 담당 업무·지침이 Claude 답변에 자동으로 적용됩니다.",
    "초대 코드는 한 사람만 쓸 수 있고 30일 뒤 만료됩니다.",
  ].join("\n");
}
