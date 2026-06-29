const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const sourcePath = path.join(__dirname, "..", "src", "core", "feedback", "feedbackUrl.ts");
const source = fs.readFileSync(sourcePath, "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022
  }
});
const moduleStub = { exports: {} };
const runModule = new Function("exports", "require", "module", "__filename", "__dirname", transpiled.outputText);

runModule(moduleStub.exports, require, moduleStub, sourcePath, path.dirname(sourcePath));

const { buildFeedbackUrl } = moduleStub.exports;
const appInfo = {
  source: "client",
  version: "0.3.1",
  os: "Windows 11 中文版",
  arch: "x64"
};

const noQuery = buildFeedbackUrl("https://example.feishu.cn/share/base/form/abc", appInfo);
assert.equal(noQuery.ok, true);
assert.match(noQuery.url, /^https:\/\/example\.feishu\.cn\/share\/base\/form\/abc\?prefill_/);

const withQuery = buildFeedbackUrl("https://example.feishu.cn/share/base/form/abc?table=1", appInfo);
assert.equal(withQuery.ok, true);
assert.match(withQuery.url, /&prefill_/);

const parsed = new URL(withQuery.url);
assert.equal(parsed.searchParams.get("prefill_反馈来源"), "client");
assert.equal(parsed.searchParams.get("prefill_软件版本"), "0.3.1");
assert.equal(parsed.searchParams.get("prefill_操作系统"), "Windows 11 中文版");
assert.equal(parsed.searchParams.get("prefill_系统架构"), "x64");
assert.equal(parsed.searchParams.get("hide_反馈来源"), "1");
assert.equal(parsed.searchParams.get("hide_软件版本"), "1");
assert.equal(parsed.searchParams.get("hide_操作系统"), "1");
assert.equal(parsed.searchParams.get("hide_系统架构"), "1");

const empty = buildFeedbackUrl("   ", appInfo);
assert.equal(empty.ok, false);
assert.equal(empty.error, "empty-base-url");

console.log("Feedback URL tests passed.");
