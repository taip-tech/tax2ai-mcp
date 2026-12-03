// 도구 세부 설정: 정리·기본값, 끈 도구 미등록, 환율·공시가격·세무일정 기본값 적용

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadSettings } from "../src/config.ts";
import { FxDesk, type FxFetcher } from "../src/fx/smbs.ts";
import { LawgoClient } from "../src/lawgo/client.ts";
import { openOfficeTeam } from "../src/office/team.ts";
import { cleanToolPrefs, DEFAULT_TOOL_PREFS, effectiveToolPrefs, type ToolPrefs } from "../src/office/toolPrefs.ts";
import { buildServer } from "../src/server.ts";
import { openDesks } from "../src/tools/context.ts";
import { isoOf, pickAsOf, pyeongSuffix } from "../src/tools/realtyTools.ts";
import { connectAs, emptyDb, fakeFetch, OAUTH_ENV } from "./fakeSupabase.ts";

test("cleanToolPrefs: 모르는 키·범위 밖 값은 버린다, effective는 기본값을 채운다", () => {
  const c = cleanToolPrefs({
    disabled: ["fx", "fx", "nope", 3],
    fx: { holiday: "weird", rounding: "round", currencies: ["USD", "usd", "JPY", "USD"], notes: "no" },
    realty: { basis: "year", years: 7, pyeong: true },
    calendar: { months: 6, onlyRelevant: true, includeLocal: "x" },
    extra: 1,
  });
  assert.deepEqual(c, {
    disabled: ["fx"],
    fx: { rounding: "round", currencies: ["USD", "JPY"] },
    realty: { basis: "year", pyeong: true },
    calendar: { months: 6, onlyRelevant: true },
  });
  assert.deepEqual(cleanToolPrefs(null), {});
  assert.deepEqual(cleanToolPrefs([1, 2]), {});

  const e = effectiveToolPrefs(c);
  assert.equal(e.fx.holiday, "previous");
  assert.equal(e.fx.rounding, "round");
  assert.deepEqual(e.fx.currencies, ["USD", "JPY"]);
  assert.equal(e.realty.years, 0);
  assert.equal(e.calendar.includeLocal, true);
  const d = effectiveToolPrefs(undefined);
  assert.deepEqual(d.disabled, []);
  assert.deepEqual(d.fx.currencies, DEFAULT_TOOL_PREFS.fx.currencies);
  assert.notEqual(d.fx.currencies, DEFAULT_TOOL_PREFS.fx.currencies); // 복사본
});

