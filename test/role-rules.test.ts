// 역할별 특징: 기본값, 안내문 순서(공통 < 역할 < 개인), set_role_rules 권한·add/remove/replace/reset, 캐시 비우기

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSettings } from "../src/config.ts";
import { cleanRoleRules, DEFAULT_ROLE_RULES, effectiveRoleRules, openOfficeTeam, roleRuleLines, ROLE_TRAITS } from "../src/office/team.ts";
import { connectAs, emptyDb, fakeFetch, OAUTH_ENV, type FakeDb } from "./fakeSupabase.ts";

function seeded(): FakeDb {
  const db = emptyDb();
  db.offices.o1 = { id: "o1", name: "한빛세무회계", profile: {}, guidelines: "고객에게는 존댓말, 결론 먼저.", invite_code: "HANBIT01" };
  db.members.push(
    { office_id: "o1", user_id: "boss", role: "owner", display_name: "김대표" },
    { office_id: "o1", user_id: "kim", role: "staff", display_name: "김직원", guidelines: "부가세 자료는 엑셀로 정리" },
  );
  return db;
}

test("역할 특징 정리: 모르는 키·역할 버림, 저장값 없으면 기본값, 메모 줄 붙임", () => {
  const c = cleanRoleRules({ staff: { traits: ["hometax_path", "nope", "hometax_path"], note: "  a\nb " }, ghost: { traits: [] }, admin: "x" });
  assert.deepEqual(c, { staff: { traits: ["hometax_path"], note: "a\nb" } });
  const eff = effectiveRoleRules({ staff: { traits: [], note: "" } });
  assert.deepEqual(eff.staff, { traits: [], note: "" });
  assert.deepEqual(eff.owner, DEFAULT_ROLE_RULES.owner);
  assert.deepEqual(effectiveRoleRules(null).staff, DEFAULT_ROLE_RULES.staff);
  assert.deepEqual(roleRuleLines({ traits: ["step_calc"], note: "첫째\n- 둘째" }), [`- ${ROLE_TRAITS.step_calc}`, "- 첫째", "- 둘째"]);
});

test("안내문: 공통 지침 < 역할 특징 < 개인 지침 순서와 우선 순위 안내", async () => {
  const db = seeded();
  const team = openOfficeTeam(loadSettings(OAUTH_ENV), true, fakeFetch(db));
  const g = (await team.guidance({ userId: "kim", token: "tok-kim" }))!;
  const iCommon = g.indexOf("사무소 공통 지침\n고객에게는");
  const iRole = g.indexOf("[역할 특징: 직원]");
  const iMine = g.indexOf("내 지침\n부가세");
  assert.ok(iCommon > 0 && iRole > iCommon && iMine > iRole, g);
  assert.match(g, /적용 순서: 사무소 공통 지침 < 역할 특징 < 내 지침/);
  assert.match(g, /'담당 세무사 검토 필요'/);
  assert.match(g, /홈택스·위택스/);
  // 기존 하드코딩 규칙은 사라졌다
  assert.doesNotMatch(g, /역할 기본 규칙/);

  const staff = await connectAs(db, "kim");
  assert.match(await staff.call("my_guidelines"), /\[역할 특징: 직원\][\s\S]*'담당 세무사 검토 필요'[\s\S]*내 지침/);
});

test("role_rules 열이 없는 저장소(마이그레이션 전)에서도 사무소 정보는 기본값으로 읽힌다", async () => {
  const db = seeded();
  db.noRoleRulesColumn = true;
  const team = openOfficeTeam(loadSettings(OAUTH_ENV), true, fakeFetch(db));
  const g = await team.guidance({ userId: "kim", token: "tok-kim" });
  assert.match(g ?? "", /\[역할 특징: 직원\]/);
});

test("set_role_rules: 대표·관리자만, add/remove/replace/note/reset, 저장 직후 반영", async () => {
  const db = seeded();
  const staff = await connectAs(db, "kim");
  assert.match(await staff.call("office_team", { action: "set_role_rules", role: "staff", traits: ["risk_summary"] }), /\[NOT_ALLOWED\] 역할별 특징은 대표·관리자만/);
  assert.equal(db.offices.o1.role_rules, undefined);

  const boss = await connectAs(db, "boss");
  assert.match(await boss.call("office_team", { action: "set_role_rules" }), /\[NEEDS_INPUT\] 어느 역할[\s\S]*staff: 직원/);
  assert.match(await boss.call("office_team", { action: "set_role_rules", role: "staff" }), /\[NEEDS_INPUT\][\s\S]*hometax_path[\s\S]*현재 직원 특징/);

  // add (기본): 기본값 위에 더한다
  const added = await boss.call("office_team", { action: "set_role_rules", role: "staff", traits: ["risk_summary", "review_flag"] });
  assert.match(added, /직원 역할 특징을 저장했습니다[\s\S]*결론·리스크/);
  assert.deepEqual((db.offices.o1.role_rules as Record<string, { traits: string[] }>).staff.traits, [...DEFAULT_ROLE_RULES.staff.traits, "risk_summary"]);

  // remove + note
  await boss.call("office_team", { action: "set_role_rules", role: "staff", traits: ["no_fee", "step_calc"], mode: "remove", note: "급여 계산은 4대보험까지" });
  const s = (db.offices.o1.role_rules as Record<string, { traits: string[]; note: string }>).staff;
  assert.ok(!s.traits.includes("no_fee") && !s.traits.includes("step_calc"));
  assert.equal(s.note, "급여 계산은 4대보험까지");

  // replace (대표 역할) → 대표 본인 my_guidelines에 바로 반영 (캐시 비움)
  await boss.call("my_guidelines"); // 캐시 채우기
  await boss.call("office_team", { action: "set_role_rules", role: "owner", traits: ["hometax_path"], mode: "replace" });
  const mine = await boss.call("my_guidelines");
  assert.match(mine, /\[역할 특징: 대표\]\n- 홈택스·위택스/);
  assert.doesNotMatch(mine, /첫머리에 3줄로 요약/);

  // reset: 키를 지워 기본값으로
  const reset = await boss.call("office_team", { action: "set_role_rules", role: "staff", reset: true });
  assert.match(reset, /기본값으로 되돌렸습니다[\s\S]*'담당 세무사 검토 필요'/);
  assert.ok(!("staff" in (db.offices.o1.role_rules ?? {})));
  assert.ok("owner" in (db.offices.o1.role_rules ?? {}));

  // 직원이 새로 연결하면 되돌린 기본값 (메모도 사라짐)
  const staff2 = await connectAs(db, "kim");
  const g2 = await staff2.call("my_guidelines");
  assert.match(g2, /\[역할 특징: 직원\][\s\S]*'담당 세무사 검토 필요'/);
  assert.doesNotMatch(g2, /급여 계산은/);
});

test("set_role_rules: 대표 역할은 초대·구성원 역할로 줄 수 없다", async () => {
  const db = seeded();
  const boss = await connectAs(db, "boss");
  assert.match(await boss.call("office_team", { action: "invite", name: "이직원", role: "owner" }), /\[BAD_INPUT\] 대표 자리는/);
  assert.match(await boss.call("office_team", { action: "update_member", member: "김직원", role: "owner" }), /\[NOT_ALLOWED\] 대표 역할은/);
});
