// Self-check for the approval → rule round trip (the window's "允许，不再询问"
// verdict). Run from apps/server:  pnpm selfcheck
//
// The permission store resolves ~/.lucky at import time, so the isolated home
// must be in place before the module graph loads — this check never touches the
// real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'lucky-perm-'));
mkdirSync(join(home, '.lucky'), { recursive: true });
process.env.USERPROFILE = home;
process.env.HOME = home;

const { loadPermissions } = await import('@lucky/permissions-core');
const { matchPermissionPattern, rememberApproval } = await import('@lucky/permissions-core');

test('accept-session writes an allow rule the next call matches', () => {
  rememberApproval('write', { file_path: 'a.ts' });
  const m = matchPermissionPattern('write', { file_path: 'a.ts' });
  assert.equal(m?.behavior, 'allow');
  assert.equal(m?.layer, 'local');
});

test('a bash grant stores the command prefix, not the whole tool', () => {
  rememberApproval('bash', { command: 'git diff --stat' });
  assert.equal(matchPermissionPattern('bash', { command: 'git diff --stat HEAD' })?.behavior, 'allow');
  assert.equal(matchPermissionPattern('bash', { command: 'rm -rf /' }), null);
});

test('a bash command with no extractable prefix writes no rule', () => {
  const count = loadPermissions().local.length;
  rememberApproval('bash', { command: '> /tmp/x' });
  assert.equal(loadPermissions().local.length, count);
  assert.equal(matchPermissionPattern('bash', { command: 'anything' }), null);
});
