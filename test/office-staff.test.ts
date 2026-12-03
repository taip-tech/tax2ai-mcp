// 대화로 직원 관리: 미리 등록(초대)·초대 목록·취소, 구성원 수정, 사무소 공통 지침

import { test } from "node:test";
import assert from "node:assert/strict";
import { findMembers, appendGuidelines } from "../src/tools/teamTools.ts";
import { inviteMessage, presetGuidelines, type OfficeMember } from "../src/office/team.ts";
import { connectAs, emptyDb, type FakeDb } from "./fakeSupabase.ts";

function seeded(): FakeDb {
  const db = emptyDb();
  db.offices.o1 = {
    id: "o1",
    name: "한빛세무회계",
    profile: { officeName: "한빛세무회계", clientSegments: ["medical", "restaurant"] },
    guidelines: "- 고객에게는 존댓말, 결론 먼저.",
    invite_code: "HANBIT01",
  };
  db.members.push(
    { office_id: "o1", user_id: "boss", role: "owner", display_name: "김대표", title: "대표세무사" },
    { office_id: "o1", user_id: "admin", role: "admin", display_name: "이실장", title: "실장" },
    { office_id: "o1", user_id: "kim", role: "staff", display_name: "김직원", title: "사무장", duties: "기장" },
  );
  return db;
}

const rpcBody = (db: FakeDb, name: string) => db.calls.filter((c) => c.url.includes(`rpc/${name}`)).at(-1)?.body as Record<string, unknown> | undefined;

test("구성원 이름 찾기: 정확히 → 성+직함 → 부분 일치", () => {
  const ms = seeded().members as OfficeMember[];
  assert.deepEqual(findMembers(ms, "김직원").map((m) => m.user_id), ["kim"]);
  assert.deepEqual(findMembers(ms, "김 직원님").map((m) => m.user_id), ["kim"]);
  assert.deepEqual(findMembers(ms, "김사무장").map((m) => m.user_id), ["kim"]);
  assert.deepEqual(findMembers(ms, "이실장").map((m) => m.user_id), ["admin"]);
  assert.deepEqual(findMembers(ms, "김").length, 0); // 한 글자는 부분 일치하지 않는다
  assert.deepEqual(findMembers(ms, "없는사람"), []);
  assert.equal(appendGuidelines("- a\n- b", "- b\n- c"), "- a\n- b\n- c");
  assert.equal(appendGuidelines("", "- c"), "- c");
});