test("끈 도구 그룹은 등록하지 않고 안내문·my_guidelines에 표시", async () => {
  const prefs = effectiveToolPrefs({ disabled: ["fx", "hiring"], fx: { rounding: "round" } } as ToolPrefs);
  const db = emptyDb();
  const s = await connectAs(db, "kim", {}, { toolPrefs: prefs });
  const names = (await s.client.listTools()).tools.map((t) => t.name);
  assert.ok(!names.includes("exchange_rate"));
  assert.ok(!names.includes("draft_job_posting") && !names.includes("check_job_posting"));
  assert.ok(names.includes("public_price") && names.includes("tax_calendar"));
  const called = await s.client.callTool({ name: "exchange_rate", arguments: { dates: ["2026-11-20"] } }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
  assert.equal(called.isError, true);
  assert.match(s.client.getInstructions() ?? "", /\[꺼 둔 도구\][^\n]*외국환 환율\(exchange_rate\)[^\n]*mypage\/office#tools/);

  const g = await s.call("my_guidelines");
  assert.match(g, /\[도구 기본값\]/);
  assert.match(g, /원 미만 반올림/);
  assert.match(g, /꺼 둔 도구: 외국환 환율\(exchange_rate\) · 채용공고\(draft_job_posting, check_job_posting\)/);
  assert.match(g, /변경: https:\/\/tax2\.ai\/mypage\/office#tools/);

  // 기본(설정 없음)은 모두 켬
  const plain = await connectAs(db, "kim");
  assert.ok((await plain.client.listTools()).tools.some((t) => t.name === "exchange_rate"));
  assert.doesNotMatch(plain.client.getInstructions() ?? "", /꺼 둔 도구/);
});

test("저장소에서 도구 설정 읽기: 60초 캐시, 실패하면 기본값", async () => {
  const cfg = loadSettings(OAUTH_ENV);
  const db = emptyDb();
  db.toolPrefs.kim = { disabled: ["lesson"], calendar: { months: 3 } };
  const team = openOfficeTeam(cfg, true, fakeFetch(db));
  const p = await team.toolPrefs({ userId: "kim", token: "tok-kim" });
  assert.deepEqual(p.disabled, ["lesson"]);
  assert.equal(p.calendar.months, 3);
  const n = db.calls.length;
  await team.toolPrefs({ userId: "kim", token: "tok-kim" });
  assert.equal(db.calls.length, n);
  assert.deepEqual((await team.toolPrefs({ userId: "lee", token: "tok-lee" })).disabled, []);
  const broken = openOfficeTeam(cfg, true, (async () => new Response("x", { status: 500 })) as unknown as typeof fetch);
  assert.deepEqual(await broken.toolPrefs({ userId: "kim", token: "t" }), effectiveToolPrefs(undefined));
  const local = openOfficeTeam(loadSettings({}), false);
  assert.deepEqual(await local.toolPrefs({ userId: "kim", token: "t" }), effectiveToolPrefs(undefined));
});

test("HTTP: 로그인 사용자의 tools/list에서 끈 도구가 빠진다 (initialize가 아닌 요청에도 적용)", async () => {
  const { createServer } = await import("node:http");
  const { createMcpHandler } = await import("../src/httpHandler.ts");
  const cfg = loadSettings({ ...OAUTH_ENV, LAWGO_OC: "k" });
  const db = emptyDb();
  db.toolPrefs.kim = { disabled: ["fx", "realty"] };
  const desks = openDesks(cfg, new LawgoClient(cfg), true);
  desks.team = openOfficeTeam(cfg, true, fakeFetch(db));
  const server = createServer(createMcpHandler(cfg, desks, async (t: string) => ({ userId: t.replace("tok-", ""), clientId: "c" }), async () => undefined));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const list = async (who: string) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer tok-${who}`, "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    const body = (await res.json()) as { result?: { tools: { name: string }[] } };
    return body.result?.tools.map((t) => t.name) ?? [];
  };
  try {
    const kim = await list("kim");
    assert.ok(kim.length > 10);
    assert.ok(!kim.includes("exchange_rate") && !kim.includes("public_price"));
    assert.ok((await list("lee")).includes("exchange_rate"));
  } finally {
    server.close();
  }
});

// ── 환율 ───────────────────────────────────────────────

const FRI = "?test0=test&updown=0&USD=1,343.90&updown1=0&&diff1 =.3&JPY=844.37&updown2=0&&diff2 =.96&EUR=1,475.06&updown3=0&&diff3 =2.34&loading=ok&";
const EMPTY = "?test0=test&updown=0&loading=ok&";
const fxFetch: FxFetcher = async (url) => {
  const d = new URL(url).searchParams.get("tr_date")!;
  return { ok: true, status: 200, text: async () => (d === "2026-11-20" || d === "2026-11-19" ? FRI : EMPTY) };
};

async function fxCall(prefs?: ToolPrefs) {
  const cfg = { ...loadSettings({}), oc: "tester" };
  const desks = openDesks(cfg, new LawgoClient(cfg), false, new FxDesk(fxFetch, () => new Date("2026-11-26T03:00:00Z")));
  const server = buildServer(desks, prefs ? { toolPrefs: effectiveToolPrefs(prefs) } : {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (args: Record<string, unknown>) => ((await client.callTool({ name: "exchange_rate", arguments: args })).content as { text: string }[]).map((c) => c.text).join("\n");
}

test("exchange_rate: rounding·holiday는 인자 → 사용자 설정 → 기본값, notes=false면 유의사항 생략, 여러 날짜 기본 통화", async () => {
  const row = { rows: [{ date: "2026-11-20", currency: "USD", amount: 1000.5, ref: "A2" }] };
  // 1000.5 × 1343.90 = 1,344,571.95
  assert.match(await (await fxCall())(row), /\| 1,344,571 \|[\s\S]*원 미만 절사/);
  const rounder = await fxCall({ fx: { rounding: "round", notes: false } });
  const r = await rounder(row);
  assert.match(r, /\| 1,344,572 \|[\s\S]*원 미만 반올림/);
  assert.doesNotMatch(r, /세무 적용 시 확인/);
  assert.match(await rounder({ ...row, rounding: "floor" }), /\| 1,344,571 \|/); // 대화에서 말한 값이 우선

  const blank = await fxCall({ fx: { holiday: "none" } });
  assert.match(await blank({ rows: [{ date: "2026-11-21", currency: "USD", amount: 1 }] }), /고시 없음/);
  assert.match(await blank({ rows: [{ date: "2026-11-21", currency: "USD", amount: 1 }], holiday: "previous" }), /2026-11-20\*/);

  const two = await fxCall({ fx: { currencies: ["EUR", "USD"] } });
  const t = await two({ dates: ["2026-11-19", "2026-11-20"] });
  assert.match(t, /\| 날짜 \| 적용 고시일 \| EUR \| USD \|/);
  assert.match(t, /세무 적용 시 확인/);
});

// ── 공시가격 ───────────────────────────────────────────

test("공시가격 평가기준일 선택: notice(공시일 기준, 공시 전이면 직전)·year, 공시일 없으면 기준일", () => {
  assert.equal(isoOf("2026.1.1"), "2026-01-01");
  assert.equal(isoOf("2026.04.30"), "2026-04-30");
  assert.equal(isoOf("20260626"), "2026-06-26");
  assert.equal(isoOf(""), undefined);

  const land = [
    { year: "2026", baseDate: "2026.01.01", noticeDate: "2026.04.30" },
    { year: "2025", baseDate: "2025.01.01", noticeDate: "2025.04.30" },
    { year: "2024", baseDate: "2024.01.01", noticeDate: "2024.04.30" },
  ];
  const before = pickAsOf(land, "2026-03-15", "notice");
  assert.equal(before.row?.year, "2025");
  assert.match(before.reason, /공시일 2025\.04\.30/);
  assert.match(before.reason, /2026년 가격은 공시일 2026\.04\.30 평가기준일 이후라 직전 가격/);
  assert.equal(pickAsOf(land, "2026-04-30", "notice").row?.year, "2026"); // 공시 당일은 적용
  assert.equal(pickAsOf(land, "2026-12-31", "notice").row?.year, "2026");
  const byYear = pickAsOf(land, "2026-03-15", "year");
  assert.equal(byYear.row?.year, "2026");
  assert.match(byYear.reason, /2026년 공시가격/);
  assert.equal(pickAsOf(land, "2023-06-01", "notice").row, undefined);
  assert.match(pickAsOf(land, "2027-02-01", "year").reason, /2027년 공시가격이 없습니다/);

  // 공동주택: 기준일 '2026.1.1', 공시일 6월
  const apt = [
    { baseDate: "2026.1.1", noticeDate: "2026.06.26" },
    { baseDate: "2025.1.1", noticeDate: "2025.06.26" },
  ];
  assert.equal(pickAsOf(apt, "2026-05-01", "notice").row?.baseDate, "2025.1.1");
  // 개별주택: 공시일이 없으면 기준일로 판단하고 그 사실을 알린다
  const house = [{ baseDate: "2026.01.01" }, { baseDate: "2025.01.01" }];
  const h = pickAsOf(house, "2026-03-01", "notice");
  assert.equal(h.row?.baseDate, "2026.01.01");
  assert.match(h.reason, /공시일 정보 없음 → 기준일로 판단/);

  assert.equal(pyeongSuffix(84.97, true), " (25.70평)");
  assert.equal(pyeongSuffix("59.4", true), " (17.97평)");
  assert.equal(pyeongSuffix("59.4", false), "");
  assert.equal(pyeongSuffix("", true), "");
});

test("tax_calendar: 인자가 없으면 사용자 설정(지방세 제외)", async () => {
  const db = emptyDb();
  const s = await connectAs(db, "x", {}, { toolPrefs: effectiveToolPrefs({ calendar: { includeLocal: false } }) });
  const out = await s.call("tax_calendar", { month: "2026-12" });
  assert.doesNotMatch(out, /\[지방세\]/);
  assert.match(out, /local=0/);
  assert.match(await s.call("tax_calendar", { month: "2026-12", includeLocal: true }), /\[지방세\]/);
});
