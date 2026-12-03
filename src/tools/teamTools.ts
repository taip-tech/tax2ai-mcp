// 우리 사무소(팀) 도구: 사무소 보기·참여·만들기, 직원 미리 등록(초대)·구성원 수정·공통 지침, 내 업무 지침.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { currentUser } from "../office/caller.js";
import { CLIENT_SEGMENTS, ProfileUnavailable } from "../office/profile.js";
import {
  buildOfficeGuidelines,
  canManage,
  cleanRoleRules,
  effectiveRoleRules,
  GUIDELINES_ONLY_MANAGERS,
  inviteMessage,
  OFFICE_RULES,
  officeGuidance,
  presetGuidelines,
  OFFICE_ROLES,
  ROLE_NOTE_MAX,
  ROLE_RULES_ONLY_MANAGERS,
  ROLE_TRAITS,
  roleLabel,
  roleRuleLines,
  STAFF_PRESETS,
  TeamError,
  type AssignableRole,
  type InviteRow,
  type MemberChange,
  type MyOffice,
  type OfficeMember,
  type OfficeRole,
  type OfficeRule,
  type RoleTrait,
  type StaffPreset,
} from "../office/team.js";
import { effectiveToolPrefs, toolPrefsSummary, type EffectiveToolPrefs } from "../office/toolPrefs.js";
import { OFFLINE, type Desks } from "./context.js";
import { guarded, text } from "./reply.js";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);


const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();
const codeKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const kstDate = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t + 9 * 3600_000).toISOString().slice(0, 10);
};

/** 표시 이름으로 구성원 찾기: 정확히 → 이름+직함('김주임') → 부분 일치 */
export function findMembers(members: OfficeMember[], query: string): OfficeMember[] {
  const q = squash(query).replace(/(님|씨)$/, "");
  if (!q) return [];
  const name = (m: OfficeMember) => squash(m.display_name ?? "");
  const exact = members.filter((m) => name(m) === q);
  if (exact.length) return exact;
  const withTitle = members.filter((m) => name(m) && squash(`${m.display_name ?? ""}${m.title ?? ""}`) === q);
  if (withTitle.length) return withTitle;
  // '김주임' → 성 '김' + 직함 '주임'
  const surnameTitle = members.filter((m) => {
    const n = name(m);
    const t = squash(m.title ?? "");
    return n && t && q === `${n[0]}${t}`;
  });
  if (surnameTitle.length) return surnameTitle;
  if (q.length < 2) return [];
  return members.filter((m) => {
    const n = name(m);
    return n.length >= 2 && (n.includes(q) || q.includes(n));
  });
}

const memberLine = (m: OfficeMember) => `${m.display_name || "(이름 없음)"} · ${roleLabel(m.role)}${m.title ? ` (${m.title})` : ""}${m.duties ? ` — 담당: ${m.duties}` : ""}`;
const inviteLine = (i: InviteRow) =>
  `${i.display_name || "(이름 없음)"} · ${roleLabel(i.role)}${i.title ? ` (${i.title})` : ""}${i.duties ? ` — 담당: ${i.duties}` : ""} · 코드 ${i.code} · ${kstDate(i.expires_at)}까지`;

function presetChoices(): string {
  return Object.entries(STAFF_PRESETS)
    .map(([k, p]) => `- ${k}: ${p.label} (역할 ${roleLabel(p.role)}, 직함 ${p.title})`)
    .join("\n");
}

/** 사무소 고객층 라벨 (지침 초안용) */
const segmentLabels = (my: MyOffice) =>
  (my.office.profile.clientSegments ?? []).flatMap((s) => (CLIENT_SEGMENTS[s] ? [CLIENT_SEGMENTS[s] as string] : []));

/** 줄 단위로 겹치지 않게 덧붙인다 */
export function appendGuidelines(current: string, add: string): string {
  const have = new Set(current.split("\n").map((l) => l.trim()).filter(Boolean));
  const fresh = add.split("\n").filter((l) => l.trim() && !have.has(l.trim()));
  return [current.trimEnd(), ...fresh].filter(Boolean).join("\n");
}

