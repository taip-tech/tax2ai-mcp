// 세무일정 도구: D-day, 휴일 순연 표시, ★ 관련 일정, 구독 주소, .ics

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadSettings } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { dday, subscribeUrl } from "../src/tools/calendarTools.ts";
import { connectAs, emptyDb } from "./fakeSupabase.ts";

// 한국 시간 2026-12-01 09:00
const NOW = new Date("2026-12-01T00:00:00Z");

async function local() {
  const dir = await mkdtemp(join(tmpdir(), "tax2ai-cal-"));
  const server = buildServer(loadSettings({ PROFILE_FILE: join(dir, "p.json") }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) =>
    ((await client.callTool({ name, arguments: args })).content as { text: string }[]).map((c) => c.text).join("\n");
}

test("D-day 표기와 구독 주소 조립", () => {
  assert.equal(dday(0), "D-day");
  assert.equal(dday(9), "D-9");
  assert.equal(dday(-2), "D+2(지남)");
  assert.equal(subscribeUrl("https://tax2.ai/", [], [], true), "https://tax2.ai/tax-calendar.ics");
  assert.equal(subscribeUrl("https://tax2.ai", ["medical", "rental"], ["bookkeeping"], false), "https://tax2.ai/tax-calendar.ics?seg=medical,rental&prac=bookkeeping&local=0");
});

test("tax_calendar: 기본 2개월, 월별 묶음·D-day·순연 표시, 프로필 없으면 ★ 안내", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const call = await local();
  const out = await call("tax_calendar");
  assert.match(out, /■ 2026년 12월\n- 12월 10일\(목\) D-9 \[원천세\] 원천세 신고·납부 — /);
  assert.match(out, /■ 2027년 1월[\s\S]*1월 11일\(월\) D-41 \[원천세\] 원천세 신고·납부 \(반기납부자 포함\) \(휴일로 1월 10일\(일\)에서 순연\)/);
  assert.doesNotMatch(out, /2027년 2월/);
  assert.match(out, /office_profile\)하면 관련 일정에 ★/);
  assert.match(out, /캘린더 구독\(자동 갱신\): https:\/\/tax2\.ai\/tax-calendar\.ics\n/);
  assert.match(out, /Google Calendar/);
  assert.doesNotMatch(out, /음력 공휴일/); // 2026·2027년은 휴일표 있음

  const noLocal = await call("tax_calendar", { month: "2026-12", includeLocal: false });
  assert.doesNotMatch(noLocal, /\[지방세\]/);
  assert.match(noLocal, /tax-calendar\.ics\?local=0/);

  const later = await call("tax_calendar", { month: "2031-01" });
  assert.match(later, /2031년은 설·추석 등 음력 공휴일이 반영되지 않아/);
});

test("tax_calendar: 사무소 고객층으로 ★·구독 주소, onlyRelevant, ics", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const db = emptyDb();
  db.offices.o1 = { id: "o1", name: "한빛", profile: { clientSegments: ["medical"], practiceAreas: ["bookkeeping"] }, invite_code: "X" };
  db.members.push({ office_id: "o1", user_id: "kim", role: "staff" });
  const { call } = await connectAs(db, "kim");
  const out = await call("tax_calendar", { month: "2027-02" });
  assert.match(out, /★ = 사무소 고객층·주력 업무 관련 일정/);
  assert.match(out, /★ 2월 10일\(수\) D-71 \[소득세\] 면세사업자 사업장현황신고/);
  assert.match(out, /tax-calendar\.ics\?seg=medical&prac=bookkeeping/);

  const ics = await call("tax_calendar", { month: "2027-02", format: "ics" });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270210/);
  assert.match(ics, /END:VCALENDAR\r\n/);
});
