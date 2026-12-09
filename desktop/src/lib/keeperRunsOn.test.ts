import { describe, expect, it } from "vitest";

import type { AgentConfig } from "@/protocol";

import { runsOnLabel, runsOnModel, runsOnOptions } from "./keeperRunsOn";

const opencode: AgentConfig = {
  acpCommand: "opencode acp",
  displayName: "opencode",
  enabled: true,
  id: "opencode",
  models: [
    {
      currentValue: "a",
      id: "model",
      name: "Model",
      options: [{ name: "DeepSeek Flash", value: "opencode-go/deepseek-v4.1-flash" }],
    },
    {
      currentValue: "medium",
      id: "effort",
      name: "Reasoning effort",
      options: [{ name: "High", value: "high" }],
    },
  ],
};

describe("runsOnLabel", () => {
  it("names the task's agent when the file names no harness", () => {
    expect(runsOnLabel({}, [opencode])).toBe("Task's agent");
  });

  it("shows the harness and the model's name, or the model id's last segment", () => {
    const model = "opencode-go/deepseek-v4.1-flash";
    expect(runsOnLabel({ agent: "opencode", model }, [opencode])).toBe("opencode · DeepSeek Flash");
    expect(runsOnLabel({ agent: "opencode", model }, [])).toBe("opencode · deepseek-v4.1-flash");
  });
});

describe("runsOnOptions", () => {
  it("splits a harness's selectors into model and effort", () => {
    const options = runsOnOptions([opencode], "opencode");
    expect(options.model?.id).toBe("model");
    expect(options.effort?.id).toBe("effort");
    expect(runsOnOptions([opencode], undefined)).toEqual({ effort: undefined, model: undefined });
  });
});

describe("runsOnModel", () => {
  it("drops the provider prefix from the model's name", () => {
    expect(runsOnModel({ agent: "opencode", model: "opencode-go/x" }, [])).toBe("x");
    expect(runsOnModel({ agent: "claude" }, [])).toBeUndefined();
  });
});
