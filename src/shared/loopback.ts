/** Whether a hostname, as `URL` parses it, names the loopback of the computer that reads it. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "[::1]") return true;
  const octets = host.split(".");
  if (octets.length !== 4 || !octets.every((part) => /^\d{1,3}$/.test(part))) return false;
  return octets[0] === "127" && octets.every((part) => Number(part) <= 255);
}
