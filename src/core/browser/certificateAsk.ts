/**
 * How a browser's connection guard hears that Google Chrome or Microsoft
 * Edge asks which client certificate to use (docs/task-browser.md, "Installed
 * browser engines"). Their protocol names no event for it, and the page
 * answers nothing while the question is up. Asked for a certificate, the
 * browser drops the connection right after the server's answer to its hello,
 * and opens a new one only once the question is settled: within milliseconds
 * when the computer holds no certificate the site takes, and otherwise when
 * someone answers. So a connection dropped there, with none to the same place
 * after it, is the question waiting.
 */

/** A host as a `CONNECT` names it, an IPv6 address without brackets, and its port. */
export type CertificateAsker = { host: string; port: number };

/** TLS record types, which even an encrypted connection sends readable (RFC 8446, section 5.1). */
const CHANGE_CIPHER_SPEC = 20;
const HANDSHAKE = 22;
const APPLICATION_DATA = 23;
const CLIENT_HELLO = 1;
const RECORD_HEADER_BYTES = 5;
/** A message's type and length, which follow its record's header. */
const MESSAGE_HEADER_BYTES = 4;

/** One side's records, whose bytes a pipe cuts anywhere: each one's type, length and first bytes. */
class Records {
  private readonly head: number[] = [];
  /** Bytes of the current record still to pass. */
  private left = 0;
  tls = true;

  constructor(
    private readonly peek: number,
    private readonly each: (type: number, length: number, message: readonly number[]) => void,
  ) {}

  /** Whether no record's header is still arriving. */
  get between(): boolean {
    return this.head.length === 0;
  }

  read(chunk: Uint8Array): void {
    let at = 0;
    while (this.tls && at < chunk.length) {
      if (this.left > 0) {
        const passed = Math.min(this.left, chunk.length - at);
        this.left -= passed;
        at += passed;
        continue;
      }
      this.head.push(chunk[at] as number);
      at += 1;
      this.readHead();
    }
  }

  private readHead(): void {
    if (this.head.length < RECORD_HEADER_BYTES) return;
    const [type, , , high, low] = this.head as [number, number, number, number, number];
    if (type < CHANGE_CIPHER_SPEC || type > APPLICATION_DATA) {
      this.tls = false;
      return;
    }
    const length = high * 256 + low;
    if (this.head.length < RECORD_HEADER_BYTES + Math.min(this.peek, length)) return;
    const message = this.head.slice(RECORD_HEADER_BYTES);
    this.left = length - message.length;
    this.head.length = 0;
    this.each(type, length, message);
  }
}

/**
 * Reads one connection's record headers, never what it carries, and says
 * whether its browser would leave it as one asked for a certificate: its last
 * record is a hello and the server answered that with a handshake. A hello
 * sent after the page's request, as a TLS 1.2 server that asks for a
 * certificate for one address has it do, is encrypted: it is a handshake
 * record right after application data, which no other message is.
 */
export class HelloWatch {
  private last: number | undefined;
  private hello = false;
  private answer: number | undefined;
  private readonly browser = new Records(MESSAGE_HEADER_BYTES, (type, length, message) => {
    this.hello =
      type === HANDSHAKE &&
      (this.last === APPLICATION_DATA ||
        (message.length === MESSAGE_HEADER_BYTES && isHello(message, length)));
    this.answer = undefined;
    this.last = type;
  });
  // A server that asks for a second hello follows that with a change of
  // cipher, which can arrive after the hello it asked for and answers nothing.
  private readonly server = new Records(0, (type) => {
    if (this.hello && type !== CHANGE_CIPHER_SPEC) this.answer ??= type;
  });

  sent(chunk: Uint8Array): void {
    this.browser.read(chunk);
  }

  answered(chunk: Uint8Array): void {
    this.server.read(chunk);
  }

  /** Whether a browser that ends the connection now was asked for a certificate. */
  get asked(): boolean {
    return this.browser.tls && this.hello && this.answer === HANDSHAKE && this.browser.between;
  }
}

/** An encrypted record can begin with any byte, so the message's own length must fit the record's too. */
function isHello(message: readonly number[], recordLength: number): boolean {
  const [type, high, middle, low] = message as [number, number, number, number];
  return type === CLIENT_HELLO && high * 65_536 + middle * 256 + low === recordLength - 4;
}

/**
 * How long the browser may take to look through the computer's certificates
 * before a dropped connection counts as its question. It took about 10
 * milliseconds; a smart card's reader is slower. Too short would refuse a
 * site that only offers to take a certificate.
 */
export const CERTIFICATE_LOOK_MS = 2_000;

/** The places a connection was dropped at its hello, until the browser connects there again. */
export class CertificateAsks {
  private readonly waiting = new Map<string, NodeJS.Timeout>();

  constructor(private readonly onAsked: (asker: CertificateAsker) => void) {}

  connecting({ host, port }: CertificateAsker): void {
    const key = `${host}:${port}`;
    clearTimeout(this.waiting.get(key));
    this.waiting.delete(key);
  }

  dropped(asker: CertificateAsker): void {
    this.connecting(asker);
    const key = `${asker.host}:${asker.port}`;
    const timer = setTimeout(() => {
      this.waiting.delete(key);
      this.onAsked(asker);
    }, CERTIFICATE_LOOK_MS);
    timer.unref?.();
    this.waiting.set(key, timer);
  }

  close(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }
}