export function describeTeam(my: MyOffice, web: string): string {
  const me = my.me;
  const lines = [
    `■ 우리 사무소: ${my.office.name}`,
    `- 내 역할: ${roleLabel(me.role)}${me.title ? ` · ${me.title}` : ""}${me.duties ? ` · 담당: ${me.duties}` : ""}`,
    "",
    `■ 구성원 ${my.members.length}명`,
    ...my.members.map(
      (m) =>
        `- ${m.display_name || "(이름 없음)"} · ${roleLabel(m.role)}${m.title ? ` (${m.title})` : ""}${m.duties ? ` — 담당: ${m.duties}` : ""}${m.user_id === me.user_id ? " ← 나" : ""}`,
    ),
    "",
    "■ 사무소 공통 지침",
    my.office.guidelines?.trim() ? clip(my.office.guidelines.trim(), 400) : "(등록된 지침 없음)",
  ];
  if (canManage(me.role) && my.office.invite_code) {
    lines.push(
      "",
      `■ 참여 코드: ${my.office.invite_code}`,
      "직원은 MCP에서 office_team(action=join, code=...) 또는 tax2.ai 마이페이지 > 우리 사무소에서 참여",
    );
  }
  lines.push("", `구성원 역할·지침 관리: ${web}`);
  return lines.join("\n");
}

function officeFailure(err: unknown): CallToolResult | undefined {
  if (err instanceof ProfileUnavailable) return text(`[PROFILE_UNAVAILABLE] ${err.message}`);
  if (err instanceof TeamError) return text(`[OFFICE_ERROR] ${err.message}`);
  return undefined;
}

