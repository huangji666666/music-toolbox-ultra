import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const app = 'com.huangji.musictoolboxultra';
const repository = 'https://github.com/huangji666666/music-toolbox-ultra/releases/download/';
const tagPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*$/;
const { values } = parseArgs({ options: {
  apk: { type: 'string' }, out: { type: 'string' }, tag: { type: 'string' },
  channel: { type: 'string', default: 'stable' }, previous: { type: 'string' },
  changelog: { type: 'string', default: join(root, 'CHANGELOG.md') },
  date: { type: 'string' }
} });
const { channel } = values;
if (!values.apk || !['stable', 'beta'].includes(channel)) {
  throw new Error('用法：node tools/build_android_update.mjs --apk 已签名.apk [--out 目录] [--previous 前版.json] [--channel stable|beta]');
}
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk) throw new Error('请设置 ANDROID_HOME，使用 Android SDK Build Tools 37.0.0。');
const tools = join(sdk, 'build-tools', '37.0.0');
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
const apk = resolve(values.apk);
const { size: bytes } = await stat(apk);
if (!bytes || bytes >= 2 ** 31) throw new Error('APK 必须小于 GitHub Releases 的 2 GiB 单附件上限。');
const badging = execFileSync(join(tools, 'aapt2'), ['dump', 'badging', apk], { encoding: 'utf8' });
const [, packageName, code, version] = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m) || [];
const versionCode = Number(code);
const minSdk = Number(badging.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m)?.[1]);
if (packageName !== app || !version || !versionPattern.test(version) || version.length > 55 ||
    !Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2100000000 ||
    !minSdk || /^application-debuggable/m.test(badging)) {
  throw new Error('安装包不属于音乐工具箱 Ultra、可调试或缺少合法版本信息。');
}

const signatures = execFileSync(java, ['-jar', join(tools, 'lib', 'apksigner.jar'),
  'verify', '--print-certs', apk], { encoding: 'utf8' });
const certificates = new Set(Array.from(signatures.matchAll(/certificate SHA-256 digest:\s*([a-fA-F0-9]{64})/g),
  m => m[1].toLowerCase()));
if (certificates.size !== 1) throw new Error('需要且仅支持一个有效的安卓签名证书。');
const [signerSha256] = certificates;

const tag = values.tag || (channel === 'stable' ? 'v' + version : 'android-v' + version + '-beta.' + code);
if (!tagPattern.test(tag) || tag === 'android-beta' || tag === 'latest') {
  throw new Error('需指定此版本独有的 GitHub Release 标签。');
}
const log = await readFile(values.changelog, 'utf8');
const section = log.split(/^## +/m).slice(1).find(s => s.split(/\r?\n/, 1)[0].trim().split(/\s+/).at(-1) === version);
const notes = section?.split(/\r?\n/).filter(s => s.startsWith('- ')).map(s => s.slice(2).trim()).filter(Boolean);
if (!notes?.length) throw new Error('未找到 APK v' + version + ' 的更新内容，请先生成对应的更新日志。');

const date = values.date || new Date().toISOString().slice(0, 10);
const history = [{ version, versionCode, date, notes }];
if (values.previous) {
  const previous = JSON.parse(await readFile(values.previous, 'utf8'));
  if (previous.schema !== 1 || previous.packageName !== app || previous.channel !== channel ||
      previous.signerSha256 !== signerSha256 || previous.versionCode !== previous.history?.[0]?.versionCode ||
      previous.version !== previous.history?.[0]?.version || !previous.versionCode) {
    throw new Error('前版安装包渠道、签名或历史记录不匹配。');
  }
  history.push(...previous.history);
}
for (const [i, entry] of history.entries()) {
  if (!versionPattern.test(entry.version) || entry.version.length > 55 ||
      !Number.isInteger(entry.versionCode) || entry.versionCode < 1 ||
      (i && entry.versionCode >= history[i - 1].versionCode) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || new Date(entry.date).toISOString().slice(0, 10) !== entry.date ||
      !Array.isArray(entry.notes) || !entry.notes.length || entry.notes.length > 150 ||
      entry.notes.some(n => typeof n !== 'string' || !n.trim() || n.length > 2000)) {
    throw new Error('安卓版本码必须递增，每版需提供日期及有效发布日志。');
  }
}

const file = 'Music-Toolbox-Ultra-v' + version + '.apk';
const out = resolve(values.out || join(root, 'android', 'build', 'distributions', channel));
await mkdir(out, { recursive: true });
const packaged = join(out, file);
if (apk !== packaged) await copyFile(apk, packaged);
const digest = createHash('sha256');
for await (const chunk of createReadStream(packaged)) digest.update(chunk);
const metadata = {
  schema: 1, packageName, channel, version, versionCode, minSdk, signerSha256,
  apk: { url: repository + tag + '/' + file, bytes, sha256: digest.digest('hex') },
  history
};
const contents = JSON.stringify(metadata, null, 2) + '\n';
if (Buffer.byteLength(contents) > 512 * 1024) throw new Error('更新清单超过 512 KiB，请压缩过长的历史说明。');
const target = join(out, 'android-update.json');
await writeFile(target + '.tmp', contents, 'utf8');
await rename(target + '.tmp', target);
console.log(JSON.stringify({ channel, version, versionCode, tag, bytes, releases: history.length,
  artifact: packaged, manifest: target }, null, 2));
