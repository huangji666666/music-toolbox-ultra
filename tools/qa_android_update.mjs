import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  apk: { type: 'string' }, previous: { type: 'string' }, changelog: { type: 'string' }
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const build = join(root, 'android', 'build', 'qa');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk) throw new Error('请设置 ANDROID_HOME。');
const java = tool => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', tool) : tool;
const src = join(root, 'android/src/main/java/com/huangji/musictoolboxultra');
const api = join(sdk, 'platforms', 'android-37.0', 'android.jar');
await mkdir(build, { recursive: true });
const out = await mkdtemp(join(build, 'updates-'));
try {
  const compiled = ['UpdateTransport', 'UpdateProvider', 'UpdateBridge', 'UpdateRelease', 'LocalSite'];
  execFileSync(java('javac'), ['-encoding', 'UTF-8', '-classpath', api, '-d', out,
    ...compiled.map(name => join(src, name + '.java')), join(root, 'tools/android_update_transport.java')], { stdio: 'inherit' });
  execFileSync(java('java'), ['-cp', out, 'com.huangji.musictoolboxultra.UpdateTransportQa', out], { stdio: 'inherit' });
  if (values.apk) {
    const args = [join(root, 'tools/build_android_update.mjs'), '--apk', resolve(values.apk), '--out', out];
    if (values.previous) args.push('--previous', resolve(values.previous));
    if (values.changelog) args.push('--changelog', resolve(values.changelog));
    const result = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
    const info = JSON.parse(await readFile(result.manifest, 'utf8'));
    assert.equal(info.versionCode, info.history[0].versionCode);
    assert.equal(info.version, info.history[0].version);
    assert.equal(info.apk.bytes, (await stat(values.apk)).size);
    assert.match(info.apk.sha256, /^[\da-f]{64}$/);
    assert.match(info.signerSha256, /^[\da-f]{64}$/);
    assert.match(info.apk.url, /^https:\/\/github\.com\/huangji666666\/music-toolbox-ultra\/releases\/download\/v/);
    const previous = values.previous ? JSON.parse(await readFile(values.previous, 'utf8')).history : [];
    assert.deepEqual(info.history.slice(1), previous);
    console.log('Verified v' + info.version + ': ' + info.history.length + ' Android release(s).');
  }
} finally {
  await rm(out, { recursive: true, force: true });
}
