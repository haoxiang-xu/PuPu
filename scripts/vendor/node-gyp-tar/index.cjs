// node-gyp's header downloader still expects tar.extract() to be a Node
// Writable. Keep that one API over patched tar 8, before install scripts run.
const tar = require("@pupu/patched-tar");
const { PassThrough, Writable } = require("node:stream");

function extract(options = {}) {
  if (options.file || options.input) return tar.extract(options);
  const input = new PassThrough();
  input.on("error", () => {}); // the iterator/completion carries this failure
  const completion = tar.extract({ ...options, input: input.iterator({ destroyOnReturn: false }) });
  const destination = new Writable({
    write(chunk, encoding, callback) {
      input.write(chunk, encoding, callback);
    },
    final(callback) {
      input.end();
      completion.then(() => callback(), callback);
    },
    destroy(error, callback) {
      input.destroy(error);
      // node-gyp removes the staging directory after pipeline settles. Wait
      // for tar's outstanding writes/reader cleanup before allowing that.
      completion.then(() => callback(error), () => callback(error));
    },
  });
  // Tar can finish at its zero blocks before the HTTP body ends. Keep draining
  // so node-gyp's upstream ShaSum still hashes every byte of the response.
  completion.then(() => input.resume(), (error) => destination.destroy(error));
  return destination;
}

module.exports = { ...tar, extract, x: extract };
