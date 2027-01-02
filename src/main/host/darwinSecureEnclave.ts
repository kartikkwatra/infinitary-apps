import koffi from "koffi";
import { hostPlatform } from "../../core/platform";

/**
 * Bytes sealed to this Mac's Secure Enclave (docs/secrets.md, "Remote
 * decisions"): each seal makes a P-256 key in the Enclave and encrypts to it.
 * Opening needs that Enclave and the person's Touch ID or password, and never
 * which build of the app asks, so what is sealed outlives every update.
 *
 * The Enclave key is not permanent: a permanent one lives in the data
 * protection keychain, whose entitlement only a build with a certificate from
 * Apple can hold. Its `handle` is kept instead, which no other Mac can use.
 */
export type Sealed = { handle: Buffer; sealed: Buffer };

export type SecureEnclaveApi = {
  /** Undefined where this Mac has no Secure Enclave or it refused. Asks the person nothing. */
  seal(bytes: Buffer): Promise<Sealed | undefined>;
  /** `context` is an LAContext the person just confirmed. Undefined where the Enclave cannot open it. */
  open(kept: Sealed, context: unknown): Promise<Buffer | undefined>;
};

/** kSecAccessControlUserPresence | kSecAccessControlPrivateKeyUsage */
const PERSON_CONFIRMS_EACH_USE = 2 ** 0 + 2 ** 30;
/** kCFNumberSInt32Type */
const SINT32 = 3;

let binding: SecureEnclaveApi | undefined;

/** Undefined off macOS, or where the frameworks cannot load. */
export function loadSecureEnclave(): SecureEnclaveApi | undefined {
  if (hostPlatform() !== "darwin") return undefined;
  try {
    binding ??= bindSecureEnclave();
    return binding;
  } catch {
    return undefined;
  }
}