export function registerTeamTools(server: McpServer, d: Desks, prefs: EffectiveToolPrefs = effectiveToolPrefs(undefined)): void {
  const web = `${d.cfg.brandUrl.replace(/\/+$/, "")}/mypage/office`;
  const noOffice = [
    "소속된 사무소가 없습니다.",
    "- 대표: office_team(action=create, name=사무소명)으로 사무소를 만들고, 받은 참여 코드를 직원에게 알려 주세요.",
    "- 직원: 대표·관리자에게 받은 참여 코드로 office_team(action=join, code=...)",
    `- 웹: ${web}`,
  ].join("\n");

  const site = d.cfg.brandUrl.replace(/\/+$/, "");
  const toolsWeb = `${web}#tools`;
  const notAllowed = (what: string) => text(`[NOT_ALLOWED] ${what}은(는) 대표·관리자만 할 수 있습니다. 대표·관리자에게 요청하시거나, 웹(${web})에서 권한을 확인해 주세요.`);

  async function requireOffice(): Promise<MyOffice | CallToolResult> {
    if (!d.team.enabled || !currentUser()) {
      return text("[PROFILE_UNAVAILABLE] 우리 사무소 기능은 TAX2 로그인 연결(https://mcp.tax2.ai/mcp)에서만 쓸 수 있습니다.");
    }
    const my = await d.team.load();
    return my ?? text(noOffice);
  }
  const isReply = (x: MyOffice | CallToolResult): x is CallToolResult => "content" in x;

  type Args = {
    action: "view" | "join" | "create" | "invite" | "invites" | "cancel_invite" | "update_member" | "set_office_guidelines" | "set_role_rules";
    code?: string;
    name?: string;
    displayName?: string;
    member?: string;
    role?: OfficeRole;
    preset?: StaffPreset;
    title?: string;
    duties?: string;
    guidelines?: string;
    rules?: OfficeRule[];
    mode?: "replace" | "append" | "add" | "remove";
    traits?: RoleTrait[];
    note?: string;
    reset?: boolean;
  };

  async function invite(my: MyOffice, a: Args): Promise<CallToolResult> {
    if (!canManage(my.me.role)) return notAllowed("직원 미리 등록(초대)");
    const name = a.name?.trim();
    if (!name) {
      return text("[NEEDS_INPUT] 미리 등록할 직원의 이름을 알려 주세요 (인자 `name`, 예: 김주임). 사용자에게 물은 뒤 같은 인자에 name을 넣어 다시 호출하세요.");
    }
    if (!a.role && !a.preset) {
      return text(
        [
          `[NEEDS_INPUT] ${name}님을 어떤 자리로 등록할까요? 인자 \`preset\`으로 하나를 고르세요 (역할·직함·지침 초안이 한 번에 채워집니다):`,
          presetChoices(),
          "직접 정하려면 preset 대신 role(admin=관리자, tax_accountant=세무사, staff=직원)과 title·duties·guidelines를 넣으세요.",
          "사용자에게 선택지로 보여 주고 고른 값으로 같은 인자에 넣어 다시 호출하세요.",
        ].join("\n"),
      );
    }
    const p = a.preset ? STAFF_PRESETS[a.preset] : undefined;
    if (a.role === "owner") return text("[BAD_INPUT] 대표 자리는 초대로 만들 수 없습니다. role은 admin·tax_accountant·staff 중에서 고르세요.");
    const role: AssignableRole = a.role ?? p!.role;
    if (role === "admin" && my.me.role !== "owner") return text("[NOT_ALLOWED] 관리자 자리는 대표만 만들 수 있습니다. 직원·세무사 자리로 등록하거나 대표에게 요청해 주세요.");
    const title = a.title ?? p?.title ?? "";
    const guidelines = a.guidelines ?? (a.preset ? presetGuidelines(a.preset, segmentLabels(my)) : "");
    const made = await d.team.createInvite({ displayName: name, role, title, duties: a.duties, guidelines });
    const msg = inviteMessage({ officeName: my.office.name, name, code: made.code, roleLabel: roleLabel(role), siteUrl: site, mcpUrl: d.cfg.publicEndpoint });
    return text(
      [
        `${name}님을 미리 등록했습니다. 아래 개인 초대 코드로 참여하면 정해 둔 역할·직함·담당 업무·지침이 그대로 적용됩니다.`,
        "",
        `- 초대 코드: ${made.code} (한 사람만 사용, ${kstDate(made.expires_at)}까지)`,
        `- 역할: ${roleLabel(role)}${title ? ` · 직함: ${title}` : ""}${a.duties?.trim() ? ` · 담당: ${a.duties.trim()}` : ""}`,
        guidelines.trim() ? `- 개인 지침:\n${guidelines.trim()}` : "- 개인 지침: (없음)",
        "",
        "아래 문안을 카카오톡·메일로 그대로 보내면 됩니다.",
        "[문안 시작]",
        msg,
        "[문안 끝]",
        "",
        "대기 중인 초대 보기: office_team(action=invites) · 취소: office_team(action=cancel_invite, name=...)",
      ].join("\n"),
    );
  }

  async function invites(my: MyOffice): Promise<CallToolResult> {
    if (!canManage(my.me.role)) return notAllowed("초대 목록 보기");
    const list = await d.team.listInvites(my);
    if (!list.length) return text(`대기 중인 초대가 없습니다. 직원을 미리 등록하려면 office_team(action=invite, name=..., preset=...)을 쓰세요.`);
    return text([`■ 대기 중인 초대 ${list.length}건 (아직 참여하지 않음)`, ...list.map((i) => `- ${inviteLine(i)}`), "", "취소: office_team(action=cancel_invite, code=... 또는 name=...)"].join("\n"));
  }

  async function cancelInvite(my: MyOffice, a: Args): Promise<CallToolResult> {
    if (!canManage(my.me.role)) return notAllowed("초대 취소");
    if (!a.code?.trim() && !a.name?.trim()) return text("[NEEDS_INPUT] 취소할 초대의 코드(code) 또는 이름(name)을 알려 주세요. 목록은 office_team(action=invites)로 볼 수 있습니다.");
    const list = await d.team.listInvites(my);
    const hits = a.code?.trim()
      ? list.filter((i) => codeKey(i.code) === codeKey(a.code!))
      : list.filter((i) => squash(i.display_name) === squash(a.name!)).length
        ? list.filter((i) => squash(i.display_name) === squash(a.name!))
        : list.filter((i) => squash(i.display_name).includes(squash(a.name!)));
    if (!hits.length) {
      return text(`[NOT_FOUND] 대기 중인 초대에서 '${a.code ?? a.name}'을(를) 찾지 못했습니다.${list.length ? `\n${list.map((i) => `- ${inviteLine(i)}`).join("\n")}` : " 대기 중인 초대가 없습니다."}`);
    }
    if (hits.length > 1) {
      return text(`[NEEDS_INPUT] 같은 이름의 초대가 ${hits.length}건입니다. 취소할 초대의 code를 골라 다시 호출하세요:\n${hits.map((i) => `- ${inviteLine(i)}`).join("\n")}`);
    }
    await d.team.deleteInvite(hits[0].id);
    return text(`${hits[0].display_name}님 초대(코드 ${hits[0].code})를 취소했습니다. 이 코드로는 더 이상 참여할 수 없습니다.`);
  }

  async function updateMember(my: MyOffice, a: Args): Promise<CallToolResult> {
    const manager = canManage(my.me.role);
    let target: OfficeMember = my.me;
    if (a.member?.trim()) {
      const hits = findMembers(my.members, a.member);
      if (hits.length !== 1) {
        const list = (hits.length ? hits : my.members).map((m) => `- ${memberLine(m)}`).join("\n");
        return text(
          hits.length
            ? `[NEEDS_INPUT] '${a.member}'에 해당하는 구성원이 ${hits.length}명입니다. 정확한 이름을 member에 넣어 다시 호출하세요:\n${list}`
            : `[NEEDS_INPUT] '${a.member}' 구성원을 찾지 못했습니다. 아래에서 골라 member에 이름을 넣어 다시 호출하세요 (아직 참여 전인 직원은 office_team(action=invites)에서 확인):\n${list}`,
        );
      }
      target = hits[0];
    }
    const self = target.user_id === my.me.user_id;
    if (!manager && !self) return text("[NOT_ALLOWED] 다른 구성원 정보는 대표·관리자만 바꿀 수 있습니다. 대표·관리자에게 요청해 주세요.");
    if (!manager && (a.role || a.guidelines !== undefined || a.preset)) {
      return text("[NOT_ALLOWED] 역할·개인 지침은 대표·관리자만 바꿀 수 있습니다. 내 이름·직함·담당 업무는 직접 바꿀 수 있습니다.");
    }
    if (a.role === "owner") return text("[NOT_ALLOWED] 대표 역할은 다른 구성원에게 넘길 수 없습니다. role은 admin·tax_accountant·staff 중에서 고르세요.");
    const p = a.preset ? STAFF_PRESETS[a.preset] : undefined;
    const change: MemberChange = {
      displayName: a.displayName,
      title: a.title ?? p?.title,
      duties: a.duties,
      guidelines: a.guidelines ?? (a.preset ? presetGuidelines(a.preset, segmentLabels(my)) : undefined),
      role: (a.role as AssignableRole | undefined) ?? p?.role,
    };
    if (target.role === "owner" && change.role) {
      if (a.role) return text("[NOT_ALLOWED] 대표의 역할은 바꿀 수 없습니다.");
      delete change.role; // 프리셋의 역할은 대표에게 적용하지 않는다
    }
    if (Object.values(change).every((v) => v === undefined)) {
      return text(
        `[NEEDS_INPUT] ${target.display_name || "구성원"}님의 무엇을 바꿀까요? displayName(이름), title(직함), duties(담당 업무)${manager ? ", role(admin·tax_accountant·staff), guidelines(개인 지침), preset(" + Object.keys(STAFF_PRESETS).join("·") + ")" : ""} 중 바꿀 값을 넣어 다시 호출하세요.`,
      );
    }
    const after = await d.team.updateMember(target.user_id, change);
    const now = after?.members.find((m) => m.user_id === target.user_id);
    const lines = [`${target.display_name || "구성원"}님 정보를 바꿨습니다.`, now ? `- ${memberLine(now)}` : ""];
    if (change.guidelines !== undefined) lines.push(`- 개인 지침:\n${change.guidelines.trim() || "(비움)"}`);
    lines.push("", "본인이 다음에 연결하거나 my_guidelines를 부르면 반영됩니다 (최대 1분 지연).");
    return text(lines.filter((l, i) => l || i > 1).join("\n"));
  }

  async function setOfficeGuidelines(my: MyOffice, a: Args): Promise<CallToolResult> {
    if (!canManage(my.me.role)) return text(`[NOT_ALLOWED] ${GUIDELINES_ONLY_MANAGERS}`);
    const add = [a.guidelines?.trim() ?? "", a.rules?.length ? buildOfficeGuidelines([...new Set(a.rules)]) : ""].filter(Boolean).join("\n");
    if (!add) {
      return text(
        [
          "[NEEDS_INPUT] 사무소 공통 지침에 넣을 내용을 알려 주세요. 직접 쓴 문장은 guidelines에, 아래 규칙은 rules에 키로 넣으면 됩니다 (여러 개 가능):",
          ...Object.entries(OFFICE_RULES).map(([k, v]) => `- ${k}: ${v}`),
          "기존 지침 뒤에 덧붙이려면 mode=append(기본), 통째로 바꾸려면 mode=replace.",
        ].join("\n"),
      );
    }
    const current = my.office.guidelines ?? "";
    const next = a.mode === "replace" ? add : appendGuidelines(current, add);
    if (next.length > 4000) return text(`[BAD_INPUT] 공통 지침은 4000자까지입니다 (지금 ${next.length}자). 줄이거나 mode=replace로 다시 써 주세요.`);
    const after = await d.team.setOfficeGuidelines(my, next);
    return text(
      [
        `사무소 공통 지침을 ${a.mode === "replace" ? "바꿨습니다" : "덧붙여 저장했습니다"}. 구성원이 다음에 연결하거나 my_guidelines를 부르면 반영됩니다.`,
        "",
        "■ 사무소 공통 지침 (현재)",
        (after?.office.guidelines ?? next).trim() || "(비어 있음)",
      ].join("\n"),
    );
  }

  async function setRoleRules(my: MyOffice, a: Args): Promise<CallToolResult> {
    if (!canManage(my.me.role)) return text(`[NOT_ALLOWED] ${ROLE_RULES_ONLY_MANAGERS}`);
    const roleChoices = Object.entries(OFFICE_ROLES).map(([k, v]) => `- ${k}: ${v}`).join("\n");
    const traitChoices = Object.entries(ROLE_TRAITS).map(([k, v]) => `- ${k}: ${v}`).join("\n");
    if (!a.role) return text(`[NEEDS_INPUT] 어느 역할의 특징을 바꿀까요? 인자 \`role\`로 하나를 고르세요:\n${roleChoices}\n사용자에게 선택지로 보여 주고 고른 값으로 다시 호출하세요.`);
    const role = a.role;
    const saved = cleanRoleRules(my.office.role_rules);
    const current = effectiveRoleRules(my.office.role_rules)[role];
    if (a.reset) {
      delete saved[role];
    } else {
      if (!a.traits?.length && a.note === undefined) {
        return text(
          [
            `[NEEDS_INPUT] ${roleLabel(role)} 역할 특징에 무엇을 넣거나 뺄까요? 아래 키를 traits에 넣고(여러 개 가능) mode=add(기본, 추가)|remove(빼기)|replace(통째로 바꿈)를 고르세요. 직접 쓴 문장은 note에 넣습니다. 기본값으로 되돌리려면 reset=true.`,
            traitChoices,
            "",
            `현재 ${roleLabel(role)} 특징:`,
            ...(roleRuleLines(current).length ? roleRuleLines(current) : ["(없음)"]),
          ].join("\n"),
        );
      }
      const mode = a.mode === "remove" || a.mode === "replace" ? a.mode : "add";
      const pick = [...new Set(a.traits ?? [])];
      const traits =
        mode === "replace" ? pick : mode === "remove" ? current.traits.filter((t) => !pick.includes(t)) : [...current.traits, ...pick.filter((t) => !current.traits.includes(t))];
      const note = a.note === undefined ? current.note : a.note.trim();
      if (note.length > ROLE_NOTE_MAX) return text(`[BAD_INPUT] 역할 특징 메모(note)는 ${ROLE_NOTE_MAX}자까지입니다 (지금 ${note.length}자).`);
      saved[role] = { traits, note };
    }
    const after = await d.team.setRoleRules(my, saved);
    const now = effectiveRoleRules((after ?? my).office.role_rules)[role];
    const lines = roleRuleLines(now);
    return text(
      [
        a.reset ? `${roleLabel(role)} 역할 특징을 기본값으로 되돌렸습니다.` : `${roleLabel(role)} 역할 특징을 저장했습니다.`,
        "",
        `[역할 특징: ${roleLabel(role)}] (현재)`,
        ...(lines.length ? lines : ["(없음)"]),
        "",
        "적용 순서: 사무소 공통 지침 < 역할 특징 < 개인 지침 (서로 다르면 뒤의 지침을 따름).",
        `이 역할의 구성원이 다음에 연결하거나 my_guidelines를 부르면 반영됩니다 (최대 1분 지연). 웹: ${web}`,
      ].join("\n"),
    );
  }

  server.registerTool(
    "office_team",
    {
      title: "우리 사무소(팀)",
      description: [
        "TAX2 로그인 사용자의 소속 사무소를 보고 관리합니다.",
        "- view: 사무소명, 내 역할·직함·담당 업무, 구성원, 공통 지침 요약 (대표·관리자에게는 사무소 공용 참여 코드)",
        "- join: 참여 코드(사무소 공용 코드 또는 개인 초대 코드)로 들어가기 / create: 새 사무소 만들기(만든 사람이 대표)",
        "- invite (대표·관리자): 직원을 미리 등록하고 개인 초대 코드와 카톡용 초대 문안을 받습니다. '김주임을 기장 담당 직원으로 등록해줘', '신입 직원 초대 코드 만들어줘', '박세무사 근무세무사로 초대해줘' 같은 요청이 여기에 해당합니다. name(이름)과 preset(new_staff 신입 직원·bookkeeper 기장 담당 직원·senior_staff 사무장·실장·tax_accountant 근무세무사) 또는 role을 넣으세요. title·duties·guidelines를 주면 preset 값보다 우선합니다.",
        "- invites: 대기 중인 초대 목록 / cancel_invite: code 또는 name으로 초대 취소",
        "- update_member: member(구성원 이름)의 role·title·duties·guidelines·displayName을 바꿉니다 ('이실장 담당 업무를 법인 기장으로 바꿔줘'). 대표·관리자는 모두, 직원은 자기 이름·직함·담당 업무만. member를 빼면 나 자신.",
        "- set_office_guidelines (대표·관리자): 사무소 공통 지침. guidelines(직접 쓴 문장)와 rules(privacy·fee·citation·review·formal·deadline·hometax·latest) 조합, mode=append(기본, 덧붙임)|replace.",
        `- set_role_rules (대표·관리자): 역할별 특징(같은 역할 구성원 모두에게 적용). role(owner·admin·tax_accountant·staff)과 traits(${Object.keys(ROLE_TRAITS).join("·")}), note(직접 쓴 문장), mode=add(기본)|remove|replace, reset=true면 기본값으로. '직원 역할 특징에 홈택스 경로 안내 추가해줘' → role=staff, traits=[hometax_path]; '세무사 역할은 결론 3줄 요약으로 시작하게 해줘' → role=tax_accountant, traits=[risk_summary]; '직원 역할 특징 기본값으로 돌려줘' → role=staff, reset=true.`,
        "지침 적용 순서: 사무소 공통 지침 < 역할 특징 < 개인 지침 (서로 다르면 뒤의 것이 우선).",
        "결과의 [문안 시작]~[문안 끝]은 직원에게 그대로 보낼 초대 문구입니다. 사무소 공용 정보(사무소명·연락처 등)는 office_profile에서 봅니다.",
      ].join("\n"),
      inputSchema: {
        action: z.enum(["view", "join", "create", "invite", "invites", "cancel_invite", "update_member", "set_office_guidelines", "set_role_rules"]).default("view"),
        code: z.string().max(40).optional().describe("join: 받은 참여 코드 / cancel_invite: 취소할 초대 코드"),
        name: z.string().max(60).optional().describe("create: 새 사무소 이름 / invite: 미리 등록할 직원 이름 / cancel_invite: 취소할 초대의 이름"),
        displayName: z.string().max(30).optional().describe("사무소에 표시할 이름 (join·create는 내 이름, update_member는 바꿀 새 이름)"),
        member: z.string().max(40).optional().describe("update_member: 바꿀 구성원 이름 (예: 김주임, 이영희). 빼면 나 자신"),
        role: z
          .enum(["owner", "admin", "tax_accountant", "staff"])
          .optional()
          .describe("invite·update_member: admin=관리자, tax_accountant=세무사, staff=직원 / set_role_rules: owner=대표도 가능"),
        preset: z
          .enum(["new_staff", "bookkeeper", "senior_staff", "tax_accountant"])
          .optional()
          .describe("invite·update_member: 자리 묶음 (new_staff 신입 직원, bookkeeper 기장 담당 직원, senior_staff 사무장·실장, tax_accountant 근무세무사) — 역할·직함·지침 초안을 채움"),
        title: z.string().max(40).optional().describe("직함 (예: 주임, 실장)"),
        duties: z.string().max(300).optional().describe("담당 업무 (예: 음식점 기장, 부가세 신고)"),
        guidelines: z.string().max(4000).optional().describe("invite·update_member: 개인 AI 지침 / set_office_guidelines: 공통 지침 문장"),
        rules: z
          .array(z.enum(Object.keys(OFFICE_RULES) as [OfficeRule, ...OfficeRule[]]))
          .max(20)
          .optional()
          .describe("set_office_guidelines: 미리 만든 규칙 키 (privacy 개인정보 비입력, fee 수수료 문의 연결, citation 근거 조문, review 세무사 확인, formal 격식체, deadline 자료 마감 10일 전, hometax 메뉴 경로, latest 개정 시기)"),
        mode: z
          .enum(["replace", "append", "add", "remove"])
          .optional()
          .describe("set_office_guidelines: append=기존 지침 뒤에 덧붙임(기본), replace=통째로 바꿈 / set_role_rules: add=특징 추가(기본), remove=빼기, replace=통째로 바꿈"),
        traits: z
          .array(z.enum(Object.keys(ROLE_TRAITS) as [RoleTrait, ...RoleTrait[]]))
          .max(20)
          .optional()
          .describe(`set_role_rules: 역할 특징 키 (${Object.entries(ROLE_TRAITS).map(([k, v]) => `${k} ${v.slice(0, 18)}…`).join(", ")})`),
        note: z.string().max(ROLE_NOTE_MAX).optional().describe("set_role_rules: 역할 특징에 덧붙일 직접 쓴 문장 (빈 문자열이면 비움)"),
        reset: z.boolean().optional().describe("set_role_rules: true면 그 역할을 기본값으로 되돌림"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guarded(async (a: Args) => {
      const { action, code, name, displayName } = a;
      try {
        let my: MyOffice | undefined;
        let head = "";
        if (action === "join") {
          if (!code?.trim()) return text("[BAD_INPUT] 참여 코드(code)를 넣어 주세요. 코드는 사무소 대표·관리자가 office_team(view) 또는 웹 마이페이지에서 확인할 수 있습니다.");
          my = await d.team.join(code, displayName);
          head = "사무소에 참여했습니다.\n\n";
        } else if (action === "create") {
          if (!name?.trim()) return text("[BAD_INPUT] 새 사무소 이름(name)을 넣어 주세요.");
          my = await d.team.create(name, displayName);
          head = "사무소를 만들었습니다. 사무소 정보(연락처·자료 제출 방법 등)는 office_profile로 등록하면 구성원 전체 문서에 반영됩니다.\n\n";
        } else {
          const got = await requireOffice();
          if (isReply(got)) return got;
          my = got;
          if (action === "invite") return await invite(my, a);
          if (action === "invites") return await invites(my);
          if (action === "cancel_invite") return await cancelInvite(my, a);
          if (action === "update_member") return await updateMember(my, a);
          if (action === "set_office_guidelines") return await setOfficeGuidelines(my, a);
          if (action === "set_role_rules") return await setRoleRules(my, a);
        }
        return text(my ? head + describeTeam(my, web) : noOffice);
      } catch (err) {
        const r = officeFailure(err);
        if (r) return r;
        throw err;
      }
    }),
  );

  server.registerTool(
    "my_guidelines",
    {
      title: "내 업무 지침",
      description:
        "소속 사무소의 공통 지침, 역할 특징, 내 개인 지침(이 순서로 뒤의 것이 우선)과 내 도구 기본값(환율·공시가격·세무일정, 꺼 둔 도구)을 돌려줍니다. 업무 대화를 시작할 때 서버 안내문에 [우리 사무소 지침]이 없으면 먼저 호출해 답변 방식에 반영하세요. TAX2 로그인 사용자 전용.",
      inputSchema: {},
      annotations: OFFLINE,
    },
    guarded(async () => {
      try {
        if (!d.team.enabled || !currentUser()) return text("[PROFILE_UNAVAILABLE] 사무소 지침은 TAX2 로그인 연결(https://mcp.tax2.ai/mcp)에서만 쓸 수 있습니다. 일반 원칙대로 답변하세요.");
        const tools = ["", "[도구 기본값] 사용자가 대화에서 따로 말하지 않으면 이 값으로 동작합니다.", ...toolPrefsSummary(prefs), `변경: ${toolsWeb}`].join("\n");
        const my = await d.team.load();
        if (!my) return text(`${noOffice}\n\n등록된 사무소 지침이 없으니 일반 원칙대로 답변하세요.\n${tools}`);
        return text(`[우리 사무소 지침]\n${officeGuidance(my)}\n\n이 지침을 이번 대화의 답변에 반영하세요. 지침 수정: ${web}\n${tools}`);
      } catch (err) {
        const r = officeFailure(err);
        if (r) return r;
        throw err;
      }
    }),
  );
}
