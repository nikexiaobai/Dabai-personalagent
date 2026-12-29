// 命令的标准输出和错误输出共用同一个字节上限。
export const OUTPUT_LIMIT = 16 * 1024;

export class ToolOutput {
  private readonly buffer = Buffer.alloc(OUTPUT_LIMIT + 1);
  private length = 0;

  append(chunk: Buffer): boolean {
    this.length += chunk.copy(this.buffer, this.length);
    return this.length > OUTPUT_LIMIT;
  }

  text(): string {
    const body = this.buffer.toString('utf8', 0, Math.min(this.length, OUTPUT_LIMIT));
    return this.length > OUTPUT_LIMIT ? body + '\n[输出已截断]' : body;
  }
}
