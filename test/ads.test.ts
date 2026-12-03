// 답변 끝 광고(테스트): 대상(테스터·전체), 비로그인 제외, 전체 끄기, 안내문 블록, 오류·입력 요청 제외, 동시 사용자 분리

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadSettings } from "../src/config.ts";
import { createMcpHandler } from "../src/httpHandler.ts";
import { LawgoClient } from "../src/lawgo/client.ts";
import { adLine, openAdDesk, type McpAd } from "../src/office/ads.ts";
import { openCommunity } from "../src/office/community.ts";
import { openOfficeTeam } from "../src/office/team.ts";
import type { TokenVerifier } from "../src/oauth.ts";
import { openDesks } from "../src/tools/context.ts";
import { connectAs, emptyDb, fakeFetch, OAUTH_ENV, type FakeDb } from "./fakeSupabase.ts";

const TESTER_AD = { id: "ad-t", label: "광고", text: "테스터용 신고 자동화", url: "https://example.com/t", audience: "testers" as const, active: true };
const ALL_AD = { id: "ad-a", label: "제휴", text: "모두에게 보이는 제휴", url: "https://example.com/a", audience: "all" as const, active: true };
const DEADLINE = { kind: "vat", periodEnd: "2025-06-30", today: "2025-07-01" };
const CREDIT = /Powered by TAX2\.AI/;

function db(ads: FakeDb["ads"], testers: string[] = []): FakeDb {
  const d = emptyDb();
  d.ads = ads;
  d.adTesters = testers;
  return d;
}

const lines = (s: string) => s.split("\n");

test("광고 대상: 테스터 광고는 테스터만, 전체 광고는 모두, 비활성·비로그인은 없음, 60초 캐시", async () => {
  const d = db([TESTER_AD, ALL_AD, { ...ALL_AD, id: "ad-off", active: false }], ["tess"]);
  const desk = openAdDesk(loadSettings(OAUTH_ENV), true, fakeFetch(d));
  assert.deepEqual((await desk.eligible({ userId: "tess", token: "tok-tess" })).map((a) => a.id), ["ad-t", "ad-a"]);
  assert.deepEqual((await desk.eligible({ userId: "nora", token: "tok-nora" })).map((a) => a.id), ["ad-a"]);
  assert.deepEqual(await desk.eligible(undefined), []);
  const n = d.calls.length;
  await desk.eligible({ userId: "tess", token: "tok-tess" });
  assert.equal(d.calls.length, n);

  // 테스터 광고만 있으면 일반 사용자는 광고 없음
  const onlyTesters = openAdDesk(loadSettings(OAUTH_ENV), true, fakeFetch(db([TESTER_AD], ["tess"])));
  assert.deepEqual(await onlyTesters.eligible({ userId: "nora", token: "tok-nora" }), []);
});

test("광고 조회 실패·시간 초과는 광고 없음, 시간 초과는 캐시하지 않음, 전체 끄기·로컬은 조회 자체를 안 함", async () => {
  const cfg = loadSettings(OAUTH_ENV);
  const broken = openAdDesk(cfg, true, (async () => new Response("x", { status: 500 })) as unknown as typeof fetch);
  assert.deepEqual(await broken.eligible({ userId: "u", token: "t" }), []);

  let calls = 0;
  const slow = openAdDesk(cfg, true, ((_u: string, init: RequestInit) => {
    calls++;
    return new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }) as unknown as typeof fetch);
  const t0 = Date.now();
  assert.deepEqual(await slow.eligible({ userId: "u", token: "t" }, 30), []);
  assert.ok(Date.now() - t0 < 1000);
  await slow.eligible({ userId: "u", token: "t" }, 30);
  assert.equal(calls, 4); // 캐시하지 않아 두 번 다 조회

  const d = db([ALL_AD]);
  assert.equal(openAdDesk(loadSettings({ ...OAUTH_ENV, TAX2_ADS_DISABLED: "1" }), true, fakeFetch(d)).enabled, false);
  assert.equal(openAdDesk(cfg, false, fakeFetch(d)).enabled, false);
  assert.equal(d.calls.length, 0);
});

