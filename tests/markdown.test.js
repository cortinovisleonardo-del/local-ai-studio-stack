const assert = require("node:assert/strict");
const { toHtml, highlight } = require("../webui/studio-markdown.js");

// Nothing from the model may become markup, wherever it is put
for (const bad of ['<img src=x onerror=alert(1)>', '**<script>x</script>**', '`<b>`', '```js\n<script>1</script>\n```', '| <i>a</i> | b |\n|---|---|\n| <img src=x> | 2 |', '> <svg onload=1>', '- <a href=x>y</a>', '```"><img src=x>\ncode\n```', '[<img src=x>](https://a.b)']) {
  assert.doesNotMatch(toHtml(bad), /<(?:img|script|svg|i|b|a href=x)\b/i, bad);
}
assert.doesNotMatch(toHtml("[x](javascript:alert(1)) [y](data:text/html,1)"), /<a/);
assert.doesNotMatch(toHtml('[x](https://a.b/"onmouseover="alert(1))'), /"onmouseover="/);
assert.doesNotMatch(toHtml("\u00010\u0001 plain"), /undefined|\u0001/);

assert.equal(toHtml("a\nb\n\nc"), "<p>a\nb</p><p>c</p>");
assert.equal(toHtml("**b** and *i* and ~~s~~ and snake_case_name"), "<p><strong>b</strong> and <em>i</em> and <del>s</del> and snake_case_name</p>");
assert.equal(toHtml("2 * 3 * 4"), "<p>2 * 3 * 4</p>");
assert.match(toHtml("## Title"), /^<div class="h h2" role="heading" aria-level="4">Title<\/div>$/);
assert.equal(toHtml("a\n\n---\n\nb"), "<p>a</p><hr><p>b</p>");
assert.equal(toHtml("- a\n- b\n  - c\n- d"), "<ul><li>a</li><li>b<ul><li>c</li></ul></li><li>d</li></ul>");
assert.equal(toHtml("3. a\n4. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
assert.equal(toHtml("1. a\n\n2. b"), "<ol><li>a</li><li>b</li></ol>");
assert.match(toHtml("- [x] done\n- [ ] todo"), /<li class="task done">done<\/li><li class="task">todo<\/li>/);
assert.match(toHtml("1. run\n   ```sh\n   ls\n   ```\n2. next"), /<li>run<pre data-lang="sh">.*ls<\/code><\/pre><\/li><li>next<\/li>/);
assert.equal(toHtml("> a\n> b"), "<blockquote><p>a\nb</p></blockquote>");
assert.equal(toHtml("| A | B |\n|---|--:|\n| 1 | 2 |\n| 3 |"), '<div class="md-table"><table><thead><tr><th>A</th><th class="end">B</th></tr></thead><tbody><tr><td>1</td><td class="end">2</td></tr><tr><td>3</td><td class="end"></td></tr></tbody></table></div>');
assert.match(toHtml("see [the docs](https://a.b/c_(d)) or https://x.y/z."), /<a href="https:\/\/a\.b\/c_\(d\)"[^>]*>the docs<\/a> or <a href="https:\/\/x\.y\/z"[^>]*>https:\/\/x\.y\/z<\/a>\./);
assert.match(toHtml("[`code`](https://a.b)"), /<a [^>]*><code>code<\/code><\/a>/);
// A reply that is still being written
assert.match(toHtml("text\n```py\nx = 1"), /<pre data-lang="py">/);
assert.match(toHtml("```\nplain\n```"), /^<pre><button data-do="code">Copy<\/button><code>plain<\/code><\/pre>$/);
assert.match(toHtml("```md\na `b` c\n```"), /a `b` c<\/code>/);
// Highlighting keeps the code itself unchanged
const code = 'const a = "x // y"; // note\nfn(0x1f, 2.5) /* <b> */';
const plain = highlight(code, "js").replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
assert.equal(plain, code);
assert.match(highlight(code, "js"), /<span class="t-s">&#34;x \/\/ y&#34;<\/span>/);
// Long and awkward text must stay fast
const t = Date.now();
toHtml("*".repeat(5000)); toHtml("`".repeat(3001)); toHtml("[".repeat(5000)); toHtml("- a\n".repeat(3000)); toHtml("_a ".repeat(4000)); toHtml("> ".repeat(3000));
assert.ok(Date.now() - t < 1500, `slow: ${Date.now() - t} ms`);
console.log("markdown tests passed");
