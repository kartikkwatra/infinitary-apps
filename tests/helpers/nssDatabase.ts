import type { KeyObject, X509Certificate } from "node:crypto";
import koffi from "koffi";

const SEC_SUCCESS = 0;
/** certt.h: CERTDB_VALID_CA with CERTDB_TRUSTED_CA and CERTDB_TRUSTED_CLIENT_CA. */
const TRUSTED_FOR_SITES_AND_CLIENTS = 0x08 | 0x10 | 0x80;
/** keythi.h: KU_ALL with KU_ENCIPHER_ONLY, every use a key can have. */
const EVERY_KEY_USE = 0xff;

const SecItem = koffi.struct({ type: "int", data: "void *", len: "uint" });
const Trust = koffi.struct({ ssl: "uint", email: "uint", objectSigning: "uint" });

/**
 * Makes the certificate database Chromium on Linux reads, in `folder`: it
 * trusts `authority` and holds `client` with its key, under no password.
 * NSS makes it, the library Chrome and Electron on Linux load themselves, so
 * no tool is needed and no key is committed. A database another version made
 * can keep its trust in a form this computer's NSS does not read, and Chromium
 * would then refuse the site's own certificate before any question.
 */
export function makeNssDatabase(
  folder: string,
  holds: { authority: X509Certificate; client: X509Certificate; clientKey: KeyObject },
  library = "libnss3.so",
): void {
  const nss = koffi.load(library);
  const itemPointer = koffi.pointer(SecItem);
  const initialize = nss.func("NSS_Initialize", "int", ["str", "str", "str", "str", "uint32"]);
  const shutdown = nss.func("NSS_Shutdown", "int", []);
  const lastError = nss.func("PORT_GetError", "int", []);
  const keySlot = nss.func("PK11_GetInternalKeySlot", "void *", []);
  const freeSlot = nss.func("PK11_FreeSlot", "void", ["void *"]);
  const initPin = nss.func("PK11_InitPin", "int", ["void *", "str", "str"]);
  const newCertificate = nss.func("CERT_NewTempCertificate", "void *", [
    "void *",
    itemPointer,
    "str",
    "int",
    "int",
  ]);
  const freeCertificate = nss.func("CERT_DestroyCertificate", "void", ["void *"]);
  const importCertificate = nss.func("PK11_ImportCert", "int", [
    "void *",
    "void *",
    "ulong",
    "str",
    "int",
  ]);
  const defaultDatabase = nss.func("CERT_GetDefaultCertDB", "void *", []);
  const changeTrust = nss.func("CERT_ChangeCertTrust", "int", [
    "void *",
    "void *",
    koffi.pointer(Trust),
  ]);
  const importKey = nss.func("PK11_ImportDERPrivateKeyInfoAndReturnKey", "int", [
    "void *",
    itemPointer,
    itemPointer,
    itemPointer,
    "int",
    "int",
    "uint",
    koffi.out(koffi.pointer("void *")),
    "void *",
  ]);
  const freeKey = nss.func("SECKEY_DestroyPrivateKey", "void", ["void *"]);

  const done = (call: string, ok: boolean) => {
    if (!ok) throw new Error(`NSS ${call} failed with ${lastError()}`);
  };
  const item = (bytes: Buffer) => ({ type: 0, data: bytes, len: bytes.length });

  done("NSS_Initialize", initialize(`sql:${folder}`, "", "", "", 0) === SEC_SUCCESS);
  try {
    const slot = keySlot();
    done("PK11_GetInternalKeySlot", slot !== null);
    try {
      done("PK11_InitPin", initPin(slot, null, "") === SEC_SUCCESS);
      const keep = (nickname: string, { raw }: X509Certificate, trust?: number) => {
        const certificate = newCertificate(defaultDatabase(), item(raw), null, 0, 1);
        done("CERT_NewTempCertificate", certificate !== null);
        try {
          done(
            "PK11_ImportCert",
            importCertificate(slot, certificate, 0, nickname, 0) === SEC_SUCCESS,
          );
          if (trust !== undefined)
            done(
              "CERT_ChangeCertTrust",
              changeTrust(defaultDatabase(), certificate, {
                ssl: trust,
                email: 0,
                objectSigning: 0,
              }) === SEC_SUCCESS,
            );
        } finally {
          freeCertificate(certificate);
        }
      };
      keep("authority", holds.authority, TRUSTED_FOR_SITES_AND_CLIENTS);
      // NSS pairs a key with its certificate by the modulus given beside the key.
      const { n } = holds.client.publicKey.export({ format: "jwk" });
      if (!n) throw new Error("The client certificate's key is not RSA");
      const key: [unknown] = [null];
      done(
        "PK11_ImportDERPrivateKeyInfoAndReturnKey",
        importKey(
          slot,
          item(holds.clientKey.export({ type: "pkcs8", format: "der" })),
          item(Buffer.from("client")),
          item(Buffer.from(n, "base64url")),
          1,
          1,
          EVERY_KEY_USE,
          key,
          null,
        ) === SEC_SUCCESS,
      );
      freeKey(key[0]);
      keep("client", holds.client);
    } finally {
      freeSlot(slot);
    }
  } finally {
    shutdown();
  }
}
