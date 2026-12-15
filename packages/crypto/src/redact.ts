const MASK = '[redacted]';

const sensitiveName =
  /^(.*[_-])?(password|passphrase|secret|token|authorization|cookie|set-cookie|api-?key|private-?key|master-?key|arl|sp_?dc)$/i;
const camelSensitive =
  /(Password|Secret|Token|ApiKey|PrivateKey|MasterKey|Cookie|Arl|SpDc|DecryptionKey)$/;

const patterns: [RegExp, string][] = [
  // Google refresh and access tokens, Discord webhooks, our own API keys and agent tokens, and JWTs.
  [/\b1\/\/[\w-]{20,}/g, MASK],
  [/\bya29\.[\w.-]+/g, MASK],
  [/(\/api(?:\/v\d+)?\/webhooks\/\d+\/)[\w-]+/g, `$1${MASK}`],
  [/\blm[ke]_[\w-]+/g, MASK],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, MASK],
  [/(\/youtube\/oauth\/(?:vr\/)?)[^\s/?#"]+/g, `$1${MASK}`],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${MASK}`],
  // Credentials in URLs.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, `$1${MASK}@`],
  // key=value, key: value and "key":"value".
  [
    /(["']?\b[\w-]*(?:password|passphrase|secret|token|authorization|api[_-]?key|cookie)["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&}]+)/gi,
    `$1${MASK}`,
  ],
];

const isSensitiveName = (name: string) => sensitiveName.test(name) || camelSensitive.test(name);

/** Removes known credential formats and any registered secret values from text and log objects. */
export class Redactor {
  readonly #values = new Set<string>();

  /** Values shorter than 6 characters are skipped, because they would mask ordinary words. */
  register(value: string): void {
    if (value.length >= 6) this.#values.add(value);
  }

  text(input: string): string {
    let output = input;
    for (const value of this.#values) output = output.replaceAll(value, MASK);
    for (const [pattern, replacement] of patterns) output = output.replace(pattern, replacement);
    return output;
  }

  /** Returns a cleaned copy. Handles cycles and errors. */
  value(input: unknown, seen = new WeakSet()): unknown {
    if (typeof input === 'string') return this.text(input);
    if (typeof input !== 'object' || input === null) return input;
    if (seen.has(input)) return '[circular]';
    seen.add(input);
    if (input instanceof Error) {
      return {
        type: input.name,
        message: this.text(input.message),
        stack: this.text(input.stack ?? ''),
        ...('code' in input ? { code: this.value(input.code, seen) } : {}),
        ...(input.cause === undefined ? {} : { cause: this.value(input.cause, seen) }),
      };
    }
    if (Array.isArray(input)) return input.map((item) => this.value(item, seen));
    return Object.fromEntries(
      Object.entries(input).map(([name, item]) => [
        name,
        isSensitiveName(name) && item !== null && typeof item !== 'boolean'
          ? MASK
          : this.value(item, seen),
      ]),
    );
  }
}

/** Enough to recognise a credential without revealing it. */
export const maskHint = (value: string): string =>
  value.length >= 16 ? `••••${value.slice(-4)}` : '••••';
