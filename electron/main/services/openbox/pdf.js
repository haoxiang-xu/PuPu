const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const fail = () => new Error('OPENBOX_MEDIA_UNAVAILABLE');

// The caller supplies a packaged, digest-pinned helper, never a renderer path.
async function invokeHelper({ binary, sha256, data, tmpRoot = os.tmpdir(), spawnProcess = spawn, verifyCode = spawnSync }, args = []) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !path.isAbsolute(binary)
    || !/^[0-9a-f]{64}$/.test(sha256) || !Buffer.isBuffer(data) || !data.length || data.length > 8 * 1024 * 1024) throw fail();
  const limit = 64 * 1024 * 1024;
  let fd, snapshot;
  try {
    const before = fs.lstatSync(binary);
    if (!before.isFile() || before.isSymbolicLink()) throw fail();
    fd = fs.openSync(binary, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > limit) throw fail();
    const bytes = Buffer.alloc(stat.size + 1); let length = 0, count;
    while (length < bytes.length && (count = fs.readSync(fd, bytes, length, bytes.length - length, null)) > 0) length += count;
    if (length !== stat.size) throw fail();
    snapshot = bytes.subarray(0, length);
    if (crypto.createHash('sha256').update(snapshot).digest('hex') !== sha256) throw fail();
  } catch (_) { throw fail(); }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { throw fail(); } } }
  let home;
  try {
    home = fs.mkdtempSync(path.join(tmpRoot, 'openbox-pdf-'));
    fs.chmodSync(home, 0o700);
    const privateBinary = path.join(home, 'helper');
    fs.writeFileSync(privateBinary, snapshot, { flag:'wx', mode:0o700 });
    fs.chmodSync(privateBinary, 0o700);
    if (verifyCode('/usr/bin/codesign', ['--verify', '--strict', privateBinary], { timeout: 5000, stdio: 'ignore' }).status !== 0) throw fail();
    const result = await new Promise((resolve, reject) => {
      const child = spawnProcess(privateBinary, args, { cwd:home, env:{ HOME:home, CFFIXED_USER_HOME:home, TMPDIR:home, PATH:'/usr/bin:/bin', LANG:'C' }, stdio:['pipe','pipe','ignore'] });
      const chunks = []; let size = 0; let done = false;
      const stop = error => { if (done) return; done = true; clearTimeout(timer); try { child.kill('SIGKILL'); } catch (_) {} reject(error); };
      const timer = setTimeout(() => stop(fail()), 15000);
      child.on('error', () => stop(fail()));
      child.stdout.on('data', chunk => { size += chunk.length; if (size > 12 * 1024 * 1024) return stop(fail()); chunks.push(chunk); });
      child.stdin.on('error', () => stop(fail()));
      child.on('close', code => { if (done) return; done = true; clearTimeout(timer); if (code !== 0) reject(fail()); else resolve(Buffer.concat(chunks)); });
      child.stdin.end(data);
    });
    let value; try { value = JSON.parse(result.toString('utf8')); } catch (_) { throw fail(); }
    return value;
  } finally { if (home) fs.rmSync(home, { recursive:true, force:true }); }
}
async function renderPdfPages(options) {
    const value = await invokeHelper(options);
    if (!value || Object.keys(value).sort().join(',') !== 'pages,schema' || value.schema !== 'openbox.pdf.pages.v1'
      || !Array.isArray(value.pages) || !value.pages.length || value.pages.length > 12) throw fail();
    let total = 0;
    return value.pages.map((page, index) => {
      if (!page || Object.keys(page).sort().join(',') !== 'data,height,index,mime,width' || page.index !== index || page.mime !== 'image/png'
        || !Number.isSafeInteger(page.width) || !Number.isSafeInteger(page.height) || page.width < 1 || page.height < 1 || page.width * page.height > 4000000
        || typeof page.data !== 'string' || page.data.length > 5592408 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(page.data)) throw fail();
      const bytes = Buffer.from(page.data,'base64'); total += bytes.length;
      if (bytes.length < 24 || bytes.length > 4 * 1024 * 1024 || total > 8 * 1024 * 1024 || bytes.toString('base64') !== page.data || !bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) || bytes.toString('ascii',12,16) !== 'IHDR' || bytes.readUInt32BE(16) !== page.width || bytes.readUInt32BE(20) !== page.height) throw fail();
      return bytes;
    });
}
async function validateImage(options, mime) {
  const value = await invokeHelper(options, ['--image']);
  if (!value || Object.keys(value).sort().join(',') !== 'height,mime,schema,width' || value.schema !== 'openbox.image.valid.v1'
    || value.mime !== mime || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height)
    || value.width < 1 || value.height < 1 || value.width * value.height > 4000000) throw fail();
}
module.exports = { renderPdfPages, validateImage };
