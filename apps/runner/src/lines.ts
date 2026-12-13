import { StringDecoder } from 'node:string_decoder';
import { isJsonRpcMessage, type JsonObject } from '@bastion-mcp/sandbox/protocol';

/** Incremental `\n` splitter for server stdout (8.3). Handles split UTF-8 and `\r\n`. */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private overflowed = false;

  constructor(private readonly maxLineChars = 33 * 1024 * 1024) {}

  /** Feeds a chunk and returns the complete lines. An over-long line is cut and reported once. */
  push(chunk: Buffer | string): string[] {
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const lines: string[] = [];
    let nl = this.pending.indexOf('\n');
    while (nl >= 0) {
      const line = this.pending.slice(0, nl).replace(/\r$/, '');
      this.pending = this.pending.slice(nl + 1);
      // The bound applies to the line, wherever the chunks happened to break it.
      if (this.overflowed) this.overflowed = false;
      else lines.push(line.length > this.maxLineChars ? this.cut(line) : line);
      nl = this.pending.indexOf('\n');
    }
    // One character of slack: the `\r` of a `\r\n` that has not fully arrived does not count against the line.
    if (this.overflowed) this.pending = '';
    else if (this.pending.length > this.maxLineChars + 1) {
      lines.push(this.cut(this.pending));
      this.pending = '';
      this.overflowed = true;
    }
    return lines;
  }

  private cut(line: string): string {
    return line.slice(0, Math.min(this.maxLineChars, 8192));
  }

  /** The unterminated tail at end of stream. */
  flush(): string | undefined {
    const rest = this.pending + this.decoder.end();
    this.pending = '';
    if (rest.length === 0 || this.overflowed) return undefined;
    const line = rest.replace(/\r$/, '');
    return line.length > this.maxLineChars ? this.cut(line) : line;
  }
}

export type StdoutLine =
  | { kind: 'message'; message: JsonObject }
  | { kind: 'stderr'; text: string }
  | { kind: 'blank' };

/** JSON-RPC lines are messages; anything else on stdout is treated as stderr (8.3). */
export const classifyStdoutLine = (line: string): StdoutLine => {
  if (line.trim() === '') return { kind: 'blank' };
  try {
    const value: unknown = JSON.parse(line);
    if (isJsonRpcMessage(value)) return { kind: 'message', message: value };
  } catch {
    // not JSON: falls through to stderr
  }
  return { kind: 'stderr', text: line };
};
