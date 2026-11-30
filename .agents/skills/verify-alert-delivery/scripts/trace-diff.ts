// Condense a tla-mc counterexample into the variables each step changed.
// tla-mc prints full states without action names; this prints State 1 in
// full, then only what differs, field by field for functions and records.
// Usage: node trace-diff.ts <tla-mc output file>
import { readFileSync } from "node:fs";

const text = readFileSync(process.argv[2] ?? "/dev/stdin", "utf8");
const states: Map<string, string>[] = [];
let current: Map<string, string> | null = null;
for (const line of text.split("\n")) {
  if (/^State \d+:/.test(line)) {
    current = new Map();
    states.push(current);
    continue;
  }
  const match = /^\/\\ (\w+) = (.*)$/.exec(line);
  if (match && current) current.set(match[1], match[2]);
  else if (!line.startsWith("/\\")) current = null;
}

// Split a TLC function `(k :> v @@ k :> v)` or record `[f |-> v, ...]` into
// entries, so a diff names the one key that moved.
function entries(value: string): Map<string, string> | null {
  const fn = /^\((.*)\)$/s.exec(value);
  const rec = /^\[(.*)\]$/s.exec(value);
  const body = fn?.[1] ?? rec?.[1];
  if (!body) return null;
  const sep = fn ? " @@ " : ", ";
  const arrow = fn ? " :> " : " |-> ";
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if ("([{<".includes(c) && !(c === "<" && body[i + 1] === "-")) depth++;
    else if (")]}>".includes(c) && !(c === ">" && body[i - 1] === "-" ) && !(c === ">" && body[i - 1] === ":")) depth--;
    if (depth === 0 && body.startsWith(sep, i)) {
      parts.push(body.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(body.slice(start));
  const out = new Map<string, string>();
  for (const part of parts) {
    const at = part.indexOf(arrow);
    if (at < 0) return null;
    out.set(part.slice(0, at), part.slice(at + arrow.length));
  }
  return out;
}

states.forEach((state, index) => {
  console.log(`State ${index + 1}:`);
  const previous = states[index - 1];
  for (const [name, value] of state) {
    if (!previous) {
      console.log(`  ${name} = ${value}`);
      continue;
    }
    const before = previous.get(name);
    if (before === value) continue;
    const a = before ? entries(before) : null;
    const b = entries(value);
    if (a && b) {
      for (const [key, v] of b) if (a.get(key) !== v) console.log(`  ${name}[${key}] = ${v}`);
    } else {
      console.log(`  ${name} = ${value}`);
    }
  }
});
const error = /^Error: .*$/m.exec(text);
if (error) console.log(error[0]);
