#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
  console.error('✗', msg);
}
function ok(msg) {
  console.log('✓', msg);
}

// 1. Check JS syntax
const classicJs = ['public/service-worker.js', 'public/js/numpad.js'];
for (const rel of classicJs) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'pipe' });
    ok(`JS syntax OK: ${rel}`);
  } catch (e) {
    fail(`JS syntax error in ${rel}: ${e.stderr?.toString() || e.message}`);
  }
}

// 2. Check ES module syntax
const esmFiles = [
  'public/js/config.js',
  'public/js/firebase.js',
  'public/js/utils.js',
  'public/js/pwa.js',
  'public/js/router.js',
  'public/js/receipt.js',
  'public/js/app.js',
  'public/js/labels/barcode-engine.js',
  'public/js/labels/btw-parser.js',
  'public/js/labels/docx-parser.js',
  'public/js/labels/docx-export.js',
  'public/js/office-export.js',
  'public/js/office-touch.js',
  'public/js/labels/tspl-webusb.js',
  'public/js/labels/labels-app.js',
  'public/js/sheets/sheets-app.js',
  'public/js/docs/docs-app.js',
  'public/js/collab-engine.js'
];
for (const rel of esmFiles) {
  try {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    new vm.SourceTextModule(code, { identifier: rel });
    ok(`ESM syntax OK: ${rel}`);
  } catch (e) {
    fail(`ESM syntax error in ${rel}: ${e.message}`);
  }
}

// 3. SemVer consistency across all 5+ files
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ver = pkg.version;
const vJson = JSON.parse(fs.readFileSync(path.join(root, 'public/version.json'), 'utf8'));
if (vJson.version !== ver) fail(`version.json (${vJson.version}) !== package.json (${ver})`);
else ok(`version.json matches ${ver}`);

const sw = fs.readFileSync(path.join(root, 'public/service-worker.js'), 'utf8');
if (!sw.includes(`const APP_VERSION = '${ver}';`)) fail(`service-worker.js APP_VERSION !== ${ver}`);
else ok(`service-worker.js APP_VERSION matches ${ver}`);

const cfg = fs.readFileSync(path.join(root, 'public/js/config.js'), 'utf8');
if (!cfg.includes(`export const APP_VERSION = '${ver}';`)) fail(`config.js APP_VERSION !== ${ver}`);
else ok(`config.js APP_VERSION matches ${ver}`);

const idx = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const idxLabels = [...idx.matchAll(/data-app-version-label>v([^<]+)</g)].map(m => m[1]);
if (!idxLabels.length || idxLabels.some(l => l !== ver)) {
  fail(`index.html [data-app-version-label] mismatch: ${JSON.stringify(idxLabels)} vs ${ver}`);
} else ok(`index.html labels match v${ver}`);

const guide = fs.readFileSync(path.join(root, 'public/guide.html'), 'utf8');
if (!guide.includes(`<span class="ver-pill">v${ver}</span>`)) {
  fail(`guide.html .ver-pill does not match v${ver}`);
} else ok(`guide.html .ver-pill matches v${ver}`);

const labelsHtml = fs.readFileSync(path.join(root, 'public/labels.html'), 'utf8');
if (!labelsHtml.includes(`/js/labels/labels-app.js?v=${ver}`)) {
  fail(`labels.html ?v= query does not match ${ver}`);
} else ok(`labels.html cache-bust matches v${ver}`);
const lblBadges = [...labelsHtml.matchAll(/data-app-version-label>v([^<]+)</g)].map(m => m[1]);
if (!lblBadges.length || lblBadges.some(l => l !== ver)) {
  fail(`labels.html [data-app-version-label] mismatch: ${JSON.stringify(lblBadges)} vs ${ver}`);
} else ok(`labels.html labels match v${ver}`);

const sheetsHtml = fs.readFileSync(path.join(root, 'public/sheets.html'), 'utf8');
if (!sheetsHtml.includes(`/js/sheets/sheets-app.js?v=${ver}`)) {
  fail(`sheets.html ?v= query does not match ${ver}`);
} else ok(`sheets.html cache-bust matches v${ver}`);
const shBadges = [...sheetsHtml.matchAll(/data-app-version-label>v([^<]+)</g)].map(m => m[1]);
if (!shBadges.length || shBadges.some(l => l !== ver)) {
  fail(`sheets.html [data-app-version-label] mismatch: ${JSON.stringify(shBadges)} vs ${ver}`);
} else ok(`sheets.html labels match v${ver}`);

const docsHtml = fs.readFileSync(path.join(root, 'public/docs.html'), 'utf8');
if (!docsHtml.includes(`/js/docs/docs-app.js?v=${ver}`)) {
  fail(`docs.html ?v= query does not match ${ver}`);
} else ok(`docs.html cache-bust matches v${ver}`);
const docBadges = [...docsHtml.matchAll(/data-app-version-label>v([^<]+)</g)].map(m => m[1]);
if (!docBadges.length || docBadges.some(l => l !== ver)) {
  fail(`docs.html [data-app-version-label] mismatch: ${JSON.stringify(docBadges)} vs ${ver}`);
} else ok(`docs.html labels match v${ver}`);

// 4. Critical contract checks (prevent modularization regressions)
if (!/ROLE_ACCESS[\s\S]*pos:\s*true[\s\S]*admin:\s*true[\s\S]*tabs:\s*\[/.test(cfg)) {
  fail('config.js ROLE_ACCESS missing { pos, admin, tabs } schema!');
} else ok('config.js ROLE_ACCESS contract OK');

const utils = fs.readFileSync(path.join(root, 'public/js/utils.js'), 'utf8');
if (!/return\s*\{\s*cRef,\s*next,\s*receiptNo:/.test(utils)) {
  fail('utils.js allocateSeqTx must return { cRef, next, receiptNo }!');
} else ok('utils.js allocateSeqTx contract OK');

// 5. README.md version & terminology check
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
if (!readme.includes(`version-v${ver}-`) || !readme.includes(`目前版本：\`v${ver}\``)) {
  fail(`README.md version badge/header does not match v${ver}`);
} else ok(`README.md version matches v${ver}`);

// 6. Terminology check (AGENTS.md: always use 崇元福利社智慧核 without 系統 suffix)
if (
  idx.includes('崇元福利社智慧核系統') ||
  labelsHtml.includes('崇元福利社智慧核系統') ||
  sheetsHtml.includes('崇元福利社智慧核系統') ||
  docsHtml.includes('崇元福利社智慧核系統') ||
  guide.includes('崇元福利社智慧核系統') ||
  readme.includes('崇元福利社智慧核系統')
) {
  fail('HTML/README contains forbidden suffix 崇元福利社智慧核系統');
} else ok('Naming convention OK');

if (errors.length) {
  console.error(`\nFAILED with ${errors.length} error(s).`);
  process.exit(1);
}
console.log(`\nAll checks passed for v${ver}!`);
