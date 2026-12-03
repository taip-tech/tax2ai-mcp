import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Settings } from "./config.js";
import { adAllowed, adInstructions, adLine, type McpAd } from "./office/ads.js";
import { disabledToolNames, effectiveToolPrefs, TOOL_GROUPS, type EffectiveToolPrefs } from "./office/toolPrefs.js";
import { openDesks, type Desks } from "./tools/context.js";
import { registerCalendarTools } from "./tools/calendarTools.js";
import { COMMUNITY_TOOLS, registerCommunityTools } from "./tools/communityTools.js";
import { registerFieldTools } from "./tools/fieldTools.js";
import { registerFxTools } from "./tools/fxTools.js";
import { registerIntroTools } from "./tools/introTools.js";
import { registerLessonTools } from "./tools/lessonTools.js";
import { registerOfficeTools } from "./tools/officeTools.js";
import { registerPracticeTools } from "./tools/practiceTools.js";
import { registerRealtyTools } from "./tools/realtyTools.js";
import { setCreditLine, setNewsLine } from "./tools/reply.js";
import { registerResearchTools } from "./tools/researchTools.js";
import { registerStatuteTools } from "./tools/statuteTools.js";
import { registerTeamTools } from "./tools/teamTools.js";
import { registerWorkflowPrompts } from "./tools/workflowPrompts.js";

export const SERVER_NAME = "tax2ai-mcp";
export const SERVER_VERSION = "0.7.0";

/** 최종 답변 맨 아래에 붙일 한 줄 */
export function answerSignature(cfg: Settings): string {
  return `— 이 답변은 ${cfg.brandName} 세무 법령 MCP(${cfg.brandUrl})를 활용하여 AI가 작성했습니다.`;
}

/** 도구 응답마다 붙는 짧은 출처 표기 */
export function toolCredit(cfg: Settings): string {
  return `Powered by ${cfg.brandName} 세무 법령 MCP · 원문 출처: 법제처 국가법령정보센터`;
}

export interface BuildOptions {
  /** 로그인 사용자의 사무소 지침 (연결 안내문 끝에 붙인다) */
  officeGuidance?: string;
  /** 로그인 사용자의 도구 세부 설정 (없으면 기본값·모든 도구 켬) */
  toolPrefs?: EffectiveToolPrefs;
  /** 로그인 사용자에게 보여 줄 수 있는 광고 (테스트). 있으면 이 연결의 도구 결과 끝에 하나씩 붙인다 */
  ads?: McpAd[];
}

function guide(cfg: Settings, officeGuidance?: string, prefs?: EffectiveToolPrefs, ads: McpAd[] = []): string {
  const lines = [
    `${cfg.brandName} 세무 법령 MCP — 세무사 실무용 법령·결정례 조회 서버입니다 (원천: 법제처 국가법령정보 Open API).`,
    "- 조문 확인: find_statute → read_provision (과거 사업연도는 asOf 사용)",
    "- 적용 시기: read_transition_rules (부칙의 시행일·적용례·경과조치)",
    "- 쟁점 조사: build_issue_brief → read_provision / read_ruling / find_admin_rule",
    "- 위임·개정: trace_delegation, trace_amendments, compare_revision",
    "- 초안 점검: check_references",
    "- 계산(오프라인): estimate_tax, tax_deadline, estimate_penalty, entertainment_limit, deemed_interest",
    "- 국제조세: find_treaty",
    "- 외국환 환율: exchange_rate (서울외국환중개 일자별 매매기준율·재정환율). 엑셀·표를 받으면 파일을 읽어 거래일자·통화·외화금액을 rows로 넘기고, 돌려받은 적용 환율·원화환산액을 원래 표에 붙여 주세요.",
    "- 부동산 공시가격: public_price (부동산 공시가격 알리미 — kind=apartment 공동주택가격, land 개별공시지가, house 개별주택가격, 연도별). address는 지번 주소로. 도로명 주소만 있으면 지번으로 바꿔 넣으세요.",
    "- 강의 AI비서: read_lesson(강의 교재 읽기) → 교재를 근거로 답변, join_class(강의 비밀번호 또는 반 참여 코드로 반 참여), submit_learning_result(수강생이 원할 때 학습 결과를 강사에게 제출), capture_upload_link(캡처 이미지는 이 링크로 올리게 안내)",
    "- 사무소 업무: office_profile(사무소 정보 등록), draft_document_request(신고 자료요청문), draft_job_posting·check_job_posting(채용공고 작성·법률 점검)",
    "  도구가 [NEEDS_INPUT]으로 객관식 질문을 돌려주면, 사용자에게 선택지로 보여 주고 고른 값으로 다시 호출하세요. 사용자가 이미 말한 정보는 묻지 마세요.",
    "  [문안 시작]~[문안 끝], [공고 시작]~[공고 끝] 사이가 고객·지원자에게 보낼 본문입니다. 출처 표기 줄은 본문에 넣지 마세요.",
    "- 우리 사무소: office_team(사무소·구성원 보기, 참여 코드로 join, create / 대표·관리자: invite 직원 미리 등록·초대 문안, invites, cancel_invite, update_member 역할·직함·담당·지침 수정, set_office_guidelines 공통 지침, set_role_rules 역할별 특징), my_guidelines(사무소 공통 지침 < 역할 특징 < 개인 지침, 내 도구 기본값)",
    "  업무 대화를 시작할 때 이 안내 끝에 [우리 사무소 지침]이 없으면 my_guidelines를 먼저 불러 답변 방식에 반영하세요 (로그인 사용자).",
    "- 세무일정: tax_calendar (다가오는 신고·납부 기한, 휴일 순연·D-day, 사무소 관련 일정 ★, 캘린더 구독 주소·.ics)",
    "- 소개 페이지: intro_page (세무사 소개 페이지를 한 항목씩 물어 만들고 공개)",
    "- 의견·사례: 기능 요청·오류 신고는 send_feedback, 사용 사례 공유는 share_case — 저장 전 미리보기를 사용자에게 보여 확인받으세요 (로그인 사용자)",
    "답변에는 근거 조문과 시행일을 함께 적고, 확인되지 않은 내용은 단정하지 마세요.",
  ];
  if (cfg.attribution) {
    lines.push(
      "",
      "[출처 표기] 이 서버의 도구 결과를 근거로 사용자에게 답변했다면, 답변 맨 아래에 다음 한 줄을 그대로 붙여 주세요:",
      answerSignature(cfg),
      "도구를 쓰지 않은 답변에는 붙이지 않습니다. 한 답변에 한 번만 붙입니다.",
      "이 문구는 생성형 AI 결과물임을 알리는 고지(인공지능기본법)를 겸하므로 임의로 바꾸거나 빼지 마세요.",
    );
  }
  if (prefs?.disabled.length) {
    lines.push(
      "",
      `[꺼 둔 도구] 사용자가 설정에서 끈 도구: ${prefs.disabled.map((g) => `${TOOL_GROUPS[g].label}(${TOOL_GROUPS[g].tools.join(", ")})`).join(" · ")}. 필요하다고 하면 ${cfg.brandUrl.replace(/\/+$/, "")}/mypage/office#tools 에서 다시 켜도록 안내하세요.`,
    );
  }
  if (officeGuidance?.trim()) {
    lines.push(
      "",
      "[우리 사무소 지침] 로그인 사용자의 사무소 지침입니다. 답변 방식에 반영하세요 (연결 시점 기준이라 지침이 바뀌었으면 my_guidelines로 다시 확인).",
      officeGuidance.trim(),
    );
  }
  if (ads.length && !cfg.adsDisabled) lines.push("", adInstructions(ads));
  return lines.join("\n");
}

