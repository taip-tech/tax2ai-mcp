// 기능개선 요청·사례 공유: 비로그인 거절, 하나씩 묻기, 저장 전 가리기, 미리보기 → 확인 저장, 허용된 열만 insert

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadSettings } from "../src/config.ts";
import { createMcpHandler } from "../src/httpHandler.ts";
import { openCommunity, redactText } from "../src/office/community.ts";
import type { TokenVerifier } from "../src/oauth.ts";
import { openDesks } from "../src/tools/context.ts";
import { connectAs, emptyDb, OAUTH_ENV } from "./fakeSupabase.ts";

const FEEDBACK_COLS = ["kind", "title", "body", "tool", "source"];
const CASE_COLS = ["title", "category", "summary", "body", "tools", "redactions", "source", "author_label", "share_ok"];

test("redactText: 번호 형식은 가리고 날짜는 두며 개수를 센다", () => {
  const r = redactText("주민 900101-1234567, 전화 010-1234-5678, 계좌 110-123-456789, 사업자 123-45-67890, a@b.co, 기준일 2026-11-30");
  assert.equal(r.text, "주민 [주민번호], 전화 [전화번호], 계좌 [계좌번호], 사업자 [사업자번호], [이메일], 기준일 2026-11-30");
  assert.deepEqual(r.counts, { rrn: 1, brn: 1, email: 1, phone: 1, account: 1 });
});