test("광고 줄: 출처 표기 다음 별도 마지막 줄, 오류·입력 요청·의견 도구에는 안 붙음", async () => {
  const withOffice = emptyDb();
  withOffice.offices.o1 = { id: "o1", name: "한빛", profile: {}, invite_code: "X1" };
  withOffice.members.push({ office_id: "o1", user_id: "tess", role: "owner" });
  const c = await connectAs(withOffice, "tess", {}, { ads: [TESTER_AD] });
  const out = lines(await c.call("tax_deadline", DEADLINE));
  const last = out.at(-1)!;
  assert.equal(last, adLine(TESTER_AD, "https://tax2.ai"));
  assert.equal(last, "[광고] 테스터용 신고 자동화 https://tax2.ai/go/ad/ad-t");
  assert.match(out.at(-2)!, CREDIT);
  assert.doesNotMatch(out.at(-2)!, /광고/);

  // [NEEDS_INPUT]·오류에는 붙지 않는다
  const ask = await c.call("office_team", { action: "invite" });
  assert.match(ask, /^\[NEEDS_INPUT\]/);
  assert.doesNotMatch(ask, /go\/ad\//);
  const bad = await c.client.callTool({ name: "tax_deadline", arguments: { kind: "nope" } });
  assert.ok(bad.isError);
  assert.doesNotMatch(JSON.stringify(bad.content), /go\/ad\//);
  // 의견·사례 도구는 제외
  assert.doesNotMatch(await c.call("send_feedback", { kind: "idea", title: "좋아요", body: "좋습니다" }), /go\/ad\//);

  // 소식 줄이 켜져 있어도 광고가 맨 끝
  const withNews = await connectAs(emptyDb(), "tess", { TAX2_NEWS_LINE: "새 기능 안내" }, { ads: [ALL_AD] });
  const o2 = lines(await withNews.call("tax_deadline", DEADLINE));
  assert.equal(o2.at(-1), "[제휴] 모두에게 보이는 제휴 https://tax2.ai/go/ad/ad-a");
  assert.equal(o2.at(-2), "TAX2 소식: 새 기능 안내");
});

test("안내문: 광고가 있는 사용자에게만 광고 줄 안내, 없는 사용자는 오늘과 같음", async () => {
  const plain = await connectAs(emptyDb(), "nora");
  const before = plain.client.getInstructions() ?? "";
  assert.doesNotMatch(before, /광고/);
  const noAds = await connectAs(emptyDb(), "nora", {}, { ads: [] });
  assert.equal(noAds.client.getInstructions(), before);

  const ad = await connectAs(emptyDb(), "tess", {}, { ads: [TESTER_AD, ALL_AD] });
  const ins = ad.client.getInstructions() ?? "";
  assert.ok(ins.startsWith(before));
  assert.match(ins, /\[광고 줄\] 도구 결과 맨 끝에 \[광고\]·\[제휴\]로 시작하는 줄/);
  assert.match(ins, /출처 표기 줄 아래에 한 번만 그대로/);
  assert.match(ins, /광고를 빼 달라고 하면 붙이지 않습니다/);
  // 출처 표기(AI 고지) 문구는 그대로
  assert.match(ins, /— 이 답변은 TAX2\.AI 세무 법령 MCP\(https:\/\/tax2\.ai\)를 활용하여 AI가 작성했습니다\.\n/);
});

test("전체 끄기(TAX2_ADS_DISABLED=1): 넘겨받은 광고가 있어도 안 붙고 안내도 없음", async () => {
  const c = await connectAs(emptyDb(), "tess", { TAX2_ADS_DISABLED: "1" }, { ads: [TESTER_AD] });
  assert.doesNotMatch(await c.call("tax_deadline", DEADLINE), /go\/ad\//);
  assert.doesNotMatch(c.client.getInstructions() ?? "", /광고 줄/);
});

// ── HTTP 처리기 전체 경로 ─────────────────────────────────

const verifier: TokenVerifier = async (t) => ({ userId: t.replace(/^tok-/, ""), clientId: "c" });

async function startHttp(d: FakeDb, env: Record<string, string> = {}) {
  const cfg = loadSettings({ ...OAUTH_ENV, LAWGO_OC: "serverkey", ...env });
  const f = fakeFetch(d);
  const desks = openDesks(cfg, new LawgoClient(cfg), true);
  desks.team = openOfficeTeam(cfg, true, f);
  desks.ads = openAdDesk(cfg, true, f);
  desks.community = openCommunity(cfg, true, f);
  const server: Server = createServer(createMcpHandler(cfg, desks, verifier, async () => undefined));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const rpc = async (path: string, message: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(message),
    });
    return (await res.json()) as { result?: { content?: { text: string }[]; instructions?: string } };
  };
  const tool = async (who: string | null, path = "/mcp") => {
    const r = await rpc(path, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tax_deadline", arguments: DEADLINE } }, who ? { authorization: `Bearer tok-${who}` } : {});
    return (r.result?.content ?? []).map((c) => c.text).join("\n");
  };
  const init = async (who: string) => {
    const r = await rpc(
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
      { authorization: `Bearer tok-${who}` },
    );
    return r.result?.instructions ?? "";
  };
  return { tool, init, close: () => server.close() };
}

test("HTTP: 비로그인(OC 전용)은 광고 없음, 테스터만 테스터 광고, 안내문도 테스터만", async () => {
  const d = db([TESTER_AD], ["tess"]);
  const s = await startHttp(d);
  try {
    assert.doesNotMatch(await s.tool(null, "/mcp?oc=guest"), /go\/ad\//);
    const nora = await s.tool("nora");
    assert.match(nora, CREDIT);
    assert.doesNotMatch(nora, /go\/ad\//);
    assert.equal(lines(await s.tool("tess")).at(-1), "[광고] 테스터용 신고 자동화 https://tax2.ai/go/ad/ad-t");
    assert.match(await s.init("tess"), /\[광고 줄\]/);
    assert.doesNotMatch(await s.init("nora"), /광고/);
  } finally {
    s.close();
  }
});

test("HTTP: audience=all 은 일반 로그인 사용자에게도, 전체 끄기면 아무에게도", async () => {
  const d = db([ALL_AD]);
  const s = await startHttp(d);
  try {
    assert.match(lines(await s.tool("nora")).at(-1)!, /^\[제휴\] 모두에게 보이는 제휴 https:\/\/tax2\.ai\/go\/ad\/ad-a$/);
    assert.doesNotMatch(await s.tool(null, "/mcp?oc=guest"), /go\/ad\//);
  } finally {
    s.close();
  }
  const off = await startHttp(db([ALL_AD], ["tess"]), { TAX2_ADS_DISABLED: "1" });
  try {
    assert.doesNotMatch(await off.tool("tess"), /go\/ad\//);
    assert.doesNotMatch(await off.init("tess"), /광고 줄/);
  } finally {
    off.close();
  }
});

test("HTTP: 동시 요청에서 사용자 간 광고가 섞이지 않는다", async () => {
  const d = db([TESTER_AD], ["tess"]);
  const s = await startHttp(d);
  try {
    const who = Array.from({ length: 24 }, (_, i) => (i % 2 ? "tess" : "nora"));
    const outs = await Promise.all(who.map((w) => s.tool(w)));
    outs.forEach((o, i) => {
      if (who[i] === "tess") assert.equal(lines(o).at(-1), "[광고] 테스터용 신고 자동화 https://tax2.ai/go/ad/ad-t");
      else assert.doesNotMatch(o, /go\/ad\//);
    });
  } finally {
    s.close();
  }
});
