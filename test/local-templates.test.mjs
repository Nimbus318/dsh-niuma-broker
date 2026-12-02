import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  buildPrintableResumeHtml, defaultLocalResumeTemplate, localResumeTemplates, renderLocalResume,
} from '../src/local-templates.mjs';
import { findLocalPdfBrowser, renderLocalResumePdf } from '../src/local-pdf.mjs';
import { templateIds, templateLayouts as catalogLayouts } from '../src/vendor/reactive-resume-templates.mjs';

const resume = [
  '# 测试候选人',
  '邮箱：candidate@example.invalid',
  '## 工作经历',
  '### 示例公司',
  '- 缩短交接时间 **10%**。',
  '## 核心技能',
  '- 验收与协作',
  '## 自定义栏目',
  '保留这一行。',
].join('\n');

test('renders all upstream page templates with CJK content and both column layouts', async () => {
  assert.equal(localResumeTemplates.length, 18);
  const pages = new Map();
  for (const { id } of localResumeTemplates) {
    const page = await renderLocalResume({ text: resume, template: id });
    pages.set(id, page);
    assert.equal(page.lang, 'zh-CN');
    for (const sentence of ['测试候选人', '邮箱：', 'candidate@example.invalid', '工作经历', '示例公司', '10%', '核心技能', '验收与协作', '自定义栏目', '保留这一行。']) {
      assert.ok(page.html.includes(sentence), id + ' lost ' + sentence);
    }
    assert.doesNotMatch(page.css, /@font-face|url\(/iu);
  }
  assert.match(pages.get('azurill').html, /data-region="sidebar"/u);
  assert.doesNotMatch(pages.get('onyx').html, /data-region="sidebar"/u);
  assert.notEqual(pages.get('onyx').css, pages.get('porygon').css);
});

test('renders untrusted markup as text without remote resources', async () => {
  const page = await renderLocalResume({
    title: '<svg onload=run()>',
    text: '## Test\n<script>test()</script>\n![Test](https://example.invalid/image.png)\n<a href="javascript:test()">Test</a>',
  });
  assert.match(page.html, /&lt;script&gt;test\(\)&lt;\/script&gt;/u);
  assert.doesNotMatch(page.html, /<(?:script|svg|img|a)\b/iu);
  assert.doesNotMatch(page.css, /url\(/iu);
});

test('uses Onyx for an unknown template and preserves additional Markdown headings', async () => {
  const text = '# Sample candidate\n## Experience\nOne line.\n## Another heading\n1.5× faster ETL for user_event_stream.';
  const fallback = await renderLocalResume({ text, template: '__proto__' });
  const onyx = await renderLocalResume({ text, template: defaultLocalResumeTemplate });
  assert.deepEqual(fallback, onyx);
  assert.match(fallback.html, /Another heading/u);
  assert.match(fallback.html, /1\.5× faster ETL for user_event_stream\./u);
});

test('renders Markdown mailto and https links cleanly without raw bracket syntax and strips unsafe protocols', async () => {
  const md = [
    '# 林予安',
    '邮箱：[yuan.lin@example.com](mailto:yuan.lin@example.com)',
    'GitHub：[github.com/linyuan-infra](https://github.com/linyuan-infra)',
    '## 项目经历',
    '- 开源项目：[Agent Sandbox](https://github.com/linyuan-infra/sandbox)，避免 [恶意链接](javascript:alert(1))。',
  ].join('\n');
  const page = await renderLocalResume({ text: md, template: 'onyx' });
  assert.doesNotMatch(page.html, /\[yuan\.lin@example\.com\]|\(mailto:|\[github\.com|\[Agent Sandbox\]|javascript:/iu);
  assert.ok(page.html.includes('yuan.lin@example.com'));
  assert.ok(page.html.includes('github.com/linyuan-infra'));
  assert.ok(page.html.includes('Agent Sandbox'));
  assert.ok(page.html.includes('href="https://github.com/linyuan-infra/sandbox"'));
  assert.ok(page.html.includes('恶意链接'));
});

test('local-templates keeps the full renderer lazy-loaded and its static template catalog stays in sync', async () => {
  const source = await readFile(new URL('../src/local-templates.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\s+[\s\S]*?from\s+['"]\.\/vendor\/reactive-resume-renderer\.mjs['"]/mu,
    'local-templates.mjs must not statically import the full renderer at startup');
  const renderer = await import('../src/vendor/reactive-resume-renderer.mjs');
  assert.deepEqual([...templateIds], [...renderer.templateSchema.options]);
  assert.deepEqual(catalogLayouts, renderer.templateLayouts);
});

test('bundled renderer omits inert unencrypted third-party doc URLs while retaining standard XML namespaces', async () => {
  const bundle = await readFile(new URL('../src/vendor/reactive-resume-renderer.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(bundle, /css-infos\.net|dottoro\.com|cssdot\.ru|phrogz\.net/iu);
  const httpHosts = [...new Set(bundle.match(/http:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || [])].sort();
  assert.deepEqual(httpHosts, ['http://json-schema.org', 'http://www.w3.org']);
});

test('splits diverse contact delimiters, preserves visible clickable links across header & body, and applies editorial spacing', async () => {
  const md = [
    '# 林予安',
    '邮箱：[yuan.lin@example.com](mailto:yuan.lin@example.com) | 手机：138-0013-8024 | 地址：上海 · 可接受远程 | GitHub：github.com/linyuan-infra',
    '## 个人简介',
    '主导 <https://github.com/linyuan-infra/vllm-lite> 与 https://example.org/docs 建设。',
  ].join('\n');
  const page = await renderLocalResume({ text: md, template: 'onyx' });
  assert.ok(page.html.includes('上海 · 可接受远程'));
  assert.match(page.html, /rr-contact-pair"><span class="[^"]*rr-contact-affix">邮箱：<\/span><a[^>]*class="[^"]*rr-contact-link[^"]*"[^>]*href="mailto:yuan\.lin@example\.com"[^>]*>[\s\S]*?yuan\.lin@example\.com[\s\S]*?<\/a>/u);
  assert.match(page.html, /rr-contact-pair"><span class="[^"]*rr-contact-affix">GitHub：<\/span><a[^>]*class="[^"]*rr-contact-link[^"]*"[^>]*href="https:\/\/github\.com\/linyuan-infra"[^>]*>[\s\S]*?github\.com\/linyuan-infra[\s\S]*?<\/a>/u);
  assert.doesNotMatch(page.html, /<a[^>]*>(?:(?!<\/a>)[\s\S])*?GitHub：/u);
  assert.doesNotMatch(page.html, /<a[^>]*>(?:(?!<\/a>)[\s\S])*?邮箱：/u);
  assert.match(page.html, /<a[^>]*href="https:\/\/github\.com\/linyuan-infra\/vllm-lite"[^>]*>/u);
  assert.match(page.html, /<a[^>]*href="https:\/\/example\.org\/docs"[^>]*>/u);
  assert.doesNotMatch(page.html, /<a[^>]*href="mailto:yuan\.lin@example\.com"[^>]*>(?:(?!<\/a>)[\s\S])*?138-0013-8024/u);
  assert.match(page.css, /\.rr a\[href\]\s*\{[^}]*text-decoration:\s*underline/u);
  assert.match(page.css, /column-gap:\s*13pt/u);

  const printable = buildPrintableResumeHtml({ ...page, title: '林予安' });
  assert.doesNotMatch(printable, /pointer-events:\s*none/u);

  const rawContactPage = await renderLocalResume({
    text: '# 林予安\n邮箱：yuan.lin@example.com | GitHub：github.com/linyuan-infra\n## 经历\n- 构建推理平台',
    template: 'onyx',
  });
  assert.match(rawContactPage.html, /rr-contact-pair"><span class="[^"]*rr-contact-affix">邮箱：<\/span><a[^>]*class="[^"]*rr-contact-link[^"]*"[^>]*href="mailto:yuan\.lin@example\.com"[^>]*>[\s\S]*?yuan\.lin@example\.com[\s\S]*?<\/a>/u);
  assert.match(rawContactPage.html, /rr-contact-pair"><span class="[^"]*rr-contact-affix">GitHub：<\/span><a[^>]*class="[^"]*rr-contact-link[^"]*"[^>]*href="https:\/\/github\.com\/linyuan-infra"[^>]*>[\s\S]*?github\.com\/linyuan-infra[\s\S]*?<\/a>/u);
  assert.doesNotMatch(rawContactPage.html, /<a[^>]*>(?:(?!<\/a>)[\s\S])*?GitHub：/u);

  // Also handles middle-dot, double-space, and space-separated labeled contacts without relying on `|`
  const dotPage = await renderLocalResume({
    text: '# Alex Chen\nalex@example.com · 415-555-0199 · github.com/alexchen\n## Experience\n- Built telemetry',
    template: 'chikorita',
  });
  assert.match(dotPage.html, /<a[^>]*href="mailto:alex@example\.com"/u);
  assert.match(dotPage.html, /<a[^>]*href="https:\/\/github\.com\/alexchen"/u);
  assert.match(dotPage.css, /column-gap:\s*13pt/u);

  const labelSpacePage = await renderLocalResume({
    text: '# 张三\n邮箱：zhangsan@example.com 手机：139-0000-1111 GitHub：github.com/zhangsan\n## 经历\n- 架构升级',
    template: 'rhyhorn',
  });
  assert.match(labelSpacePage.html, /<a[^>]*href="mailto:zhangsan@example\.com"/u);
  assert.match(labelSpacePage.html, /<a[^>]*href="https:\/\/github\.com\/zhangsan"/u);
  assert.match(labelSpacePage.css, /padding-right:\s*7pt/u);

  const porygonPage = await renderLocalResume({ text: md, template: 'porygon' });
  assert.doesNotMatch(porygonPage.css, /column-gap:\s*13pt/u);

  if (findLocalPdfBrowser()) {
    const pdfRes = await renderLocalResumePdf({ title: '林予安', text: md, template: 'onyx' });
    const latin = pdfRes.pdf.toString('latin1');
    assert.match(latin, /\/Subtype\s*\/Link/u);
    assert.match(latin, /mailto:yuan\.lin@example\.com/u);
    assert.match(latin, /https:\/\/github\.com\/linyuan-infra/u);
  }
});

test('falls back to fullWidth on two-column templates when no sidebar sections exist and preserves date lines', async () => {
  const md = [
    '# 林予安',
    '2019.07 - 2023.06',
    '## 技术栈',
    '- Kubernetes、Go、Rust',
  ].join('\n');
  for (const tpl of localResumeTemplates.filter(t => t.columns === 2)) {
    const page = await renderLocalResume({ text: md, template: tpl.id });
    assert.doesNotMatch(page.html, /data-region="sidebar"/u, `${tpl.id} should collapse empty sidebar`);
    assert.ok(page.html.includes('2019.07 - 2023.06'), `${tpl.id} must preserve pure date range line`);
    assert.ok(page.html.includes('Kubernetes、Go、Rust'), `${tpl.id} must preserve section body`);
  }
});
