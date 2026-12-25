import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(
  process.env.STREAM_PICKER_CSS_PATH ?? new URL("../web/src/components/StreamPicker.css", import.meta.url),
  "utf8",
);

function block(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `Missing ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 1;
  for (let index = open + 1; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}" && --depth === 0) return css.slice(open + 1, index);
  }
  assert.fail(`Unclosed ${selector}`);
}

// "Check provider" stood in a warning about the cache status. It now stands in
// the message about a release that could not be started.
test("a failed start keeps readable text and a touch-sized action on narrow screens", () => {
  const message = block(source, ".streams-error");
  assert.match(message, /display:\s*flex\s*;/);
  assert.match(message, /flex-wrap:\s*wrap\s*;/);
  const text = block(source, ".streams-error > span");
  assert.match(text, /flex:\s*1\s+1\s+200px\s*;/);
  assert.match(text, /min-width:\s*0\s*;/);
  const action = block(source, ".streams-error .btn");
  for (const declaration of [
    /flex:\s*0\s+0\s+auto\s*;/,
    /min-height:\s*44px\s*;/,
    /max-width:\s*100%\s*;/,
    /white-space:\s*normal\s*;/,
  ]) assert.match(action, declaration);
});
