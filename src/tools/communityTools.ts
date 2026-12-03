// 기능개선 요청(send_feedback)과 사용 사례 공유(share_case). TAX2 로그인 사용자 전용.
// - 형식이 분명한 번호(주민번호·전화·계좌 등)는 서버가 저장 전에 늘 가린다 (redactText)
// - 사례는 미리보기 → 사용자 확인(confirm=true) 뒤에만 저장하고, '검토 대기'로 들어가 바로 공개되지 않는다
// - 도구 세부 설정(켜고 끄기)과 답변 끝 광고 대상에서 빠진다

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { currentUser } from "../office/caller.js";
import {
  CASE_CATEGORIES,
  CASE_STATUS,
  COMMUNITY_LIMITS,
  COMMUNITY_LOGIN_NEEDED,
  FEEDBACK_KINDS,
  redactionSummary,
  redactText,
  type CaseCategory,
  type FeedbackKind,
  type RedactKey,
} from "../office/community.js";
import { ProfileUnavailable } from "../office/profile.js";
import { TeamError } from "../office/rest.js";
import type { Desks } from "./context.js";
import { guarded, text } from "./reply.js";

/** 광고·도구 설정 대상에서 빠지는 도구 */
export const COMMUNITY_TOOLS: ReadonlySet<string> = new Set(["send_feedback", "share_case"]);

const choices = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `- ${k}: ${v}`).join("\n");

function addCounts(...all: Partial<Record<RedactKey, number>>[]): Partial<Record<RedactKey, number>> {
  const out: Partial<Record<RedactKey, number>> = {};
  for (const c of all) for (const [k, n] of Object.entries(c) as [RedactKey, number][]) out[k] = (out[k] ?? 0) + n;
  return out;
}

function failure(err: unknown): CallToolResult | undefined {
  if (err instanceof ProfileUnavailable) return text(`[PROFILE_UNAVAILABLE] ${err.message}`);
  if (err instanceof TeamError) return text(`[SAVE_FAILED] 저장하지 못했습니다: ${err.message} 잠시 뒤 다시 시도해 주세요.`);
  return undefined;
}

