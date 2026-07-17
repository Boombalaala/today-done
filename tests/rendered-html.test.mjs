import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const templateRoot = new URL("../", import.meta.url);

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the today summary product", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Today, Done\.｜可靠的每日工作草稿<\/title>/i);
  assert.match(html, /Today, Done\./);
  assert.match(html, /让证据替你回想/);
  assert.match(html, /连接数据源/);
  assert.match(html, /查看示例总结/);
  assert.match(html, /历史日报/);
  assert.match(html, /当前 (?:<!-- -->)?0(?:<!-- -->)?\/3 已连接/);
  assert.match(html, /飞书/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/);
});

test("keeps the product metadata and responsive safeguards", async () => {
  const [css, page, layout, packageJson] = await Promise.all([
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(page, /window\.localStorage/);
  assert.match(page, /today-did:v2/);
  assert.match(page, /draftRetentionDays = 30/);
  assert.match(page, /cleanupDraftHistory/);
  assert.match(page, /listDraftHistory/);
  assert.match(page, /最近30天/);
  assert.match(page, /查看其他日期/);
  assert.match(page, /历史日报不会重新读取数据源/);
  assert.match(page, /aria-modal="true"/);
  assert.match(page, /\/api\/feishu\/today/);
  assert.match(page, /\/api\/git\/status/);
  assert.match(page, /\/api\/docs\/status/);
  assert.match(page, /\/api\/git\/today/);
  assert.match(page, /\/api\/docs\/today/);
  assert.match(page, /\/api\/system\/diagnostics/);
  assert.match(page, /connectLocalSource/);
  assert.match(page, /同意并连接/);
  assert.match(page, /选择 Git 仓库/);
  assert.match(page, /添加此路径/);
  assert.match(page, /你已经成功链接 Git 仓库/);
  assert.match(page, /系统选择器不可用时可手动输入/);
  assert.match(page, /首次使用自检/);
  assert.match(page, /复制启动命令/);
  assert.match(page, /连接成功不代表已读取内容/);
  assert.match(page, /只有修改时间，尚未读取正文差异/);
  assert.match(page, /尚未提交的/);
  assert.match(page, /commitMergeWindow/);
  assert.match(page, /累计 Git diff/);
  assert.match(page, /个提交合并为/);
  assert.match(page, /function buildDayOverview/);
  assert.match(page, /function mergeRegeneratedReport/);
  assert.match(page, /suppressedItemIds/);
  assert.match(page, /manualFields/);
  assert.match(page, /保留 .* 项人工修改/);
  assert.match(page, /重新生成时不会再次出现/);
  assert.match(page, /本次未重新发现/);
  assert.match(page, /人工修改/);
  assert.match(page, /一句话总览/);
  assert.match(page, /今天主要推进了/);
  assert.match(page, /日历预约不等于实际参加/);
  assert.doesNotMatch(page, /state: "ready"/);
  assert.match(page, /navigator\.clipboard/);
  assert.match(page, /待确认的活动/);
  assert.match(page, /查看 .* 条证据/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.match(layout, /lang="zh-CN"/);
  assert.match(layout, /const title = "Today, Done\.｜可靠的每日工作草稿"/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await assert.rejects(access(new URL("app/_sites-preview", templateRoot)));
});