test("invite: 직원은 NOT_ALLOWED, 이름·자리 없으면 NEEDS_INPUT, 프리셋으로 등록하면 코드와 초대 문안", async () => {
  const db = seeded();
  const staff = await connectAs(db, "kim");
  assert.match(await staff.call("office_team", { action: "invite", name: "박신입", preset: "new_staff" }), /^\[NOT_ALLOWED\] 직원 미리 등록\(초대\)은\(는\) 대표·관리자만/);
  assert.match(await staff.call("office_team", { action: "invites" }), /\[NOT_ALLOWED\]/);
  assert.ok(!db.calls.some((c) => c.url.includes("create_office_invite")));

  const boss = await connectAs(db, "boss");
  assert.match(await boss.call("office_team", { action: "invite" }), /^\[NEEDS_INPUT\] 미리 등록할 직원의 이름/);
  const ask = await boss.call("office_team", { action: "invite", name: "김주임" });
  assert.match(ask, /^\[NEEDS_INPUT\] 김주임님을 어떤 자리로/);
  assert.match(ask, /- bookkeeper: 기장 담당 직원 \(역할 직원, 직함 주임\)/);
  assert.match(ask, /- senior_staff: 사무장·실장 \(역할 관리자, 직함 사무장\)/);

  const out = await boss.call("office_team", { action: "invite", name: "김주임", preset: "bookkeeper", duties: "병의원 기장" });
  assert.match(out, /김주임님을 미리 등록했습니다/);
  assert.match(out, /초대 코드: INV00001 \(한 사람만 사용, 2026-12-30까지\)/);
  assert.match(out, /역할: 직원 · 직함: 주임 · 담당: 병의원 기장/);
  const msg = /\[문안 시작\]\n([\s\S]*)\n\[문안 끝\]/.exec(out)?.[1];
  assert.equal(
    msg,
    inviteMessage({ officeName: "한빛세무회계", name: "김주임", code: "INV00001", roleLabel: "직원", siteUrl: "https://tax2.ai", mcpUrl: "https://mcp.tax2.ai/mcp" }),
  );
  assert.match(msg!, /https:\/\/tax2\.ai\/mypage\/office\?code=INV00001/);
  const body = rpcBody(db, "create_office_invite")!;
  assert.equal(body.p_role, "staff");
  assert.equal(body.p_title, "주임");
  assert.equal(body.p_duties, "병의원 기장");
  // 지침 초안에 사무소 고객층 라벨이 들어간다
  assert.equal(body.p_guidelines, presetGuidelines("bookkeeper", ["병의원", "음식점"]));
  assert.match(String(body.p_guidelines), /주요 고객: 병의원, 음식점/);

  // 직접 준 값이 프리셋보다 우선
  await boss.call("office_team", { action: "invite", name: "박세무사", preset: "tax_accountant", title: "파트너", guidelines: "법인 위주" });
  const b2 = rpcBody(db, "create_office_invite")!;
  assert.deepEqual([b2.p_role, b2.p_title, b2.p_guidelines], ["tax_accountant", "파트너", "법인 위주"]);

  // 관리자는 관리자 자리를 만들 수 없다
  const admin = await connectAs(db, "admin");
  assert.match(await admin.call("office_team", { action: "invite", name: "최실장", preset: "senior_staff" }), /^\[NOT_ALLOWED\] 관리자 자리는 대표만/);
  assert.match(await admin.call("office_team", { action: "invite", name: "최사원", role: "staff" }), /INV00003/);

  const list = await boss.call("office_team", { action: "invites" });
  assert.match(list, /대기 중인 초대 3건/);
  assert.match(list, /김주임 · 직원 \(주임\) — 담당: 병의원 기장 · 코드 INV00001 · 2026-12-30까지/);

  assert.match(await boss.call("office_team", { action: "cancel_invite" }), /^\[NEEDS_INPUT\]/);
  assert.match(await boss.call("office_team", { action: "cancel_invite", name: "없는사람" }), /^\[NOT_FOUND\][\s\S]*김주임/);
  assert.match(await boss.call("office_team", { action: "cancel_invite", name: "김주임" }), /김주임님 초대\(코드 INV00001\)를 취소했습니다/);
  assert.deepEqual(rpcBody(db, "delete_office_invite"), { p_id: "inv1" });
  assert.match(await boss.call("office_team", { action: "cancel_invite", code: "inv-00003" }), /최사원님 초대/);
  assert.match(await boss.call("office_team", { action: "invites" }), /대기 중인 초대 1건/);
});

test("invite: 로그인 없음·소속 없음", async () => {
  const solo = await connectAs(emptyDb(), "lee");
  assert.match(await solo.call("office_team", { action: "invite", name: "x", preset: "new_staff" }), /소속된 사무소가 없습니다/);
});

