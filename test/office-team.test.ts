// 우리 사무소: 프로필 겹치기, 공용 정보 수정 권한, 참여·만들기, 지침 조립·안내문 주입

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSettings } from "../src/config.ts";
import { layerOfficeProfile, officeGuidance, openOfficeTeam, type MyOffice } from "../src/office/team.ts";
import { connectAs, emptyDb, fakeFetch, OAUTH_ENV, type FakeDb } from "./fakeSupabase.ts";

function seeded(): FakeDb {
  const db = emptyDb();
  db.offices.o1 = {
    id: "o1",
    name: "한빛세무회계",
    profile: { officeName: "한빛세무회계", phone: "02-111-2222", clientSegments: ["medical"], myRole: "owner" },
    guidelines: "고객에게는 존댓말, 결론 먼저.",
    invite_code: "HANBIT01",
  };
  db.members.push(
    { office_id: "o1", user_id: "boss", role: "owner", display_name: "김대표", title: "대표세무사" },
    { office_id: "o1", user_id: "kim", role: "staff", display_name: "김직원", title: "사무장", duties: "기장", guidelines: "부가세 자료는 엑셀로 정리" },
  );
  db.personal.kim = { officeName: "옛 이름", email: "kim@a.b", myRole: "staff" };
  return db;
}

test("프로필 겹치기: 사무소 공용 정보가 개인 값보다 우선, 내 역할은 개인 값", () => {
  const my = { office: { id: "o1", name: "한빛", profile: { officeName: "한빛", myRole: "owner" } }, me: { user_id: "k", role: "staff" }, members: [] } as MyOffice;
  const p = layerOfficeProfile({ officeName: "옛 이름", email: "a@b.c", myRole: "tax_accountant" }, my);
  assert.deepEqual(p, { officeName: "한빛", email: "a@b.c", myRole: "tax_accountant" });
  // 개인 역할이 없으면 사무소 역할에서 가져온다
  assert.equal(layerOfficeProfile({}, my).myRole, "staff");
  assert.deepEqual(layerOfficeProfile({ phone: "1" }, undefined), { phone: "1" });
});

test("office_profile: 직원은 공용 정보를 못 바꾸고, 대표는 사무소 행에 저장", async () => {
  const db = seeded();
  const staff = await connectAs(db, "kim");
  const view = await staff.call("office_profile");
  assert.match(view, /소속 사무소: 한빛세무회계 · 내 역할: 직원/);
  assert.match(view, /사무소명: 한빛세무회계/);
  assert.match(view, /이메일: kim@a\.b/); // 사무소에 없는 항목은 개인 값

  const denied = await staff.call("office_profile", { action: "save", phone: "010-0000-0000", myRole: "tax_accountant" });
  assert.match(denied, /\[NOT_ALLOWED\] 전화: 사무소 공용 정보는 대표·관리자만/);
  assert.match(denied, /내 역할을 저장했습니다/);
  assert.equal(db.offices.o1.profile.phone, "02-111-2222");
  assert.equal(db.personal.kim.myRole, "tax_accountant");
  assert.ok(!db.calls.some((c) => c.method === "PATCH"));

  const boss = await connectAs(db, "boss");
  const saved = await boss.call("office_profile", { action: "save", phone: "02-333-4444" });
  assert.match(saved, /사무소 공용 정보를 저장했습니다/);
  assert.equal(db.offices.o1.profile.phone, "02-333-4444");
  assert.equal(db.offices.o1.profile.myRole, undefined); // 공용 행에는 개인 역할을 남기지 않는다
  assert.match(saved, /전화: 02-333-4444/);

  // 자료요청문도 사무소 공용 정보를 쓴다
  const ask = await staff.call("draft_document_request", { kind: "corporate", year: 2026, channel: "kakao", formats: ["pdf"] });
  assert.match(ask, /인자 `industry`[\s\S]*병의원/);
  const draft = await staff.call("draft_document_request", { kind: "corporate", year: 2026, channel: "kakao", formats: ["pdf"], industry: "medical" });
  assert.match(draft, /\[한빛세무회계\] 2026 사업연도/);
});

test("office_team: 보기(대표만 참여 코드), 참여, 만들기, 오류 메시지 전달", async () => {
  const db = seeded();
  const boss = await connectAs(db, "boss");
  const bv = await boss.call("office_team");
  assert.match(bv, /우리 사무소: 한빛세무회계/);
  assert.match(bv, /참여 코드: HANBIT01/);
  assert.match(bv, /office_team\(action=join, code=\.\.\.\) 또는 tax2\.ai 마이페이지 > 우리 사무소에서 참여/);
  assert.match(bv, /김직원 · 직원 \(사무장\) — 담당: 기장/);

  const staff = await connectAs(db, "kim");
  const sv = await staff.call("office_team", { action: "view" });
  assert.doesNotMatch(sv, /HANBIT01/);
  assert.match(sv, /결론 먼저/);

  const newbie = await connectAs(db, "lee");
  assert.match(await newbie.call("office_team"), /소속된 사무소가 없습니다/);
  assert.match(await newbie.call("office_team", { action: "join", code: "WRONG" }), /\[OFFICE_ERROR\] 참여 코드가 올바르지 않습니다/);
  const joined = await newbie.call("office_team", { action: "join", code: "HANBIT01", displayName: "이신입" });
  assert.match(joined, /사무소에 참여했습니다[\s\S]*이신입 · 직원/);
  const rpc = db.calls.find((c) => c.url.includes("rpc/join_office") && (c.body as { p_code: string }).p_code === "HANBIT01");
  assert.deepEqual(rpc?.body, { p_code: "HANBIT01", p_display_name: "이신입" });

  const solo = await connectAs(db, "park");
  const created = await solo.call("office_team", { action: "create", name: "박세무회계" });
  assert.match(created, /사무소를 만들었습니다[\s\S]*내 역할: 대표[\s\S]*참여 코드: NEWCODE1/);
});

