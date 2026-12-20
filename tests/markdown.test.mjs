import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, markdown } from '../frontend/js/ui.js';

test('escapeHtml escapes the five characters that matter', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(escapeHtml(null), '');
});

test('script tags come out as text', () => {
  const html = markdown('hello <script>alert(1)</script>');
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('raw html elements and handlers never survive', () => {
  for (const input of ['<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<iframe src="javascript:alert(1)">']) {
    const html = markdown(input);
    assert.ok(!/<(img|svg|iframe)/i.test(html), html);
  }
});

test('javascript: and data: links are dropped, http(s) kept', () => {
  assert.ok(!markdown('[click](javascript:alert(1))').includes('href'));
  assert.ok(!markdown('[click](data:text/html,hi)').includes('href'));
  assert.ok(!markdown('[click](JaVaScRiPt:alert(1))').includes('href'));
  const ok = markdown('[docs](https://example.com/a?b=1&c=2)');
  assert.match(ok, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
});

test('a link cannot break out of its href', () => {
  const html = markdown('[x](https://example.com/"onmouseover="alert(1))');
  assert.ok(!/href="[^"]*"\s*onmouseover/.test(html), html);
  const bare = markdown('see https://example.com/"><script>alert(1)</script>');
  assert.ok(!bare.includes('<script'), bare);
  assert.ok(!/"\s*onmouseover=/.test(markdown('https://e.com/" onmouseover="x')));
});

test('code spans keep their contents literal', () => {
  const html = markdown('run `<b>**not bold**</b>`');
  assert.ok(html.includes('<code>&lt;b&gt;**not bold**&lt;/b&gt;</code>'), html);
});

test('headings, lists, bold, italics, fences render', () => {
  const html = markdown('## What will look different\n\n- one\n- **two**\n\n1. a\n2. b\n\n*soft* and _soft_\n\n```\n<x>\n```');
  assert.ok(html.includes('<h4>What will look different</h4>'));
  assert.ok(html.includes('<ul><li>one</li><li><strong>two</strong></li></ul>'));
  assert.ok(html.includes('<ol><li>a</li><li>b</li></ol>'));
  assert.ok(html.includes('<em>soft</em> and <em>soft</em>'));
  assert.ok(html.includes('<pre><code>&lt;x&gt;</code></pre>'));
});
