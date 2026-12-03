// 세무사 소개 페이지: 한 항목씩 묻기, 건너뛰기, 공개 검증, 주소 중복, 광고 표현 주의

import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanAdvisorData } from "../src/office/advisorPage.ts";
import { nextMissing } from "../src/tools/introTools.ts";
import { buildServer } from "../src/server.ts";
import { loadSettings } from "../src/config.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { connectAs, emptyDb } from "./fakeSupabase.ts";

test("다음 질문 순서: STEPS 순서, 건너뛴 항목은 넘어감", () => {
  assert.equal(nextMissing({}), "name");
  assert.equal(nextMissing({ name: "김", title: "대표세무사", officeName: "가" }), "headline");
  assert.equal(nextMissing({ name: "김" }, ["title", "officeName", "headline", "bio"]), "specialties");
  assert.deepEqual(cleanAdvisorData({ name: "  김하늘 ", junk: 1, contact: { email: "bad" } }), { name: "김하늘" });
});

test("intro_page: 한 항목씩 묻고, 공개 전 검증 후 공개", async () => {
  const db = emptyDb();
  const { call } = await connectAs(db, "kim");

  const first = await call("intro_page");
  assert.match(first, /비공개\(작성 중\)/);
  assert.match(first, /\[NEEDS_INPUT\][\s\S]*인자 `name`/);
  assert.equal((first.match(/^Q\d\./gm) ?? []).length, 1); // 한 번에 하나만
  assert.match(first, /mypage\/intro 의 '사진' 단계/);
  assert.match(first, /https:\/\/tax2\.ai\/intro\/sample/);

  const second = await call("intro_page", { name: "김하늘", title: "대표세무사", officeName: "하늘세무회계" });
  assert.match(second, /저장했습니다/);
  assert.match(second, /인자 `headline`/);
  assert.deepEqual((db.advisor.kim.data as Record<string, unknown>).name, "김하늘");

  // 필수 항목이 빠진 채 공개 요청 → 막고 빠진 항목 안내
  const early = await call("intro_page", { headline: "병의원 세무 100% 환급 보장", publish: true });
  assert.match(early, /아직 공개할 수 없습니다. 빠진 항목: 전문분야, 연락처\(전화·이메일·카카오톡 중 하나\), 페이지 주소\(slug\)/);
  assert.match(early, /광고 표현 주의[\s\S]*결과를 보장하는 표현/);
  assert.equal(db.advisor.kim.published, false);

  const skipBio = await call("intro_page", { skip: ["bio"] });
  assert.match(skipBio, /인자 `specialties`[\s\S]*병의원 세무  \[병의원 세무\]/);

  const contactQ = await call("intro_page", {
    specialties: ["병의원 세무"],
    contact: { phone: "02-000-0000" },
    skip: ["bio", "services", "career", "education", "certifications", "activities", "ctaLabel"],
  });
  assert.match(contactQ, /인자 `theme`[\s\S]*클래식 네이비[\s\S]*\[classic\]/);

  const slugQ = await call("intro_page", { theme: "warm", skip: ["bio", "services", "career", "education", "certifications", "activities", "ctaLabel"] });
  assert.match(slugQ, /인자 `slug`/);

  // 잘못된 주소·이미 쓰는 주소
  assert.match(await call("intro_page", { slug: "Ab" }), /주소 'ab'는 쓸 수 없습니다/);
  assert.match(await call("intro_page", { slug: "sample" }), /이 주소는 쓸 수 없습니다/);
  db.takenSlugs.push("haneul");
  const taken = await call("intro_page", { slug: "haneul", publish: true });
  assert.match(taken, /'haneul' 주소는 이미 다른 분이 쓰고 있습니다/);
  assert.equal(db.advisor.kim.slug, null);
  assert.equal(db.advisor.kim.published, false);

  const done = await call("intro_page", { slug: "kim-haneul", publish: true });
  assert.match(done, /공개 중/);
  assert.match(done, /페이지 주소: https:\/\/tax2\.ai\/intro\/kim-haneul/);
  assert.doesNotMatch(done, /NEEDS_INPUT/);
  assert.deepEqual(
    { slug: db.advisor.kim.slug, published: db.advisor.kim.published, theme: db.advisor.kim.theme },
    { slug: "kim-haneul", published: true, theme: "warm" },
  );

  // 연락처는 키별로 합치고, 배열은 통째로 바꾼다
  await call("intro_page", { contact: { email: "a@b.co" }, specialties: ["양도소득세", "상속·증여세"] });
  const data = db.advisor.kim.data as { contact: Record<string, string>; specialties: string[] };
  assert.deepEqual(data.contact, { phone: "02-000-0000", email: "a@b.co" });
  assert.deepEqual(data.specialties, ["양도소득세", "상속·증여세"]);

  const off = await call("intro_page", { publish: false });
  assert.match(off, /비공개/);
  assert.equal(db.advisor.kim.published, false);
});

test("intro_page: 로그인하지 않으면 안내만", async () => {
  const server = buildServer(loadSettings({}));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const r = (await client.callTool({ name: "intro_page", arguments: {} })).content as { text: string }[];
  assert.match(r[0].text, /\[PROFILE_UNAVAILABLE\][\s\S]*mypage\/intro/);
});
