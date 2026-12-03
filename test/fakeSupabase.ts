// 테스트용 가짜 Supabase REST: 사무소·구성원·개인 프로필·소개 페이지를 메모리에 둔다.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadSettings } from "../src/config.ts";
import { runAsUser } from "../src/office/caller.ts";
import { openAdvisorStore } from "../src/office/advisorStore.ts";
import { openAdDesk } from "../src/office/ads.ts";
import { openCommunity } from "../src/office/community.ts";
import { openProfileStore } from "../src/office/profile.ts";
import { openOfficeTeam } from "../src/office/team.ts";
import { buildServer, type BuildOptions } from "../src/server.ts";
import { openDesks } from "../src/tools/context.ts";
import { LawgoClient } from "../src/lawgo/client.ts";

export interface FakeDb {
  offices: Record<string, { id: string; name: string; profile: Record<string, unknown>; guidelines?: string; invite_code: string; role_rules?: Record<string, unknown> }>;
  members: { office_id: string; user_id: string; role: string; display_name?: string; title?: string; duties?: string; guidelines?: string }[];
  personal: Record<string, Record<string, unknown>>;
  advisor: Record<string, Record<string, unknown>>;
  /** advisor_pages에서 이미 다른 사람이 쓰는 주소 */
  takenSlugs: string[];
  invites: { id: string; office_id: string; code: string; role: string; display_name: string; title: string; duties: string; guidelines: string; created_at: string; expires_at: string; used_at: string | null }[];
  /** mcp_tool_prefs.prefs (user_id별) */
  toolPrefs: Record<string, unknown>;
  /** mcp_ads (RLS: active만 보인다) */
  ads: { id: string; label: string; text: string; url: string; audience: "testers" | "all"; active: boolean }[];
  /** mcp_ad_testers.user_id (RLS: 본인 행만 보인다) */
  adTesters: string[];
  /** mcp_feedback 삽입 행 (user_id는 토큰에서) */
  feedback: Record<string, unknown>[];
  /** mcp_cases 삽입 행 */
  cases: Record<string, unknown>[];
  /** true면 role_rules 열이 없는 옛 저장소처럼 42703 오류 */
  noRoleRulesColumn?: boolean;
  calls: { method: string; url: string; body?: unknown }[];
}

export function emptyDb(): FakeDb {
  return { offices: {}, members: [], personal: {}, advisor: {}, takenSlugs: [], invites: [], toolPrefs: {}, ads: [], adTesters: [], feedback: [], cases: [], calls: [] };
}

const uidOf = (init?: RequestInit) => String((init?.headers as Record<string, string>).Authorization).replace("Bearer tok-", "");

