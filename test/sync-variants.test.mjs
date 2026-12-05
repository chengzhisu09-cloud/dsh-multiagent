import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  detectEol,
  normalizeLf,
  applyEol,
  checkVariantInvariants,
  mergeThreeWay,
  runSync,
  parseArgs,
} from '../scripts/sync-variants.mjs';

function git(cwd, args) {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

function makeMiniStore({ host, members, autoMembers, extraTopLine = false }) {
  return [
    '// mini store fixture',
    ...(extraTopLine ? ['', '// variant-only comment shifting line numbers'] : []),
    'export function getRoomHostId(room) {',
    `  return room?.hostAgentId || (room?.memberAgentIds || [])[0] || '${host}';`,
    '}',
    '',
    'function defaultRoom() {',
    '  return {',
    `    id: 'room_main', name: '${host} 圆桌',`,
    `    hostAgentId: '${host}',`,
    `    memberAgentIds: ${members},`,
    `    autoMemberIds: ${autoMembers},`,
    '  };',
    '}',
    '',
    'function ensureStructure(s) {',
    '  const room = s.rooms[0];',
    `  if (!room.memberAgentIds?.length) room.memberAgentIds = ${members};`,
    `  if (!room.memberAgentIds.includes('${host}')) room.memberAgentIds.unshift('${host}');`,
    `  if (!room.hostAgentId) room.hostAgentId = '${host}';`,
    `  if (!room.autoMemberIds?.length) room.autoMemberIds = ${autoMembers};`,
    `  if (!room.autoMemberIds.includes('${host}')) room.autoMemberIds.unshift('${host}');`,
    '}',
    '',
    'export function helperValue() {',
    '  return 1;',
    '}',
    '',
  ].join('\n');
}

function makeMiniTest({ host, expectedHelper = 1 }) {
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { getRoomHostId, helperValue } from '../lib/store.js';",
    '',
    "test('room host default', () => {",
    `  assert.equal(getRoomHostId({}), '${host}');`,
    '});',
    '',
    "test('helper value', () => {",
    `  assert.equal(helperValue(), ${expectedHelper});`,
    '});',
    '',
  ].join('\n');
}

async function setupMiniRepos(root) {
  const mainDir = join(root, 'dsh-multiagent');
  const codexDir = join(root, 'multiagent-codex');
  const agyDir = join(root, 'multiagent-agy');

  const specs = [
    { dir: mainDir, host: 'agt_lead', members: "['agt_lead', 'agt_codex']", auto: "['agt_lead', 'agt_codex']", eol: '\n', extra: false },
    { dir: codexDir, host: 'agt_codex', members: "['agt_codex', 'agt_lead']", auto: "['agt_codex']", eol: '\r\n', extra: true },
    { dir: agyDir, host: 'agt_antigravity', members: "['agt_antigravity', 'agt_codex']", auto: "['agt_antigravity', 'agt_codex']", eol: '\r\n', extra: true },
  ];

  for (const sp of specs) {
    await mkdir(join(sp.dir, 'lib'), { recursive: true });
    await mkdir(join(sp.dir, 'test'), { recursive: true });
    await writeFile(join(sp.dir, 'package.json'), '{"type":"module"}\n', 'utf8');
    await writeFile(
      join(sp.dir, 'lib', 'store.js'),
      applyEol(makeMiniStore({ host: sp.host, members: sp.members, autoMembers: sp.auto, extraTopLine: sp.extra }), sp.eol),
      'utf8'
    );
    await writeFile(
      join(sp.dir, 'test', 'store.test.mjs'),
      applyEol(makeMiniTest({ host: sp.host, expectedHelper: 1 }), sp.eol),
      'utf8'
    );
    git(sp.dir, ['init']);
    git(sp.dir, ['config', 'user.email', 'test@example.com']);
    git(sp.dir, ['config', 'user.name', 'Test']);
    git(sp.dir, ['add', '.']);
    git(sp.dir, ['commit', '-m', 'init']);
  }

  return { mainDir, codexDir, agyDir };
}

test('EOL helpers and variant invariant guard catch protected overwrites', () => {
  assert.equal(detectEol('a\r\nb\r\n'), '\r\n');
  assert.equal(detectEol('a\nb\n'), '\n');
  assert.equal(normalizeLf('a\r\nb\r\n'), 'a\nb\n');
  assert.equal(applyEol('a\nb\n', '\r\n'), 'a\r\nb\r\n');

  const beforeCodex = makeMiniStore({ host: 'agt_codex', members: "['agt_codex', 'agt_lead']", autoMembers: "['agt_codex']", extraTopLine: true });
  const overwritten = beforeCodex.replace("hostAgentId: 'agt_codex'", "hostAgentId: 'agt_lead'");
  const violations = checkVariantInvariants('lib/store.js', beforeCodex, overwritten);
  assert.ok(violations.some((v) => v.includes('defaultRoomHost')));

  const badTest = "import { askDshLead } from '../lib/dsh-lead.js';\n" + makeMiniTest({ host: 'agt_codex' });
  const testViolations = checkVariantInvariants('test/store.test.mjs', makeMiniTest({ host: 'agt_codex' }), badTest);
  assert.ok(testViolations.some((v) => v.includes('dsh-lead.js')));
});

