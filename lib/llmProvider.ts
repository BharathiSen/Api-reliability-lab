import { groq } from "@ai-sdk/groq";
import { openai } from "@ai-sdk/openai";

/**
 * Which LLM to use. Groq wins when both keys are set; LLM_MODEL overrides the
 * model id. Returns null when no key is set, and callers fall back to rules.
 */
export const DEFAULT_MODELS = {
  groq: "openai/gpt-oss-120b",
  openai: "gpt-4o-mini",
} as const;

export type LLMProvider = keyof typeof DEFAULT_MODELS;

export type LLMConfig = { provider: LLMProvider; modelId: string };

export function resolveLLMConfig(
  env: Record<string, string | undefined> = process.env,
): LLMConfig | null {
  const provider: LLMProvider | null = env.GROQ_API_KEY
    ? "groq"
    : env.OPENAI_API_KEY
      ? "openai"
      : null;
  if (!provider) return null;
  return { provider, modelId: env.LLM_MODEL || DEFAULT_MODELS[provider] };
}

/** Shared by the app and the eval so both call the model the same way. */
export const providerOptions = {
  // Classification from a handful of metrics needs little reasoning; saves free-tier tokens.
  groq: { reasoningEffort: "low" },
};

export function languageModel({ provider, modelId }: LLMConfig) {
  return provider === "groq" ? groq(modelId) : openai(modelId);
}
