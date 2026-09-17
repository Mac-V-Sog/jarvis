import { z } from "zod";
import type { Config } from "./config.js";
import type { EmbeddingProvider } from "./memory.js";
import type { UsageLedger } from "./usage.js";
import type { WorkspaceKey } from "./types.js";
import { AppError } from "./errors.js";

export class HostedEmbeddings implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  constructor(
    private readonly config: Config,
    private readonly ledger: UsageLedger,
    private readonly request: typeof fetch = fetch,
  ) {
    this.model = config.JARVIS_EMBEDDING_MODEL;
    this.dimensions = config.JARVIS_EMBEDDING_DIMENSIONS;
  }
  async embed(texts: string[], workspace: WorkspaceKey) {
    if (
      !this.config.JARVIS_EMBEDDINGS ||
      !this.config.approvedWorkspaces.includes(workspace) ||
      !this.config.OPENAI_API_KEY
    )
      throw new AppError(403, "Workspace has not approved hosted embeddings");
    if (
      texts.length < 1 ||
      texts.length > 50 ||
      texts.some((text) => text.length > 8000)
    )
      throw new AppError(400, "Embedding batch limit exceeded");
    const upperTokens = texts.reduce(
      (total, text) => total + Buffer.byteLength(text),
      0,
    );
    const unitPrice = this.config.JARVIS_EMBEDDING_USD_PER_MILLION / 1000000;
    const reservation = this.ledger.reserve(
      workspace,
      "openai-embeddings",
      Math.max(0.000001, upperTokens * unitPrice),
      true,
    );
    try {
      const response = await this.request(
        "https://api.openai.com/v1/embeddings",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.OPENAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.model,
            dimensions: this.dimensions,
            input: texts,
            encoding_format: "float",
          }),
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok)
        throw new AppError(502, "Embedding provider unavailable");
      const value = z
        .object({
          data: z.array(
            z.object({
              index: z.number().int(),
              embedding: z.array(z.number().finite()).length(this.dimensions),
            }),
          ),
          usage: z.object({ total_tokens: z.number().int().nonnegative() }),
        })
        .parse(await response.json());
      const ordered = value.data.sort(
        (left, right) => left.index - right.index,
      );
      if (
        ordered.length !== texts.length ||
        ordered.some((entry, index) => entry.index !== index)
      )
        throw new AppError(502, "Invalid embedding response order");
      this.ledger.settle(reservation, value.usage.total_tokens * unitPrice);
      return ordered.map((entry) => entry.embedding);
    } finally {
      this.ledger.uncertain(reservation);
    }
  }
}
