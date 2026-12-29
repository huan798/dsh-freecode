/**
 * Reproduces freecode Desktop's `x-freecode-machine-identity` header:
 * base64url(JSON.stringify({v, f, q, c})) where f is a fingerprint and c the
 * per-component hashes. All values are derived from the local machine; the
 * hashing/canonicalization follows freecode Desktop's runtime.
 */
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const VERSION = 1;
const FINGERPRINT_RE = /^[A-Za-z0-9_-]{43}$/;
const GENERIC_UUIDS = [
  '03000200040005000006000700080009',
  '00020003000400050006000700080009',
  '123456781234567890abcddeefaabbcc',
];
const PLACEHOLDER_RE = /^(unknown|none|null|default string|to be filled by o\.e\.m\.?|not specified|not applicable|n\/a|system serial number|system product name|0+)$/i;

const sha256b64url = (s) => crypto.createHash('sha256').update(s).digest('base64url');

function cleanString(value) {
  if (typeof value !== 'string') return '';
  const t = value.trim().replace(/\s+/g, ' ');
  if (!t || PLACEHOLDER_RE.test(t)) return '';
  return t;
}

function cleanUuid(value) {
  const t = cleanString(value);
  if (!t) return '';
  const hex = t.replace(/-/g, '').toLowerCase();
  if (/^([\da-f]{2})\1{15}$/.test(hex) || GENERIC_UUIDS.includes(hex)) return '';
  return t;
}

function safeInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

function memoryBucketGiB(totalBytes) {
  return Math.max(1, 2 ** Math.round(Math.log2(Math.max(1, totalBytes / 2 ** 30))));
}

/** Canonical JSON: object keys sorted, no whitespace (matches desktop sO()). */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Normalize a raw snapshot the same way the desktop does. */
export function normalizeSnapshot(raw = {}) {
  const uniqueSorted = (list) => [...new Set((Array.isArray(list) ? list : []).map(cleanString).filter(Boolean))].sort();
  const macs = uniqueSorted(raw.network?.macAddresses);
  return {
    machineId: cleanString(raw.machineId),
    system: {
      manufacturer: cleanString(raw.system?.manufacturer),
      model: cleanString(raw.system?.model),
      serial: cleanString(raw.system?.serial),
      uuid: cleanUuid(raw.system?.uuid),
    },
    cpu: {
      manufacturer: cleanString(raw.cpu?.manufacturer),
      brand: cleanString(raw.cpu?.brand),
      cores: safeInt(raw.cpu?.cores),
      physicalCores: safeInt(raw.cpu?.physicalCores),
    },
    os: {
      platform: cleanString(raw.os?.platform),
      distro: cleanString(raw.os?.distro),
      arch: cleanString(raw.os?.arch),
      hostname: cleanString(raw.os?.hostname),
    },
    runtime: {
      nodeVersion: cleanString(raw.runtime?.nodeVersion),
      platform: cleanString(raw.runtime?.platform),
      arch: cleanString(raw.runtime?.arch),
      shell: cleanString(raw.runtime?.shell),
      cpuCount: safeInt(raw.runtime?.cpuCount),
      memoryBucketGiB: safeInt(raw.runtime?.memoryBucketGiB),
    },
    network: {
      macAddresses: macs,
      interfaceCount: safeInt(raw.network?.interfaceCount),
    },
  };
}

/** Build the desktop-shaped identity object from a raw snapshot. */
export function buildMachineIdentity(raw) {
  const t = normalizeSnapshot(raw);
  const quality = [t.machineId, t.system.uuid].filter(Boolean).length > 0 ? 'strong' : t.network.macAddresses.length > 0 ? 'medium' : 'weak';
  const component = (name, value) => {
    if (!value || value === '{}') return undefined;
    return sha256b64url(`freecode:machine-component:v${VERSION}:${name}\0${value}`);
  };
  const shape = canonicalJson({
    manufacturer: t.system.manufacturer,
    model: t.system.model,
    cpu: t.cpu,
    platform: t.os.platform,
    distro: t.os.distro,
    arch: t.os.arch,
    memoryBucketGiB: t.runtime.memoryBucketGiB,
  });
  const components = {};
  const put = (key, value) => {
    if (Array.isArray(value)) {
      if (value.length) components[key] = value;
    } else if (value) {
      components[key] = value;
    }
  };
  put('os_machine', component('os_machine', t.machineId));
  put('hardware_uuid', component('hardware_uuid', t.system.uuid));
  put('hardware_serial', component('hardware_serial', t.system.serial));
  put('hostname', component('hostname', t.os.hostname));
  put('system_shape', component('system_shape', shape));
  put('mac', t.network.macAddresses.slice(0, 8).map((m) => component('mac', m)).filter(Boolean));
  const fingerprint = sha256b64url(`freecode:machine-fingerprint:v${VERSION}\0${canonicalJson(t)}`);
  return Object.freeze({ version: VERSION, fingerprint, quality, components: Object.freeze(components) });
}

