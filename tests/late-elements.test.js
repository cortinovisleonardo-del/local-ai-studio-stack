// An inline script runs before the HTML below it exists, so `$("id")?.addEventListener` on a later
// element silently does nothing. Such code must wait for DOMContentLoaded.
const assert = require("assert"), fs = require("fs"), path = require("path");
const file = process.argv[2] || path.join(__dirname, "../webui/index.html");
const html = fs.readFileSync(file, "utf8");
const late = [];
for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  const after = html.slice(m.index + m[0].length);
  for (const line of m[1].split("\n")) {
    const hit = line.match(/^ {4}\$\("([\w-]+)"\)(\?\.addEventListener|\.addEventListener|\.on\w+ =)/);
    if (hit && after.includes(`id="${hit[1]}"`)) late.push(hit[1]);
  }
}
assert.deepStrictEqual(late, [], "bound before they exist: " + late.join(", "));
console.log("late-elements ok");
