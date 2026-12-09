import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The page can be open before the assistant starts watching, so the watch must read from the first line.
test('the watch instructions do not skip messages sent before it starts', () => {
  const skill = fs.readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /tail -n \+1 -F <session>\/events\.jsonl/);
  assert.doesNotMatch(skill, /tail -n 0/);
});
