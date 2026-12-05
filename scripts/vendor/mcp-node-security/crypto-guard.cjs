"use strict";

// The retained Node release embeds OpenSSL 3.5.9. Keep the affected optional
// GCM-SIV and Suite B interfaces unavailable in managed MCP processes until
// the retained runtime is updated. Ordinary AES-GCM and TLS stay available.
const crypto = require("node:crypto");
const tls = require("node:tls");
const { syncBuiltinESMExports } = require("node:module");

const POLICY = "pupu-node-restricted-crypto-v1";
const originalGetCipherInfo = crypto.getCipherInfo;
const blockedInfo = (info) => /-gcm-siv$/i.test(info?.name || "");

function unsupported(feature) {
  const error = new Error(feature + " is unavailable in this managed MCP runtime pending its upstream security fix");
  error.code = "ERR_PUPU_UNSAFE_CRYPTO";
  return error;
}

function checkCipher(algorithm) {
  // Preserve the native argument validation for non-string constructor input.
  // The native lookup also canonicalizes case, aliases and C-string names.
  if (typeof algorithm === "string" && blockedInfo(originalGetCipherInfo(algorithm))) {
    throw unsupported("AES-GCM-SIV");
  }
}

for (const name of ["Cipheriv", "Decipheriv", "createCipheriv", "createDecipheriv"]) {
  const original = crypto[name];
  if (typeof original !== "function") throw new Error("Unsupported managed Node crypto API: " + name);
  const guarded = new Proxy(original, {
    apply(target, receiver, args) {
      checkCipher(args[0]);
      return Reflect.apply(target, receiver, args);
    },
    construct(target, args, newTarget) {
      checkCipher(args[0]);
      return Reflect.construct(target, args, newTarget);
    },
  });
  // Do not leave a public constructor alias pointing at an unguarded target.
  const prototype = original.prototype;
  if (prototype && Object.hasOwn(prototype, "constructor") && prototype.constructor === original) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "constructor");
    Object.defineProperty(prototype, "constructor", { ...descriptor, value: guarded });
  }
  crypto[name] = guarded;
}

const originalGetCiphers = crypto.getCiphers;
crypto.getCiphers = function getCiphers(...args) {
  return Reflect.apply(originalGetCiphers, this, args).filter((name) =>
    !blockedInfo(originalGetCipherInfo(name)));
};
crypto.getCipherInfo = function getCipherInfo(...args) {
  const info = Reflect.apply(originalGetCipherInfo, this, args);
  return blockedInfo(info) ? undefined : info;
};

// HTTPS/http2/TLS internals retain their own createSecureContext bindings.
// Their shared native context method is the common enforcement point.
const contextPrototype = Object.getPrototypeOf(tls.createSecureContext().context);
const originalSetCiphers = contextPrototype.setCiphers;
if (typeof originalSetCiphers !== "function") throw new Error("Unsupported managed Node TLS context");
const descriptor = Object.getOwnPropertyDescriptor(contextPrototype, "setCiphers");
Object.defineProperty(contextPrototype, "setCiphers", {
  ...descriptor,
  value: new Proxy(originalSetCiphers, {
    apply(target, receiver, args) {
      if (typeof args[0] === "string" && /^\s*SUITEB/i.test(args[0])) {
        throw unsupported("Suite B TLS cipher configuration");
      }
      return Reflect.apply(target, receiver, args);
    },
  }),
});

// Keep ESM named crypto imports consistent with the CommonJS/default object.
syncBuiltinESMExports();

function nodeOptions(existing = "") {
  const prefix = "--require " + JSON.stringify(__filename);
  const value = String(existing || "").trim();
  if (value === prefix || (value.startsWith(prefix) && /^\s/.test(value.slice(prefix.length)))) return value;
  return prefix + (value ? " " + value : "");
}

module.exports = { policy: POLICY, nodeOptions };