test('dry-run, CRLF-preserving 3-way sync, conflict block, and atomic rollback on test failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sync-variants-e2e-'));
  const silent = { log: () => {}, errorLog: () => {} };
  try {
    const { mainDir, codexDir, agyDir } = await setupMiniRepos(root);

    // 1. Real edit in main (LF): change helperValue + update test
    const mainStorePath = join(mainDir, 'lib', 'store.js');
    const mainTestPath = join(mainDir, 'test', 'store.test.mjs');
    const origMainStore = await readFile(mainStorePath, 'utf8');
    const origMainTest = await readFile(mainTestPath, 'utf8');
    await writeFile(mainStorePath, origMainStore.replace('return 1;', '// synced comment\n  return 2;'), 'utf8');
    await writeFile(mainTestPath, origMainTest.replace('assert.equal(helperValue(), 1);', 'assert.equal(helperValue(), 2);'), 'utf8');

    const codexBefore = await readFile(join(codexDir, 'lib', 'store.js'), 'utf8');

    // 1a. --dry-run touches nothing on disk
    const dryOpts = parseArgs([
      '--main', mainDir,
      '--variants', `${codexDir},${agyDir}`,
      '--files', 'lib/store.js,test/store.test.mjs',
      '--dry-run',
    ]);
    const dryRes = await runSync(dryOpts, silent);
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.operations.length, 4);
    assert.equal(await readFile(join(codexDir, 'lib', 'store.js'), 'utf8'), codexBefore);

    // 1b. Real sync preserves CRLF, preserves host/memberAgentIds/autoMemberIds, and passes 3-repo verify
    const syncOpts = parseArgs([
      '--main', mainDir,
      '--variants', `${codexDir},${agyDir}`,
      '--files', 'lib/store.js,test/store.test.mjs',
    ]);
    const syncRes = await runSync(syncOpts, silent);
    assert.equal(syncRes.ok, true, JSON.stringify(syncRes, null, 2));
    assert.equal(syncRes.verifyResults.length, 3);
    assert.ok(syncRes.verifyResults.every((r) => r.ok && r.pass === 2 && r.total === 2));

    const codexAfter = await readFile(join(codexDir, 'lib', 'store.js'), 'utf8');
    const agyAfter = await readFile(join(agyDir, 'lib', 'store.js'), 'utf8');
    assert.equal(detectEol(codexAfter), '\r\n');
    assert.equal(detectEol(agyAfter), '\r\n');
    assert.ok(codexAfter.includes("hostAgentId: 'agt_codex'"));
    assert.ok(codexAfter.includes('return 2;'));
    assert.ok(agyAfter.includes("hostAgentId: 'agt_antigravity'"));
    assert.ok(agyAfter.includes('return 2;'));

    // Commit synced state in all 3 repos for rollback & conflict tests
    for (const d of [mainDir, codexDir, agyDir]) {
      git(d, ['add', '.']);
      git(d, ['commit', '-m', 'synced']);
    }

    // 2. Conflict on protected hostAgentId line is blocked before writing anything
    const mainNow = await readFile(mainStorePath, 'utf8');
    await writeFile(mainStorePath, mainNow.replace("hostAgentId: 'agt_lead'", "hostAgentId: 'agt_other'"), 'utf8');
    const conflictRes = await runSync(
      parseArgs(['--main', mainDir, '--variants', `${codexDir},${agyDir}`, '--files', 'lib/store.js']),
      silent
    );
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.stage, 'plan');
    assert.equal(await readFile(join(codexDir, 'lib', 'store.js'), 'utf8'), codexAfter);

    // 3. Atomic rollback when variant test fails (only sync store.js with return 3, NOT store.test.mjs!)
    await writeFile(mainStorePath, mainNow.replace('return 2;', 'return 3;'), 'utf8');
    const failVerifyRes = await runSync(
      parseArgs(['--main', mainDir, '--variants', `${codexDir},${agyDir}`, '--files', 'lib/store.js']),
      silent
    );
    assert.equal(failVerifyRes.ok, false);
    assert.equal(failVerifyRes.stage, 'verify');
    assert.equal(failVerifyRes.rolledBack, true);
    assert.equal(await readFile(join(codexDir, 'lib', 'store.js'), 'utf8'), codexAfter);
    assert.equal(await readFile(join(agyDir, 'lib', 'store.js'), 'utf8'), agyAfter);

    // 4. Main-only file rejection
    await assert.rejects(
      () => runSync(parseArgs(['--main', mainDir, '--variants', `${codexDir},${agyDir}`, '--files', 'lib/dsh-lead.js']), silent),
      /禁止同步到变体/
    );

    // 5. Dirty variant target file guard
    await writeFile(join(codexDir, 'lib', 'store.js'), codexAfter + '// local dirty edit\r\n', 'utf8');
    await assert.rejects(
      () => runSync(parseArgs(['--main', mainDir, '--variants', `${codexDir},${agyDir}`, '--files', 'lib/store.js']), silent),
      /已有未提交改动/
    );
    await writeFile(join(codexDir, 'lib', 'store.js'), codexAfter, 'utf8');

    // 6. Auto-detect changed files (omitting --files) + --base HEAD~1 on committed main change
    await writeFile(mainStorePath, mainNow.replace('// synced comment', '// committed comment'), 'utf8');
    git(mainDir, ['add', 'lib/store.js']);
    git(mainDir, ['commit', '-m', 'comment tweak']);
    const autoBaseRes = await runSync(
      parseArgs(['--main', mainDir, '--variants', `${codexDir},${agyDir}`, '--base', 'HEAD~1']),
      silent
    );
    assert.equal(autoBaseRes.ok, true, JSON.stringify(autoBaseRes, null, 2));
    assert.ok((await readFile(join(codexDir, 'lib', 'store.js'), 'utf8')).includes('// committed comment'));
    assert.ok((await readFile(join(agyDir, 'lib', 'store.js'), 'utf8')).includes('// committed comment'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