test("update_member: 대표는 이름으로 찾아 수정, 모호하면 NEEDS_INPUT, 직원은 자기 이름·직함·담당만", async () => {
  const db = seeded();
  db.members.push({ office_id: "o1", user_id: "kim2", role: "staff", display_name: "김직원", title: "주임" });
  const boss = await connectAs(db, "boss");

  const amb = await boss.call("office_team", { action: "update_member", member: "김직원", duties: "부가세" });
  assert.match(amb, /^\[NEEDS_INPUT\] '김직원'에 해당하는 구성원이 2명/);
  const none = await boss.call("office_team", { action: "update_member", member: "홍길동", duties: "부가세" });
  assert.match(none, /^\[NEEDS_INPUT\] '홍길동' 구성원을 찾지 못했습니다[\s\S]*이실장 · 관리자/);

  const nothing = await boss.call("office_team", { action: "update_member", member: "이실장" });
  assert.match(nothing, /^\[NEEDS_INPUT\] 이실장님의 무엇을 바꿀까요\?[\s\S]*preset/);

  // 이름+직함으로 찾기, 프리셋은 역할·직함·지침을 채운다
  await boss.call("office_team"); // 캐시 채우기
  const done = await boss.call("office_team", { action: "update_member", member: "김사무장", preset: "bookkeeper", duties: "음식점 기장" });
  assert.match(done, /김직원님 정보를 바꿨습니다\.\n- 김직원 · 직원 \(주임\) — 담당: 음식점 기장/);
  assert.match(done, /개인 지침:\n- 주 담당: 부가세, 원천세·4대보험, 종합소득세/);
  const body = rpcBody(db, "update_office_member")!;
  assert.deepEqual(
    { ...body, p_guidelines: typeof body.p_guidelines },
    { p_user: "kim", p_display_name: null, p_title: "주임", p_duties: "음식점 기장", p_guidelines: "string", p_role: "staff" },
  );
  // 쓰기 후 캐시를 지워 바로 반영
  assert.match(await boss.call("office_team"), /김직원 · 직원 \(주임\) — 담당: 음식점 기장/);

  assert.match(await boss.call("office_team", { action: "update_member", member: "김대표", role: "staff" }), /^\[NOT_ALLOWED\] 대표의 역할은 바꿀 수 없습니다/);

  const staff = await connectAs(db, "kim");
  assert.match(await staff.call("office_team", { action: "update_member", member: "이실장", title: "팀장" }), /^\[NOT_ALLOWED\] 다른 구성원 정보는/);
  assert.match(await staff.call("office_team", { action: "update_member", guidelines: "마음대로" }), /^\[NOT_ALLOWED\] 역할·개인 지침은/);
  const self = await staff.call("office_team", { action: "update_member", title: "대리", displayName: "김민수" });
  assert.match(self, /김직원님 정보를 바꿨습니다\.\n- 김민수 · 직원 \(대리\)/);
  assert.equal(db.members.find((m) => m.user_id === "kim")?.title, "대리");
});

test("set_office_guidelines: 대표·관리자만, 규칙 키로 문장 조립, append는 겹치지 않게, replace", async () => {
  const db = seeded();
  const staff = await connectAs(db, "kim");
  assert.match(await staff.call("office_team", { action: "set_office_guidelines", rules: ["privacy"] }), /^\[NOT_ALLOWED\] 사무소 공통 지침은 대표·관리자만/);
  assert.ok(!db.calls.some((c) => c.method === "PATCH"));

  const admin = await connectAs(db, "admin");
  const ask = await admin.call("office_team", { action: "set_office_guidelines" });
  assert.match(ask, /^\[NEEDS_INPUT\][\s\S]*- privacy: 고객 실명·주민등록번호/);

  const out = await admin.call("office_team", { action: "set_office_guidelines", rules: ["privacy", "fee"], guidelines: "- 마감 3일 전 재안내." });
  assert.match(out, /덧붙여 저장했습니다/);
  assert.equal(
    db.offices.o1.guidelines,
    [
      "- 고객에게는 존댓말, 결론 먼저.",
      "- 마감 3일 전 재안내.",
      "- 고객 실명·주민등록번호·계좌번호는 AI에 입력하지 않는다. 필요하면 '고객A'처럼 바꿔 쓴다.",
      "- 수수료·계약 관련 문의는 직접 답하지 말고 대표세무사에게 연결한다고 안내한다.",
    ].join("\n"),
  );
  await admin.call("office_team", { action: "set_office_guidelines", rules: ["privacy"] });
  assert.equal(db.offices.o1.guidelines?.split("\n").length, 4);

  const replaced = await admin.call("office_team", { action: "set_office_guidelines", rules: ["citation"], mode: "replace" });
  assert.match(replaced, /바꿨습니다[\s\S]*■ 사무소 공통 지침 \(현재\)\n- 결론마다 근거 조문과 시행일/);
  assert.equal(db.offices.o1.guidelines, "- 결론마다 근거 조문과 시행일을 적고, 확인되지 않은 내용은 단정하지 않는다.");
  assert.equal(db.offices.o1.profile.officeName, "한빛세무회계"); // 프로필은 건드리지 않는다
});