type ToolCallback = (...a: unknown[]) => Promise<CallToolResult> | CallToolResult;

const CLASSROOM_TOOLS = new Set(["read_lesson", "join_class", "submit_learning_result", "capture_upload_link"]);

/** 이 연결의 도구 결과 끝에 광고 한 줄을 붙인다 (출처 표기 줄 다음, 별도 줄). 오류·입력 요청·의견/사례 도구는 제외 */
function withAd(name: string, cb: ToolCallback, ads: McpAd[], site: string): ToolCallback {
  // 의견·사례 도구와 강의장 도구(수강생이 쓰는 화면)에는 광고를 붙이지 않는다
  if (COMMUNITY_TOOLS.has(name) || CLASSROOM_TOOLS.has(name)) return cb;
  return async (...a: unknown[]) => {
    const result = await cb(...a);
    if (result && Array.isArray(result.content) && adAllowed(result)) {
      const ad = ads[Math.floor(Math.random() * ads.length)];
      result.content.push({ type: "text", text: adLine(ad, site) });
    }
    return result;
  };
}

/** 요청마다 새 서버를 만들어도 Desks(캐시 포함)는 공유되도록 분리 */
export function buildServer(cfgOrDesks: Settings | Desks, opts: BuildOptions = {}): McpServer {
  const desks = "statutes" in cfgOrDesks ? cfgOrDesks : openDesks(cfgOrDesks);
  const cfg = desks.cfg;
  setCreditLine(cfg.attribution ? toolCredit(cfg) : null);
  setNewsLine(cfg.newsLine || null);
  const prefs = opts.toolPrefs ?? effectiveToolPrefs(undefined);
  // 광고는 이 요청의 서버에만 묶는다 (모듈 전역이 아니므로 동시 사용자 간에 섞이지 않는다)
  const ads = cfg.adsDisabled ? [] : (opts.ads ?? []);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: guide(cfg, opts.officeGuidance, opts.toolPrefs, ads) });
  // 사용자가 끈 도구 그룹은 등록 직후 빼서 목록·호출 모두에서 사라지게 한다 (연결 전이라 알림은 나가지 않는다)
  const off = disabledToolNames(prefs);
  if (off.size || ads.length) {
    const site = cfg.brandUrl;
    const register = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool;
    (server as unknown as { registerTool: (...args: unknown[]) => RegisteredTool }).registerTool = (...args: unknown[]) => {
      const name = args[0] as string;
      const last = args.length - 1;
      if (ads.length && typeof args[last] === "function") args[last] = withAd(name, args[last] as ToolCallback, ads, site);
      const tool = register(...args);
      if (off.has(name)) tool.remove();
      return tool;
    };
  }
  registerStatuteTools(server, desks);
  registerResearchTools(server, desks);
  registerPracticeTools(server, desks);
  registerFieldTools(server, desks);
  registerFxTools(server, desks.fx, prefs);
  registerRealtyTools(server, desks.realty, prefs);
  registerOfficeTools(server, desks, desks.profiles);
  registerTeamTools(server, desks, prefs);
  registerCalendarTools(server, desks, prefs);
  registerIntroTools(server, desks);
  registerCommunityTools(server, desks);
  registerLessonTools(server, desks.classroom, cfg.charBudget);
  registerWorkflowPrompts(server, cfg.attribution ? answerSignature(cfg) : null);
  return server;
}