function bindSecureEnclave(): SecureEnclaveApi {
  const security = koffi.load("/System/Library/Frameworks/Security.framework/Security");
  const core = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  const errorOut = koffi.out(koffi.pointer("void *"));
  const release = core.func("CFRelease", "void", ["void *"]);
  const newDictionary = core.func("CFDictionaryCreateMutable", "void *", [
    "void *",
    "long",
    "void *",
    "void *",
  ]);
  const set = core.func("CFDictionarySetValue", "void", ["void *", "void *", "void *"]);
  const get = core.func("CFDictionaryGetValue", "void *", ["void *", "void *"]);
  const newNumber = core.func("CFNumberCreate", "void *", ["void *", "int", "int32 *"]);
  const newData = core.func("CFDataCreate", "void *", ["void *", "uint8 *", "long"]);
  const dataLength = core.func("CFDataGetLength", "long", ["void *"]);
  const dataBytes = core.func("CFDataGetBytePtr", "void *", ["void *"]);
  const newAccess = security.func("SecAccessControlCreateWithFlags", "void *", [
    "void *",
    "void *",
    "ulong",
    errorOut,
  ]);
  const randomKey = security.func("SecKeyCreateRandomKey", "void *", ["void *", errorOut]);
  const keyWithData = security.func("SecKeyCreateWithData", "void *", [
    "void *",
    "void *",
    errorOut,
  ]);
  const publicKey = security.func("SecKeyCopyPublicKey", "void *", ["void *"]);
  const attributesOf = security.func("SecKeyCopyAttributes", "void *", ["void *"]);
  const encrypt = security.func("SecKeyCreateEncryptedData", "void *", [
    "void *",
    "void *",
    "void *",
    errorOut,
  ]);
  const decrypt = security.func("SecKeyCreateDecryptedData", "void *", [
    "void *",
    "void *",
    "void *",
    errorOut,
  ]);
  const constant = (name: string, library = security) => {
    const value = koffi.decode(library.symbol(name), "void *");
    if (value == null) throw new Error(`Security has no ${name}`);
    return value;
  };
  const keyCallbacks = core.symbol("kCFTypeDictionaryKeyCallBacks");
  const valueCallbacks = core.symbol("kCFTypeDictionaryValueCallBacks");
  const no = constant("kCFBooleanFalse", core);
  const k = {
    type: constant("kSecAttrKeyType"),
    p256: constant("kSecAttrKeyTypeECSECPrimeRandom"),
    size: constant("kSecAttrKeySizeInBits"),
    class: constant("kSecAttrKeyClass"),
    private: constant("kSecAttrKeyClassPrivate"),
    token: constant("kSecAttrTokenID"),
    enclave: constant("kSecAttrTokenIDSecureEnclave"),
    // Not in Apple's headers; its Security source exports it, and a key's attributes always carry it.
    handle: constant("kSecAttrTokenOID"),
    privateAttributes: constant("kSecPrivateKeyAttrs"),
    permanent: constant("kSecAttrIsPermanent"),
    access: constant("kSecAttrAccessControl"),
    context: constant("kSecUseAuthenticationContext"),
    whenUnlockedHere: constant("kSecAttrAccessibleWhenUnlockedThisDeviceOnly"),
    ecies: constant("kSecKeyAlgorithmECIESEncryptionCofactorVariableIVX963SHA256AESGCM"),
  };

  /** Runs `work`, then releases everything it took with `own`, whichever way it ended. */
  const owning = async <T>(work: (own: (made: unknown) => unknown) => Promise<T>) => {
    const made: unknown[] = [];
    try {
      return await work((one) => {
        if (one == null) throw new Error("Security answered nothing");
        made.push(one);
        return one;
      });
    } catch {
      return undefined;
    } finally {
      for (const one of made.reverse()) release(one);
    }
  };
  /** The Enclave answers on a worker thread: it can take a while, or wait on a system prompt. */
  const offThread = (
    call: ReturnType<typeof security.func>,
    own: (made: unknown) => unknown,
    ...args: unknown[]
  ) =>
    new Promise<unknown>((resolve, reject) => {
      const error: [unknown] = [null];
      call.async(...args, error, (failed: unknown, answer: unknown) => {
        if (error[0] != null) release(error[0]);
        try {
          if (failed) throw failed;
          resolve(own(answer));
        } catch (reason) {
          reject(reason);
        }
      });
    });
  const dictionary = (own: (made: unknown) => unknown, entries: [unknown, unknown][]) => {
    const made = own(newDictionary(null, 0, keyCallbacks, valueCallbacks));
    for (const [key, value] of entries) set(made, key, value);
    return made;
  };
  const data = (bytes: Buffer) => newData(null, bytes, bytes.length);
  const copied = (from: unknown) => {
    const length = Number(dataLength(from));
    return Buffer.from(
      koffi.decode(dataBytes(from), koffi.array("uint8", length)) as number[] | Uint8Array,
    );
  };

  return {
    seal: (bytes) =>
      owning(async (own) => {
        const access = own(newAccess(null, k.whenUnlockedHere, PERSON_CONFIRMS_EACH_USE, [null]));
        const key = await offThread(
          randomKey,
          own,
          dictionary(own, [
            [k.type, k.p256],
            [k.size, own(newNumber(null, SINT32, [256]))],
            [k.token, k.enclave],
            [
              k.privateAttributes,
              dictionary(own, [
                [k.permanent, no],
                [k.access, access],
              ]),
            ],
          ]),
        );
        const handle = get(own(attributesOf(key)), k.handle);
        if (handle == null) return undefined;
        const sealed = own(encrypt(own(publicKey(key)), k.ecies, own(data(bytes)), [null]));
        return { handle: copied(handle), sealed: copied(sealed) };
      }),
    open: ({ handle, sealed }, context) =>
      owning(async (own) => {
        // The handle goes as an attribute beside empty key data: given as the
        // data itself, the Enclave makes a new key and says nothing.
        const key = await offThread(
          keyWithData,
          own,
          own(data(Buffer.alloc(0))),
          dictionary(own, [
            [k.type, k.p256],
            [k.class, k.private],
            [k.token, k.enclave],
            [k.handle, own(data(handle))],
            [k.context, context],
          ]),
        );
        return copied(await offThread(decrypt, own, key, k.ecies, own(data(sealed))));
      }),
  };
}