export function registerCommunityTools(server: McpServer, d: Desks): void {
  const page = `${d.cfg.brandUrl.replace(/\/+$/, "")}/mypage/mcp-community`;
  const loginNeeded = () => (!d.community.enabled || !currentUser() ? text(`[PROFILE_UNAVAILABLE] ${COMMUNITY_LOGIN_NEEDED}`) : undefined);

  type FeedbackArgs = { kind?: FeedbackKind; title?: string; body?: string; tool?: string };

  server.registerTool(
    "send_feedback",
    {
      title: "기능개선 요청",
      description: [
        "TAX2.AI MCP에 기능 추가·개선 요청, 오류·잘못된 답 신고, 건의를 보냅니다 (TAX2 로그인 사용자).",
        "'이런 기능 있으면 좋겠어', '환율 도구가 이상해, 개발자한테 알려줘' 같은 말이 여기에 해당합니다.",
        "kind(feature 기능 추가·개선, bug 오류·잘못된 답, idea 건의·아이디어, other 기타)는 사용자의 말로 분명하면 직접 고르세요. title은 한 줄 요약, body는 무엇을 하려다 어떻게 됐고 어떻게 되면 좋겠는지.",
        "고객 실명·상호·주소 등은 '고객A'처럼 바꿔 넣으세요. 주민번호·전화·계좌 같은 번호는 서버가 저장 전에 자동으로 가립니다.",
        "빠진 항목이 있으면 [NEEDS_INPUT]으로 하나씩 묻습니다.",
      ].join("\n"),
      inputSchema: {
        kind: z.enum(Object.keys(FEEDBACK_KINDS) as [FeedbackKind, ...FeedbackKind[]]).optional().describe("feature=기능 추가·개선, bug=오류·잘못된 답, idea=건의·아이디어, other=기타"),
        title: z.string().max(COMMUNITY_LIMITS.title).optional().describe("한 줄 요약 (2~100자)"),
        body: z.string().max(COMMUNITY_LIMITS.body).optional().describe("자세한 내용: 하려던 일, 실제 결과, 바라는 동작"),
        tool: z.string().max(60).optional().describe("관련된 MCP 도구 이름 (예: exchange_rate). 없으면 빼세요"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guarded(async (a: FeedbackArgs) => {
      const blocked = loginNeeded();
      if (blocked) return blocked;
      if (!a.kind) {
        return text(`[NEEDS_INPUT] 어떤 종류의 의견인가요? 인자 \`kind\`로 하나를 고르세요:\n${choices(FEEDBACK_KINDS)}\n사용자에게 선택지로 보여 주고 고른 값으로 다시 호출하세요.`);
      }
      const title = a.title?.trim() ?? "";
      if (title.length < 2) return text("[NEEDS_INPUT] 요청을 한 줄로 요약해 주세요 (인자 `title`, 2~100자, 예: 환율 도구에 월평균 환율 추가). 사용자에게 물은 뒤 다시 호출하세요.");
      const body = a.body?.trim() ?? "";
      if (!body) return text("[NEEDS_INPUT] 자세한 내용을 알려 주세요 (인자 `body`): 무엇을 하려다 어떻게 됐고, 어떻게 되면 좋겠는지. 사용자에게 물은 뒤 다시 호출하세요.");
      const t = redactText(title);
      const b = redactText(body);
      try {
        await d.community.sendFeedback({ kind: a.kind, title: t.text, body: b.text, tool: (a.tool ?? "").trim().slice(0, 60), source: "mcp" });
      } catch (err) {
        const r = failure(err);
        if (r) return r;
        throw err;
      }
      return text(
        [
          "의견을 접수했습니다. 보내 주셔서 감사합니다.",
          `- 종류: ${FEEDBACK_KINDS[a.kind]}`,
          `- 제목: ${t.text}`,
          a.tool?.trim() ? `- 관련 도구: ${a.tool.trim()}` : "",
          `- ${redactionSummary(addCounts(t.counts, b.counts))}`,
          "",
          `처리 상태(접수 → 검토 중 → 반영 예정·완료)는 ${page} 에서 볼 수 있습니다.`,
        ]
          .filter((l, i) => l || i > 3)
          .join("\n"),
      );
    }),
  );

  type CaseArgs = {
    title?: string;
    category?: CaseCategory;
    summary?: string;
    body?: string;
    tools?: string[];
    authorLabel?: string;
    shareOk?: boolean;
    confirm?: boolean;
  };

  server.registerTool(
    "share_case",
    {
      title: "사용 사례 공유",
      description: [
        "지금 대화에서 TAX2.AI MCP를 쓴 사례를 TAX2에 공유합니다 (TAX2 로그인 사용자). '이 사례 공유해줘', '이번 대화 사례로 올려줘' 같은 요청이 여기에 해당합니다.",
        "호출 전에 반드시: 대화 발췌를 다시 써서 고객 이름·회사명·주소·계좌·전화·주민번호, 특정인을 알아볼 수 있는 금액 등을 고객A·A법인·[주소]·[금액] 같은 자리표시로 바꾸세요. 질문과 답의 실무 내용(쟁점·근거 조문·결론·도구 사용 흐름)은 살리고, 첨부 파일 원문은 절대 넣지 마세요.",
        "title(제목), category(분류), summary(1~3문장: 어떤 문제였고 어떤 결과를 얻었는지), body(가린 대화 발췌·설명), tools(쓴 도구 이름), authorLabel(공개 이름, 비우면 익명), shareOk(나중에 커뮤니티 게시판에 보여도 되는지 동의).",
        "처음에는 confirm 없이 불러 미리보기를 받고, 사용자에게 그대로 보여 확인받은 뒤에만 confirm=true로 다시 부르세요. 사용자가 고치라고 하면 고친 내용으로 미리보기부터 다시 하세요.",
        "번호 형식(주민번호·전화·계좌·카드·사업자번호·이메일)은 서버가 저장 전에 자동으로 가립니다. 저장된 사례는 '검토 대기'로 들어가며 바로 공개되지 않습니다.",
      ].join("\n"),
      inputSchema: {
        title: z.string().max(COMMUNITY_LIMITS.title).optional().describe("사례 제목 (2~100자, 예: 음식점 의제매입세액 공제 한도 확인)"),
        category: z
          .enum(Object.keys(CASE_CATEGORIES) as [CaseCategory, ...CaseCategory[]])
          .optional()
          .describe(`분류: ${Object.entries(CASE_CATEGORIES).map(([k, v]) => `${k}=${v}`).join(", ")}`),
        summary: z.string().max(COMMUNITY_LIMITS.caseSummary).optional().describe("1~3문장 요약: 어떤 문제였고 어떤 결과를 얻었는지"),
        body: z.string().max(COMMUNITY_LIMITS.caseBody).optional().describe("개인정보를 자리표시로 바꾼 대화 발췌·설명 (파일 원문 금지)"),
        tools: z.array(z.string().max(60)).max(20).optional().describe("이 대화에서 쓴 MCP 도구 이름들"),
        authorLabel: z.string().max(40).optional().describe("공개 이름 (예: 서울 개업 세무사). 비우면 익명"),
        shareOk: z.boolean().optional().describe("나중에 커뮤니티 게시판에 보여도 되는지 사용자 동의"),
        confirm: z.boolean().optional().describe("사용자가 미리보기를 보고 '저장'을 고른 뒤에만 true"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guarded(async (a: CaseArgs) => {
      const blocked = loginNeeded();
      if (blocked) return blocked;
      const rawTitle = a.title?.trim() ?? "";
      if (rawTitle.length < 2) return text("[NEEDS_INPUT] 사례 제목을 알려 주세요 (인자 `title`, 2~100자). 대화 내용으로 제목을 제안하고 사용자에게 확인받은 뒤 다시 호출하세요.");
      if (!a.category) {
        return text(`[NEEDS_INPUT] 어떤 분류의 사례인가요? 인자 \`category\`로 하나를 고르세요:\n${choices(CASE_CATEGORIES)}\n사용자에게 선택지로 보여 주고 고른 값으로 다시 호출하세요.`);
      }
      const rawBody = a.body?.trim() ?? "";
      if (!rawBody) {
        return text(
          "[NEEDS_INPUT] 공유할 본문(인자 `body`)이 없습니다. 이번 대화의 질문·답을 발췌해 고객 이름·회사명·주소·번호·특정 금액을 고객A·A법인·[주소] 등으로 바꾼 본문을 만들어 넣고 다시 호출하세요.",
        );
      }
      const t = redactText(rawTitle);
      const s = redactText(a.summary?.trim() ?? "");
      const b = redactText(rawBody);
      const counts = addCounts(t.counts, s.counts, b.counts);
      const tools = [...new Set((a.tools ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 20);
      const author = (a.authorLabel ?? "").trim().slice(0, 40);
      const consent = a.shareOk === undefined ? "아직 정하지 않음" : a.shareOk ? "동의 (검토 후 게시판에 보일 수 있음)" : "동의 안 함 (TAX2 내부 참고용)";

      if (a.confirm !== true) {
        const lines = [
          "[PREVIEW] 저장 전 미리보기입니다. 아래 내용을 사용자에게 그대로 보여 주세요.",
          "",
          `■ 제목: ${t.text}`,
          `■ 분류: ${CASE_CATEGORIES[a.category]}`,
          `■ 요약: ${s.text || "(없음)"}`,
          `■ 사용한 도구: ${tools.length ? tools.join(", ") : "(없음)"}`,
          `■ 공개 이름: ${author || "익명"}`,
          `■ 게시판 공개 동의: ${consent}`,
          "■ 본문",
          b.text,
          "",
          redactionSummary(counts),
          "",
          "[NEEDS_INPUT] 이대로 저장할까요? 이름·상호·주소 등 남은 정보가 있으면 고쳐 달라고 하세요.",
          "- 저장: 같은 인자에 confirm=true 를 넣어 다시 호출",
          "- 고치기: 사용자가 말한 대로 고친 내용으로 confirm 없이 다시 호출 (미리보기부터)",
        ];
        if (a.shareOk === undefined) {
          lines.push(
            "",
            "[NEEDS_INPUT] 나중에 TAX2 커뮤니티 게시판에 이 사례를 보여도 될까요? (운영자 검토 후, 개인정보는 가린 상태로)",
            "- 동의: shareOk=true",
            "- 동의 안 함: shareOk=false (TAX2 내부 참고용으로만 보관)",
          );
        }
        lines.push("", `${a.shareOk === undefined ? "두 질문을" : "질문을"} 사용자에게 선택지로 보여 주고, 고른 값으로 다시 호출하세요.`);
        return text(lines.join("\n"));
      }

      try {
        await d.community.shareCase({
          title: t.text,
          category: a.category,
          summary: s.text,
          body: b.text,
          tools,
          redactions: counts,
          source: "mcp",
          author_label: author,
          share_ok: a.shareOk === true,
        });
      } catch (err) {
        const r = failure(err);
        if (r) return r;
        throw err;
      }
      return text(
        [
          `사례를 저장했습니다: ${t.text}`,
          `- 상태: ${CASE_STATUS.pending} (아직 공개되지 않습니다)`,
          `- 게시판 공개 동의: ${a.shareOk === true ? "동의" : "동의 안 함"}`,
          `- ${redactionSummary(counts)}`,
          "",
          `내용 수정·삭제와 검토 상태는 ${page} 에서 할 수 있습니다.`,
        ].join("\n"),
      );
    }),
  );
}
