// 세무사 소개 페이지 도구: 대화로 한 항목씩 채우고, 다 채우면 공개한다.
// 웹(tax2.ai/mypage/intro)과 같은 행(advisor_pages)을 쓴다. 사진은 웹에서만 올릴 수 있다.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  adCopyWarnings,
  cleanAdvisorData,
  missingForPublish,
  slugProblem,
  SPECIALTY_SUGGESTIONS,
  STEPS,
  suggestSlug,
  THEMES,
  type AdvisorData,
  type AdvisorTheme,
} from "../office/advisorPage.js";
import { SlugTaken, type AdvisorRow } from "../office/advisorStore.js";
import { ProfileUnavailable } from "../office/profile.js";
import { TeamError } from "../office/rest.js";
import type { Desks } from "./context.js";
import { needsInput, type Question } from "./intake.js";
import { guarded, text } from "./reply.js";

type Field = keyof AdvisorData;

/** 항목별 질문 (STEPS 순서로 하나씩 묻는다) */
const ASK: Record<Field, Omit<Question, "arg">> = {
  name: { ask: "페이지에 표시할 이름은 무엇인가요?", example: "김하늘" },
  title: { ask: "직함은 무엇인가요?", example: "대표세무사" },
  officeName: { ask: "사무소 이름은 무엇인가요?", example: "하늘세무회계" },
  headline: { ask: "이름 아래에 들어갈 한 줄 소개를 알려 주세요 (60자 이내).", example: "병의원·부동산 세무를 15년째 한 길로 돕고 있습니다" },
  bio: { ask: "소개글을 3~5문장으로 알려 주세요. 일하는 방식이나 강점을 담으면 좋습니다.", example: "숫자보다 먼저 사정을 듣고, 선택지마다 세금이 어떻게 달라지는지 표로 보여 드립니다." },
  specialties: { ask: "전문분야를 골라 주세요 (최대 8개, 목록에 없으면 직접 입력).", multi: true },
  services: { ask: "제공하는 업무를 알려 주세요 (업무명과 짧은 설명).", example: '[{"title":"기장·신고대리","desc":"월별 손익 보고와 신고 일정 관리"}]' },
  career: { ask: "주요 경력을 알려 주세요 (기간과 내용).", example: '[{"period":"2019 – 현재","text":"하늘세무회계 대표세무사"}]' },
  education: { ask: "학력을 알려 주세요.", example: '[{"period":"2011","text":"○○대학교 경영학과 졸업"}]' },
  certifications: { ask: "자격·등록 사항을 알려 주세요.", example: '["세무사 (2011년 등록)"]' },
  activities: { ask: "강의·저서·위원 활동이 있으면 알려 주세요.", example: '["지방세무사회 연수 강사"]' },
  contact: { ask: "상담 연락처를 알려 주세요 (전화·이메일·카카오톡 채널 중 하나 이상, 주소·상담 시간은 선택).", example: '{"phone":"02-000-0000","email":"hello@example.com","hours":"평일 09:00 – 18:00"}' },
  ctaLabel: { ask: "상담 버튼에 쓸 문구를 정해 주세요.", example: "상담 예약하기" },
};

const filled = (d: AdvisorData, f: Field) => {
  const v = d[f];
  return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "";
};

/** 아직 비어 있고 건너뛰지 않은 첫 항목 */
export function nextMissing(d: AdvisorData, skip: string[] = []): Field | undefined {
  for (const step of STEPS) for (const f of step.fields as readonly Field[]) if (!filled(d, f) && !skip.includes(f)) return f;
  return undefined;
}

/** themeChosen: 이번 호출에서 디자인을 골랐는가 (저장 행은 기본 디자인이 늘 있어 따로 구분한다) */
function nextQuestion(row: AdvisorRow, skip: string[], themeChosen: boolean): Question | undefined {
  const f = nextMissing(row.data, skip);
  if (f) {
    const q: Question = { arg: f, ...ASK[f] };
    if (f === "specialties") q.choices = SPECIALTY_SUGGESTIONS.map((s) => ({ label: s, value: s }));
    return q;
  }
  // 디자인은 주소를 정하기 전에 한 번 묻는다
  if (!row.slug && !themeChosen && !skip.includes("theme")) {
    return {
      arg: "theme",
      ask: `페이지 디자인을 골라 주세요${row.theme ? ` (지금: ${THEMES[row.theme].label})` : ""}.`,
      choices: (Object.keys(THEMES) as AdvisorTheme[]).map((k) => ({ label: `${THEMES[k].label} — ${THEMES[k].desc}`, value: k })),
    };
  }
  if (!row.slug) {
    const guess = suggestSlug(row.data.name ?? "") || "kim-haneul";
    return { arg: "slug", ask: "페이지 주소를 정해 주세요 (영문 소문자·숫자·하이픈 3~40자). tax2.ai/intro/ 뒤에 붙습니다.", example: guess.length >= 3 ? guess : "kim-haneul" };
  }
  return undefined;
}

