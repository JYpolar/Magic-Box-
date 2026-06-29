export interface FeedbackUrlAppInfo {
  source: string;
  version: string;
  os: string;
  arch: string;
}

export type FeedbackUrlBuildError =
  | "empty-base-url"
  | "invalid-base-url"
  | "unsupported-protocol";

export type FeedbackUrlBuildResult =
  | {
      ok: true;
      url: string;
    }
  | {
      ok: false;
      error: FeedbackUrlBuildError;
      message: string;
    };

const FEEDBACK_FIELD_NAMES = {
  source: "反馈来源",
  version: "软件版本",
  os: "操作系统",
  arch: "系统架构"
} as const;

const SUPPORTED_PROTOCOLS = new Set(["http:", "https:"]);

export function buildFeedbackUrl(baseUrl: string, appInfo: FeedbackUrlAppInfo): FeedbackUrlBuildResult {
  const trimmedBaseUrl = baseUrl.trim();

  if (!trimmedBaseUrl) {
    return {
      ok: false,
      error: "empty-base-url",
      message: "反馈入口暂未配置，请稍后再试。"
    };
  }

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(trimmedBaseUrl);
  } catch {
    return {
      ok: false,
      error: "invalid-base-url",
      message: "反馈入口配置有误，请联系软件维护者。"
    };
  }

  if (!SUPPORTED_PROTOCOLS.has(parsedUrl.protocol)) {
    return {
      ok: false,
      error: "unsupported-protocol",
      message: "反馈入口配置有误，请使用有效的网页链接。"
    };
  }

  const params = new URLSearchParams();
  const prefillValues: Record<string, string> = {
    [FEEDBACK_FIELD_NAMES.source]: appInfo.source,
    [FEEDBACK_FIELD_NAMES.version]: appInfo.version,
    [FEEDBACK_FIELD_NAMES.os]: appInfo.os,
    [FEEDBACK_FIELD_NAMES.arch]: appInfo.arch
  };

  for (const [fieldName, value] of Object.entries(prefillValues)) {
    params.set(`prefill_${fieldName}`, value);
    params.set(`hide_${fieldName}`, "1");
  }

  const separator = trimmedBaseUrl.includes("?")
    ? trimmedBaseUrl.endsWith("?") || trimmedBaseUrl.endsWith("&")
      ? ""
      : "&"
    : "?";

  return {
    ok: true,
    url: `${trimmedBaseUrl}${separator}${params.toString()}`
  };
}