test("지침: 공통·개인·역할 규칙 조립, my_guidelines, 연결 안내문 주입", async () => {
  const db = seeded();
  const cfg = loadSettings(OAUTH_ENV);
  const team = openOfficeTeam(cfg, true, fakeFetch(db));
  const text = await team.guidance({ userId: "kim", token: "tok-kim" });
  assert.ok(text);
  assert.match(text, /사무소: 한빛세무회계 · 내 역할: 직원 \(사무장\)/);
  assert.match(text, /사무소 공통 지침\n고객에게는 존댓말/);
  assert.match(text, /내 지침\n부가세 자료는 엑셀로 정리/);
  assert.match(text, /'담당 세무사 검토 필요'/);
  const bossText = officeGuidance((await team.load({ userId: "boss", token: "tok-boss" }))!);
  assert.doesNotMatch(bossText, /담당 세무사 검토 필요/);
  // 60초 캐시: 다시 불러도 저장소를 부르지 않는다
  const n = db.calls.length;
  await team.guidance({ userId: "kim", token: "tok-kim" });
  assert.equal(db.calls.length, n);
  // 소속 없음·저장소 장애는 undefined
  assert.equal(await team.guidance({ userId: "nobody", token: "tok-nobody" }), undefined);
  const broken = openOfficeTeam(cfg, true, (async () => new Response("x", { status: 500 })) as unknown as typeof fetch);
  assert.equal(await broken.guidance({ userId: "kim", token: "t" }), undefined);
  const slow = openOfficeTeam(cfg, true, ((_u: string, init: RequestInit) =>
    new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch);
  const t0 = Date.now();
  assert.equal(await slow.guidance({ userId: "kim", token: "t" }, 50), undefined);
  assert.ok(Date.now() - t0 < 1000);

  const staff = await connectAs(db, "kim", {}, { officeGuidance: text });
  assert.match(staff.client.getInstructions() ?? "", /\[출처 표기\][\s\S]*\[우리 사무소 지침\][\s\S]*담당 세무사 검토 필요/);
  assert.match(await staff.call("my_guidelines"), /\[우리 사무소 지침\][\s\S]*결론 먼저[\s\S]*엑셀로 정리/);

  const plain = await connectAs(db, "kim");
  const ins = plain.client.getInstructions() ?? "";
  assert.doesNotMatch(ins, /\[우리 사무소 지침\] 로그인/);
  assert.match(ins, /my_guidelines를 먼저 불러/);
});

test("TAX2 소식 줄: 기본 끔, 켜면 출처 표기 다음 별도 줄", async () => {
  const off = await connectAs(emptyDb(), "x");
  assert.doesNotMatch(await off.call("tax_calendar", { month: "2027-01" }), /TAX2 소식/);
  const on = await connectAs(emptyDb(), "x", { TAX2_NEWS_LINE: "12월 세무사 AI 특강 접수 중" });
  const out = await on.call("tax_calendar", { month: "2027-01" });
  assert.match(out, /Powered by TAX2\.AI[^\n]*\nTAX2 소식: 12월 세무사 AI 특강 접수 중$/);
  assert.match(on.client.getInstructions() ?? "", /이 답변은 TAX2\.AI 세무 법령 MCP\(https:\/\/tax2\.ai\)를 활용하여 AI가 작성했습니다\.\n/);
  assert.doesNotMatch(on.client.getInstructions() ?? "", /소식/);
});

test("HTTP: initialize 응답 안내문에 사무소 지침, 저장소 장애여도 연결은 성공", async () => {
  const { createServer } = await import("node:http");
  const { createMcpHandler } = await import("../src/httpHandler.ts");
  const { openDesks } = await import("../src/tools/context.ts");
  const { LawgoClient } = await import("../src/lawgo/client.ts");
  const cfg = loadSettings({ ...OAUTH_ENV, LAWGO_OC: "k" });
  const verifier = async (t: string) => ({ userId: t.replace("tok-", ""), clientId: "c" });
  const init = async (fetcher: typeof fetch) => {
    const desks = openDesks(cfg, new LawgoClient(cfg), true);
    desks.team = openOfficeTeam(cfg, true, fetcher);
    const server = createServer(createMcpHandler(cfg, desks, verifier, async () => undefined));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer tok-kim" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
    });
    server.close();
    return { status: res.status, body: (await res.json()) as { result?: { instructions?: string } } };
  };
  const ok = await init(fakeFetch(seeded()));
  assert.equal(ok.status, 200);
  assert.match(ok.body.result?.instructions ?? "", /\[우리 사무소 지침\][\s\S]*사무소: 한빛세무회계 · 내 역할: 직원/);
  const down = await init((async () => new Response("x", { status: 500 })) as unknown as typeof fetch);
  assert.equal(down.status, 200);
  assert.doesNotMatch(down.body.result?.instructions ?? "", /\[우리 사무소 지침\] 로그인/);
});