export function fakeFetch(db: FakeDb): typeof fetch {
  return (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    db.calls.push({ method, url: url.pathname + url.search, body });
    const uid = uidOf(init);
    const path = url.pathname.replace("/rest/v1/", "");
    const eq = (k: string) => url.searchParams.get(k)?.replace(/^eq\./, "");
    const err = (status: number, message: string, code?: string) => Response.json({ message, code }, { status });

    if (path === "office_members") {
      if (eq("user_id")) return Response.json(db.members.filter((m) => m.user_id === eq("user_id")));
      return Response.json(db.members.filter((m) => m.office_id === eq("office_id")).map(({ guidelines: _g, ...m }) => m));
    }
    if (path === "offices") {
      const o = db.offices[eq("id") ?? ""];
      if (method === "PATCH") {
        const me = db.members.find((m) => m.user_id === uid && m.office_id === o?.id);
        if (!o || !me || !["owner", "admin"].includes(me.role)) return Response.json([]); // RLS: 0행
        if ("profile" in body) o.profile = body.profile;
        if ("guidelines" in body) o.guidelines = body.guidelines;
        if ("role_rules" in body) o.role_rules = body.role_rules;
        return Response.json([o]);
      }
      if (db.noRoleRulesColumn && url.searchParams.get("select")?.includes("role_rules")) return err(400, "column offices.role_rules does not exist", "42703");
      return Response.json(o ? [o] : []);
    }
    const meRow = () => db.members.find((m) => m.user_id === uid);
    const manager = () => ["owner", "admin"].includes(meRow()?.role ?? "");
    if (path === "office_invites") {
      const office = eq("office_id");
      // RLS: 대표·관리자만 자기 사무소 초대를 본다
      if (!manager() || meRow()!.office_id !== office) return Response.json([]);
      return Response.json(db.invites.filter((i) => i.office_id === office && !i.used_at).map(({ guidelines: _g, office_id: _o, ...i }) => i));
    }
    if (path === "rpc/create_office_invite") {
      if (!manager()) return err(400, "대표·관리자만 직원을 미리 등록할 수 있습니다.", "P0001");
      if (body.p_role === "admin" && meRow()!.role !== "owner") return err(400, "관리자 자리는 대표만 만들 수 있습니다.", "P0001");
      const row = {
        id: `inv${db.invites.length + 1}`,
        office_id: meRow()!.office_id,
        code: `INV${String(db.invites.length + 1).padStart(5, "0")}`,
        role: body.p_role,
        display_name: body.p_display_name,
        title: body.p_title,
        duties: body.p_duties,
        guidelines: body.p_guidelines,
        created_at: "2026-11-30T00:00:00Z",
        expires_at: "2026-12-30T00:00:00Z",
        used_at: null,
      };
      db.invites.push(row);
      return Response.json([{ id: row.id, code: row.code, expires_at: row.expires_at }]);
    }
    if (path === "rpc/delete_office_invite") {
      if (!manager()) return err(400, "대표·관리자만 초대를 지울 수 있습니다.", "P0001");
      db.invites = db.invites.filter((i) => !(i.id === body.p_id && i.office_id === meRow()!.office_id));
      return new Response(null, { status: 204 });
    }
    if (path === "rpc/update_office_member") {
      const me = meRow();
      const target = db.members.find((m) => m.user_id === body.p_user && m.office_id === me?.office_id);
      if (!me || !target) return err(400, "같은 사무소 구성원이 아닙니다.", "P0001");
      if (!manager() && body.p_user !== uid) return err(400, "다른 구성원 정보는 대표·관리자만 바꿀 수 있습니다.", "P0001");
      if (!manager() && (body.p_guidelines !== null || body.p_role !== null)) return err(400, "역할·지침은 대표·관리자만 바꿀 수 있습니다.", "P0001");
      if (body.p_role !== null && target.role === "owner") return err(400, "대표의 역할은 바꿀 수 없습니다.", "P0001");
      if (body.p_display_name !== null) target.display_name = body.p_display_name;
      if (body.p_title !== null) target.title = body.p_title;
      if (body.p_duties !== null) target.duties = body.p_duties;
      if (body.p_guidelines !== null) target.guidelines = body.p_guidelines;
      if (body.p_role !== null) target.role = body.p_role;
      return new Response(null, { status: 204 });
    }
    if (path === "mcp_tool_prefs") {
      if (eq("user_id") !== uid) return Response.json([]);
      const p = db.toolPrefs[uid];
      return Response.json(p ? [{ prefs: p }] : []);
    }
    if (path === "mcp_ads") {
      if (!uid || uid === "undefined") return err(401, "JWT required");
      return Response.json(db.ads.filter((a) => a.active).map(({ id, label, text, audience }) => ({ id, label, text, audience })));
    }
    if (path === "mcp_ad_testers") {
      const who = eq("user_id");
      return Response.json(who === uid && db.adTesters.includes(uid) ? [{ user_id: uid }] : []);
    }
    if (path === "mcp_feedback" && method === "POST") {
      // 열 단위 insert 권한: kind·title·body·tool·source만
      const bad = Object.keys(body).filter((k) => !["kind", "title", "body", "tool", "source"].includes(k));
      if (bad.length) return err(403, `permission denied for table mcp_feedback (${bad.join(",")})`, "42501");
      db.feedback.push({ ...body, user_id: uid });
      return new Response(null, { status: 201 });
    }
    if (path === "mcp_cases" && method === "POST") {
      const ok = ["title", "category", "summary", "body", "tools", "redactions", "source", "author_label", "share_ok"];
      const bad = Object.keys(body).filter((k) => !ok.includes(k));
      if (bad.length) return err(403, `permission denied for table mcp_cases (${bad.join(",")})`, "42501");
      db.cases.push({ ...body, user_id: uid });
      return new Response(null, { status: 201 });
    }
    if (path === "rpc/join_office") {
      const o = Object.values(db.offices).find((x) => x.invite_code === body.p_code);
      if (!o) return err(400, "참여 코드가 올바르지 않습니다.", "P0001");
      db.members.push({ office_id: o.id, user_id: uid, role: "staff", display_name: body.p_display_name ?? undefined });
      return Response.json(o.id);
    }
    if (path === "rpc/create_office") {
      const id = `o${Object.keys(db.offices).length + 1}`;
      db.offices[id] = { id, name: body.p_name, profile: {}, invite_code: "NEWCODE1" };
      db.members.push({ office_id: id, user_id: uid, role: "owner", display_name: body.p_display_name ?? undefined });
      return Response.json(id);
    }
    if (path === "mcp_office_profiles") {
      if (method === "POST") {
        db.personal[body.user_id] = body.profile;
        return new Response(null, { status: 201 });
      }
      const p = db.personal[eq("user_id") ?? ""];
      return Response.json(p ? [{ profile: p }] : []);
    }
    if (path === "advisor_pages") {
      if (method === "POST") {
        if (body.slug && db.takenSlugs.includes(body.slug)) return err(409, 'duplicate key value violates unique constraint "advisor_pages_slug_key"', "23505");
        db.advisor[body.user_id] = body;
        return new Response(null, { status: 201 });
      }
      const r = db.advisor[eq("user_id") ?? ""];
      return Response.json(r ? [r] : []);
    }
    return err(404, `unknown ${path}`);
  }) as unknown as typeof fetch;
}

export const OAUTH_ENV = { AUTH_MODE: "oauth", OAUTH_ISSUER: "https://ref.supabase.co/auth/v1", SUPABASE_ANON_KEY: "anon" };

/** 가짜 저장소를 쓰는 원격 모드 서버에 로그인 사용자(uid)로 연결 */
export async function connectAs(db: FakeDb, uid: string, env: Record<string, string> = {}, opts: BuildOptions = {}) {
  const cfg = loadSettings({ ...OAUTH_ENV, ...env });
  const f = fakeFetch(db);
  const desks = openDesks(cfg, new LawgoClient(cfg), true);
  desks.profiles = openProfileStore(cfg, true, f);
  desks.team = openOfficeTeam(cfg, true, f);
  desks.advisor = openAdvisorStore(cfg, true, f);
  desks.ads = openAdDesk(cfg, true, f);
  desks.community = openCommunity(cfg, true, f);
  const server = buildServer(desks, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const user = { userId: uid, token: `tok-${uid}` };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    runAsUser(user, async () => ((await client.callTool({ name, arguments: args })).content as { text: string }[]).map((c) => c.text).join("\n"));
  return { call, client, desks, user };
}