const OPTIONAL: Field[] = ["services", "career", "education", "certifications", "activities", "ctaLabel", "bio", "title", "officeName"];

export function registerIntroTools(server: McpServer, d: Desks): void {
  const site = d.cfg.brandUrl.replace(/\/+$/, "");
  const editor = `${site}/mypage/intro`;
  const timeline = z.array(z.object({ period: z.string().max(30).optional(), text: z.string().max(120) })).max(12);

  server.registerTool(
    "intro_page",
    {
      title: "세무사 소개 페이지 만들기",
      description:
        "세무사 개인 소개 페이지(tax2.ai/intro/주소)를 대화로 만듭니다. 받은 항목만 넣어 호출하면 저장하고, 아직 빈 항목을 한 번에 하나씩 [NEEDS_INPUT]으로 묻습니다. 배열 항목(전문분야·경력 등)은 넣은 값으로 통째로 바뀝니다. 사용자가 항목을 건너뛰겠다고 하면 skip에 그 인자 이름을 넣어 다시 호출하세요(대화 동안 계속 넣어 주기). publish=true면 필수 항목·주소를 확인해 공개하고, publish=false면 비공개로 돌립니다. 사진은 웹에서만 올릴 수 있습니다. TAX2 로그인 사용자 전용.",
      inputSchema: {
        name: z.string().max(20).optional(),
        title: z.string().max(20).optional().describe("직함 (예: 대표세무사)"),
        officeName: z.string().max(40).optional(),
        headline: z.string().max(60).optional().describe("한 줄 소개"),
        bio: z.string().max(1200).optional().describe("소개글"),
        specialties: z.array(z.string().max(20)).max(8).optional().describe("전문분야"),
        services: z.array(z.object({ title: z.string().max(30), desc: z.string().max(120).optional() })).max(8).optional().describe("제공 업무"),
        career: timeline.optional().describe("경력"),
        education: timeline.optional().describe("학력"),
        certifications: z.array(z.string().max(120)).max(12).optional().describe("자격·등록"),
        activities: z.array(z.string().max(120)).max(12).optional().describe("강의·저서·위원 활동"),
        contact: z
          .object({
            phone: z.string().max(30).optional(),
            email: z.string().max(120).optional(),
            kakao: z.string().max(120).optional().describe("카카오톡 채널 주소 또는 채널명"),
            website: z.string().max(120).optional(),
            address: z.string().max(120).optional(),
            hours: z.string().max(60).optional().describe("상담 가능 시간"),
          })
          .optional()
          .describe("연락처 (넣은 키만 바뀜, 빈 문자열은 지움)"),
        ctaLabel: z.string().max(20).optional().describe("상담 버튼 문구"),
        slug: z.string().max(40).optional().describe("페이지 주소 (tax2.ai/intro/<slug>)"),
        theme: z.enum(["classic", "minimal", "warm"]).optional().describe("classic=클래식 네이비, minimal=미니멀 화이트, warm=웜 베이지"),
        publish: z.boolean().optional().describe("true=공개, false=비공개로 전환"),
        skip: z.array(z.string()).max(20).optional().describe("사용자가 건너뛰기로 한 항목의 인자 이름 (예: [\"activities\"])"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ slug, theme, publish, skip = [], contact, ...fields }) => {
      try {
        const before = (await d.advisor.load()) ?? { slug: null, published: false, theme: null, data: {} };
        const row: AdvisorRow = { ...before, data: { ...before.data } };
        const notes: string[] = [];
        let changed = false;

        // 1) 내용 합치기: 넣은 항목만 바꾼다 (배열은 통째로, 연락처는 키별로)
        const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
        if (Object.keys(patch).length || contact) {
          const merged: Record<string, unknown> = { ...row.data, ...patch };
          if (contact) merged.contact = { ...(row.data.contact ?? {}), ...contact };
          row.data = cleanAdvisorData(merged);
          changed = true;
        }
        if (theme && theme !== row.theme) {
          row.theme = theme;
          changed = true;
        }
        if (slug !== undefined) {
          const s = slug.trim().toLowerCase();
          const problem = slugProblem(s);
          if (problem) notes.push(`⚠ 주소 '${s}'는 쓸 수 없습니다: ${problem}`);
          else if (s !== row.slug) {
            row.slug = s;
            changed = true;
          }
        }

        // 2) 공개·비공개
        if (publish === true) {
          const missing = missingForPublish(row.data);
          if (!row.slug) missing.push("페이지 주소(slug)");
          if (missing.length) notes.push(`⚠ 아직 공개할 수 없습니다. 빠진 항목: ${missing.join(", ")}`);
          else if (!row.published) {
            row.published = true;
            changed = true;
          }
        } else if (publish === false && row.published) {
          row.published = false;
          changed = true;
        }

        // 3) 저장 (주소가 이미 쓰이면 주소만 되돌리고 나머지는 저장)
        if (changed) {
          try {
            await d.advisor.save(row);
          } catch (err) {
            if (!(err instanceof SlugTaken)) throw err;
            notes.push(`⚠ ${err.message}`);
            row.slug = before.slug;
            if (!row.slug) row.published = false;
            await d.advisor.save(row);
          }
        }

        // 4) 현재 상태 + 다음 질문
        const url = row.slug ? `${site}/intro/${row.slug}` : undefined;
        const done = STEPS.filter((s) => s.fields.length).map((s) => `${(s.fields as readonly Field[]).some((f) => filled(row.data, f)) ? "✓" : "·"} ${s.label}`);
        const lines = [
          `■ 세무사 소개 페이지 — ${row.published ? "공개 중" : "비공개(작성 중)"}${changed ? " · 저장했습니다" : ""}`,
          `- 진행: ${done.join("  ")}  ${before.photo_path ? "✓" : "·"} 사진`,
          `- 디자인: ${row.theme ? THEMES[row.theme].label : "(미선택)"}`,
          row.published && url ? `- 페이지 주소: ${url}` : url ? `- 공개하면 열리는 주소: ${url} (지금은 비공개)` : "- 페이지 주소: (미정)",
          `- 웹에서 편집: ${editor}`,
          `- 완성 예시: ${site}/intro/sample`,
        ];
        if (!before.photo_path) lines.push(`- 사진: 사진은 대화로 올릴 수 없습니다. ${editor} 의 '사진' 단계에서 올려 주세요.`);
        const warnings = adCopyWarnings(row.data);
        if (warnings.length) {
          lines.push("", "⚠ 광고 표현 주의 (세무사 광고 규정·표시광고법 취지, 공개는 막지 않음):", ...warnings.map((w) => `- '${w.text}': ${w.why}`));
        }
        if (notes.length) lines.push("", ...notes);

        const q = row.published ? undefined : nextQuestion(row, skip, theme !== undefined);
        if (q) {
          const optional = OPTIONAL.includes(q.arg as Field) ? " 없거나 나중에 하려면 skip에 이 인자 이름을 넣어 다시 호출하세요." : "";
          const ask = needsInput("intro_page", "세무사 소개 페이지", [{ ...q, ask: q.ask + optional }]);
          lines.push("", (ask.content[0] as { text: string }).text);
        } else if (!row.published) {
          const missing = missingForPublish(row.data);
          lines.push(
            "",
            missing.length
              ? `공개 전에 채울 항목: ${missing.join(", ")}`
              : "필요한 항목이 모두 준비됐습니다. 사용자가 원하면 intro_page(publish=true)로 공개하세요.",
          );
        }
        return text(lines.join("\n"));
      } catch (err) {
        if (err instanceof ProfileUnavailable) return text(`[PROFILE_UNAVAILABLE] ${err.message}`);
        if (err instanceof TeamError) return text(`[INTRO_ERROR] ${err.message}`);
        throw err;
      }
    }),
  );
}
