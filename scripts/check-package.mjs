// Validate the plugin package against the DSH plugin packaging contract.
// Usage: node scripts/check-package.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const warnings = [];
const fail = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

function readText(rel) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) {
    fail(`missing file: ${rel}`);
    return null;
  }
  const buf = fs.readFileSync(p);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) fail(`${rel} has a UTF-8 BOM`);
  const text = buf.toString('utf8');
  if (text.includes('\uFFFD')) fail(`${rel} contains replacement characters (mojibake)`);
  return text;
}

const pkgText = readText('package.json');
let pkg = {};
if (pkgText) {
  try {
    pkg = JSON.parse(pkgText);
  } catch (e) {
    fail(`package.json is not valid JSON: ${e.message}`);
  }
}

const requiredFields = ['name', 'version', 'description', 'type', 'license', 'exports', 'files', 'engines', 'dsh'];
for (const f of requiredFields) if (!(f in pkg)) fail(`package.json missing "${f}"`);
if (pkg.name && !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(pkg.name)) fail(`invalid package name: ${pkg.name}`);
if (pkg.version && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version)) fail(`invalid version: ${pkg.version}`);
if (pkg.type !== 'module') fail('package.json type should be "module"');
for (const f of ['homepage', 'repository', 'bugs', 'author', 'keywords']) if (!(f in pkg)) warn(`package.json missing "${f}" (recommended)`);
if (!pkg.repository || !pkg.repository.url) fail('package.json missing repository.url');

if (!pkg.dsh?.bundle?.patch) {
  fail('package.json missing dsh.bundle.patch');
} else {
  const patch = pkg.dsh.bundle.patch;
  const text = readText(path.normalize(patch));
  if (text !== null && !/dsh-freecode/.test(text)) fail(`bundle patch ${patch} does not reference dsh-freecode`);
}

if (!pkg.dsh?.client) fail('package.json missing dsh.client');
if (!Array.isArray(pkg.exports) && pkg.exports) {
  for (const [key, target] of Object.entries(pkg.exports)) {
    const p = path.normalize(String(target).replace(/^\.\//, ''));
    if (p.includes('*')) {
      const dir = path.dirname(p);
      if (!fs.existsSync(path.join(root, dir))) fail(`exports "${key}" points to missing directory ${dir}`);
    } else if (!fs.existsSync(path.join(root, p))) {
      fail(`exports "${key}" points to missing file ${p}`);
    }
  }
}

if (Array.isArray(pkg.files)) {
  for (const entry of pkg.files) {
    if (entry.includes('*')) {
      const dir = path.dirname(entry);
      if (!fs.existsSync(path.join(root, dir))) fail(`files entry "${entry}" directory missing`);
    } else if (!fs.existsSync(path.join(root, entry))) {
      fail(`files entry "${entry}" missing`);
    }
  }
}

for (const rel of ['README.md', 'CHANGELOG.md', 'LICENSE', 'index.js', 'client.js', 'docs/DETAIL.md', 'locale/zh.json', 'locale/en.json']) {
  readText(rel);
}
for (const rel of ['locale/zh.json', 'locale/en.json']) {
  const t = readText(rel);
  if (t) {
    try {
      const j = JSON.parse(t);
      if (!j.meta?.title || !j.meta?.description) fail(`${rel} missing meta.title or meta.description`);
    } catch (e) {
      fail(`${rel} is not valid JSON: ${e.message}`);
    }
  }
}

const publicText = ['README.md', 'docs/DETAIL.md', 'CHANGELOG.md', 'package.json', 'locale/zh.json', 'locale/en.json'];
for (const rel of publicText) {
  const t = readText(rel);
  if (t && /(maominghuan|毛明欢|gho_|github_pat_|fc_rt_)/.test(t)) fail(`${rel} contains personal/secret-looking text`);
}

if (errors.length === 0) {
  console.log(`package check OK: ${pkg.name}@${pkg.version}`);
  for (const w of warnings) console.log('warn:', w);
  process.exit(0);
}
console.error('package check FAILED:');
for (const e of errors) console.error(' -', e);
process.exit(1);
