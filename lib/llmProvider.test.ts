import { describe, expect, it } from "vitest";
import { resolveLLMConfig } from "./llmProvider";

describe("resolveLLMConfig", () => {
  it("returns null without any key so callers use the rules", () => {
    expect(resolveLLMConfig({})).toBeNull();
    expect(resolveLLMConfig({ GROQ_API_KEY: "" })).toBeNull();
  });

  it("prefers Groq when both keys are set", () => {
    expect(
      resolveLLMConfig({ GROQ_API_KEY: "g", OPENAI_API_KEY: "o" }),
    ).toEqual({ provider: "groq", modelId: "openai/gpt-oss-120b" });
  });

  it("uses OpenAI when it is the only key", () => {
    expect(resolveLLMConfig({ OPENAI_API_KEY: "o" })).toEqual({
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
  });

  it("lets LLM_MODEL override the default", () => {
    expect(
      resolveLLMConfig({ GROQ_API_KEY: "g", LLM_MODEL: "openai/gpt-oss-20b" })
        ?.modelId,
    ).toBe("openai/gpt-oss-20b");
  });
});
