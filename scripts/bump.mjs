#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const nextVer = (process.argv[2] || '').replace(/^v/i, '').trim();
if (!/^\d+\.\d+\.\d+$/.test(nextVer)) {
  console.error('Usage: npm run bump -- <MAJOR.MINOR.PATCH>  (e.g. npm run bump -- 1.8.0)');
  process.exit(1);
}

const root = process.cwd();
const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const oldVer = pkg.version;
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

// 1. package.json
pkg.version = nextVer;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

// 2. public/version.json
fs.writeFileSync(
  path.join(root, 'public/version.json'),
  JSON.stringify({ version: nextVer, releasedAt: today, channel: 'stable' }, null, 2) + '\n',
  'utf8'
);

// 3. Replace exact old version & ?v= query strings across code/HTML
const targets = [
  'public/service-worker.js',
  'public/index.html',
  'public/labels.html',
  'public/sheets.html',
  'public/docs.html',
  'public/js/config.js',
  'public/js/firebase.js',
  'public/js/utils.js',
  'public/js/pwa.js',
  'public/js/router.js',
  'public/js/receipt.js',
  'public/js/app.js',
  'public/js/labels/barcode-engine.js',
  'public/js/labels/btw-parser.js',
  'public/js/labels/tspl-webusb.js',
  'public/js/labels/labels-app.js',
  'public/js/sheets/sheets-app.js',
  'public/js/docs/docs-app.js',
  'public/js/collab-engine.js'
];
const escapedOld = oldVer.replace(/\./g, '\\.');
const re = new RegExp(escapedOld, 'g');
for (const rel of targets) {
  const full = path.join(root, rel);
  const src = fs.readFileSync(full, 'utf8');
  fs.writeFileSync(full, src.replace(re, nextVer), 'utf8');
}

// 4. guide.html .ver-pill and example version label (leave changelog history intact)
const guidePath = path.join(root, 'public/guide.html');
let guide = fs.readFileSync(guidePath, 'utf8');
guide = guide.replace(`<span class="ver-pill">v${oldVer}</span>`, `<span class="ver-pill">v${nextVer}</span>`);
guide = guide.replace(`（如 <span class="code">v${oldVer}</span>）`, `（如 <span class="code">v${nextVer}</span>）`);
fs.writeFileSync(guidePath, guide, 'utf8');

// 5. README.md version badge and current version header
const readmePath = path.join(root, 'README.md');
if (fs.existsSync(readmePath)) {
  let readme = fs.readFileSync(readmePath, 'utf8');
  readme = readme.replace(`version-v${oldVer}-`, `version-v${nextVer}-`);
  readme = readme.replace(`目前版本：\`v${oldVer}\``, `目前版本：\`v${nextVer}\``);
  fs.writeFileSync(readmePath, readme, 'utf8');
}

console.log(`Bumped version ${oldVer} -> ${nextVer} (${today}). Remember to update public/guide.html #sec-changelog (and README.md if modules/routes changed)!`);