test("비로그인·로컬 연결은 친절히 로그인 안내", async () => {
  // 로컬(stdio) 서버
  const { buildServer } = await import("../src/server.ts");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const server = buildServer(loadSettings({}));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const r = await client.callTool({ name: "send_feedback", arguments: { kind: "idea", title: "제목", body: "내용" } });
  assert.match((r.content as { text: string }[])[0].text, /^\[PROFILE_UNAVAILABLE\] .*TAX2 로그인/);

  // HTTP 비회원(OC 전용)
  const cfg = loadSettings({ ...OAUTH_ENV, LAWGO_OC: "k" });
  const verifier: TokenVerifier = async (t) => ({ userId: t, clientId: "c" });
  const http: Server = createServer(createMcpHandler(cfg, openDesks(cfg, undefined, true), verifier, async () => undefined));
  await new Promise<void>((res) => http.listen(0, "127.0.0.1", res));
  try {
    const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp?oc=guest`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "share_case", arguments: { title: "제목", category: "calc", body: "본문", confirm: true } } }),
    });
    assert.match(await res.text(), /PROFILE_UNAVAILABLE.*TAX2 로그인/);
  } finally {
    http.close();
  }
});

test("send_feedback: 종류 → 제목 → 내용 순서로 하나씩 묻고, 가린 뒤 허용된 열만 저장", async () => {
  const db = emptyDb();
  const c = await connectAs(db, "u1");
  assert.match(await c.call("send_feedback", {}), /^\[NEEDS_INPUT\] 어떤 종류[\s\S]*feature: 기능 추가·개선[\s\S]*bug: 오류/);
  assert.match(await c.call("send_feedback", { kind: "bug" }), /^\[NEEDS_INPUT\] 요청을 한 줄로 요약/);
  assert.match(await c.call("send_feedback", { kind: "bug", title: "환율 오류" }), /^\[NEEDS_INPUT\] 자세한 내용/);
  assert.equal(db.feedback.length, 0);

  const out = await c.call("send_feedback", { kind: "bug", title: "환율 오류 010-9999-8888", body: "고객 연락처 010-1234-5678 로 문의 온 건에서 환율이 틀림", tool: "exchange_rate" });
  assert.match(out, /의견을 접수했습니다[\s\S]*오류·잘못된 답[\s\S]*전화번호 2건[\s\S]*https:\/\/tax2\.ai\/mypage\/mcp-community/);
  assert.equal(db.feedback.length, 1);
  const row = db.feedback[0];
  assert.deepEqual(Object.keys(row).filter((k) => k !== "user_id").sort(), [...FEEDBACK_COLS].sort());
  assert.equal(row.title, "환율 오류 [전화번호]");
  assert.equal(row.body, "고객 연락처 [전화번호] 로 문의 온 건에서 환율이 틀림");
  assert.equal(row.source, "mcp");
  assert.equal(row.tool, "exchange_rate");
  assert.equal(row.user_id, "u1");
});

test("share_case: 하나씩 묻기 → 미리보기(가림·동의 질문) → confirm=true 일 때만 저장", async () => {
  const db = emptyDb();
  const c = await connectAs(db, "u1");
  assert.match(await c.call("share_case", {}), /^\[NEEDS_INPUT\] 사례 제목/);
  assert.match(await c.call("share_case", { title: "의제매입 한도" }), /^\[NEEDS_INPUT\] 어떤 분류[\s\S]*statute: 법령·조문 조사[\s\S]*fx_realty/);
  assert.match(await c.call("share_case", { title: "의제매입 한도", category: "calc" }), /^\[NEEDS_INPUT\] 공유할 본문/);

  const args = {
    title: "음식점 의제매입세액 한도",
    category: "calc",
    summary: "고객A 음식점의 공제 한도를 확인했다. 문의 010-1234-5678",
    body: "Q: 고객A(주민 900101-1234567) 매출 기준 한도는?\nA: 부가가치세법 시행령 제84조 ...",
    tools: ["read_provision", "estimate_tax", "read_provision"],
  };
  const preview = await c.call("share_case", args);
  assert.match(preview, /^\[PREVIEW\]/);
  assert.match(preview, /분류: 계산·기한/);
  assert.match(preview, /\[주민번호\]/);
  assert.doesNotMatch(preview, /900101-1234567|010-1234-5678/);
  assert.match(preview, /자동으로 가린 항목: 주민·외국인등록번호 1건, 전화번호 1건/);
  assert.match(preview, /공개 이름: 익명/);
  assert.match(preview, /게시판 공개 동의: 아직 정하지 않음/);
  assert.match(preview, /\[NEEDS_INPUT\] 이대로 저장할까요\? 이름·상호·주소 등 남은 정보가 있으면 고쳐 달라고 하세요[\s\S]*- 저장[\s\S]*- 고치기/);
  assert.match(preview, /\[NEEDS_INPUT\] 나중에 TAX2 커뮤니티 게시판에[\s\S]*shareOk=true[\s\S]*shareOk=false/);
  assert.equal(db.cases.length, 0);

  // 동의를 정했으면 동의 질문은 다시 묻지 않는다
  const p2 = await c.call("share_case", { ...args, shareOk: true, authorLabel: "서울 세무사" });
  assert.doesNotMatch(p2, /게시판에 이 사례를 보여도/);
  assert.match(p2, /공개 이름: 서울 세무사/);
  assert.equal(db.cases.length, 0);

  const saved = await c.call("share_case", { ...args, shareOk: true, authorLabel: "서울 세무사", confirm: true });
  assert.match(saved, /사례를 저장했습니다[\s\S]*상태: 검토 대기 \(아직 공개되지 않습니다\)[\s\S]*https:\/\/tax2\.ai\/mypage\/mcp-community/);
  assert.equal(db.cases.length, 1);
  const row = db.cases[0];
  assert.deepEqual(Object.keys(row).filter((k) => k !== "user_id").sort(), [...CASE_COLS].sort());
  assert.equal(row.source, "mcp");
  assert.equal(row.share_ok, true);
  assert.equal(row.author_label, "서울 세무사");
  assert.deepEqual(row.tools, ["read_provision", "estimate_tax"]);
  assert.deepEqual(row.redactions, { rrn: 1, phone: 1 });
  assert.doesNotMatch(String(row.body) + String(row.summary), /900101|010-1234/);
  assert.ok(!("status" in row) && !("admin_note" in row));

  // 동의를 안 정한 채 confirm 하면 동의 안 함으로 저장
  await c.call("share_case", { title: "두번째", category: "other", body: "내용", confirm: true });
  assert.equal(db.cases[1].share_ok, false);
  assert.equal(db.cases[1].author_label, "");
});

test("저장소 오류는 [SAVE_FAILED]로 알린다", async () => {
  const c = await connectAs(emptyDb(), "u1");
  const denied = (async () => Response.json({ message: "permission denied for table mcp_feedback", code: "42501" }, { status: 403 })) as unknown as typeof fetch;
  c.desks.community = openCommunity(loadSettings(OAUTH_ENV), true, denied);
  const out = await c.call("send_feedback", { kind: "idea", title: "제목", body: "내용" });
  assert.match(out, /^\[SAVE_FAILED\] 저장하지 못했습니다: permission denied/);
});