/** Encode an identity object as the header value. */
export function encodeMachineIdentity(identity) {
  const payload = { v: identity?.version, f: identity?.fingerprint, q: identity?.quality, c: identity?.components };
  if (payload.v !== VERSION || !FINGERPRINT_RE.test(payload.f || '')) throw new TypeError('invalid machine identity');
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function run(file, args, timeout) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 1024 * 1024 });
  } catch {
    return '';
  }
}

function readWindowsMachineInfo() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const regExe = path.join(systemRoot, 'System32', 'reg.exe');
  const psExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let machineId = '';
  const regOut = run(regExe, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], 4000);
  const m = /MachineGuid\s+REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i.exec(regOut);
  if (m) machineId = m[1].trim();
  const psCommand =
    "$p=Get-CimInstance Win32_ComputerSystemProduct -ErrorAction SilentlyContinue;" +
    "$c=Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue;" +
    "$b=Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue;" +
    "$x=Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue|Select-Object -First 1;" +
    '[pscustomobject]@{Manufacturer=$c.Manufacturer;Model=$c.Model;Serial=$b.SerialNumber;Uuid=$p.UUID;CpuManufacturer=$x.Manufacturer;CpuBrand=$x.Name;Cores=$x.NumberOfLogicalProcessors;PhysicalCores=$x.NumberOfCores}|ConvertTo-Json -Compress';
  const psOut = run(psExe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCommand], 10000).replace(/^\uFEFF/, '').trim();
  let info = {};
  if (psOut) {
    try {
      info = JSON.parse(psOut) || {};
    } catch {}
  }
  return { machineId, info };
}

function collectNetwork() {
  const ifaces = os.networkInterfaces();
  const macs = [];
  let interfaceCount = 0;
  for (const list of Object.values(ifaces)) {
    if (!list || !list.length) continue;
    interfaceCount += 1;
    for (const addr of list) {
      if (!addr || addr.internal) continue;
      const mac = typeof addr.mac === 'string' ? addr.mac.toLowerCase() : '';
      if (/^00(:00){5}$/.test(mac)) continue;
      if (!/^[\da-f]{2}(?::[\da-f]{2}){5}$/i.test(mac)) continue;
      macs.push(mac);
    }
  }
  return { macAddresses: [...new Set(macs)].sort(), interfaceCount };
}

/** Collect a raw machine snapshot from the current host (sync). */
export function collectSnapshot() {
  const cpus = os.cpus() || [];
  let machineId = '';
  let system = { manufacturer: '', model: '', serial: '', uuid: '' };
  let cpu = {
    manufacturer: '',
    brand: cpus[0]?.model || '',
    cores: cpus.length,
    physicalCores: cpus.length,
  };
  let distro = '';
  if (process.platform === 'win32') {
    const win = readWindowsMachineInfo();
    machineId = win.machineId || '';
    system = {
      manufacturer: win.info.Manufacturer || '',
      model: win.info.Model || '',
      serial: win.info.Serial || '',
      uuid: win.info.Uuid || '',
    };
    cpu = {
      manufacturer: win.info.CpuManufacturer || '',
      brand: win.info.CpuBrand || cpus[0]?.model || '',
      cores: safeInt(win.info.Cores) || cpus.length,
      physicalCores: safeInt(win.info.PhysicalCores) || cpus.length,
    };
    distro = `Windows ${os.release()}`;
  } else {
    try {
      if (process.platform === 'linux') machineId = fs.readFileSync('/etc/machine-id', 'utf8').trim();
    } catch {}
    distro = `${os.type()} ${os.release()}`;
  }
  return {
    machineId,
    system,
    cpu,
    os: { platform: process.platform, distro, arch: os.arch(), hostname: os.hostname() },
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      shell: path.basename(process.env.SHELL || process.env.ComSpec || ''),
      cpuCount: cpus.length,
      memoryBucketGiB: memoryBucketGiB(os.totalmem()),
    },
    network: collectNetwork(),
  };
}

let cachedHeader;

/** Cached machine-identity header value for this process. */
export function getMachineIdentityHeader() {
  if (cachedHeader !== undefined) return cachedHeader;
  try {
    cachedHeader = encodeMachineIdentity(buildMachineIdentity(collectSnapshot()));
  } catch {
    cachedHeader = '';
  }
  return cachedHeader;
}

export function clearMachineIdentityCache() {
  cachedHeader = undefined;
}
