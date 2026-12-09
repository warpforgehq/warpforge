import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DaemonRpcError } from "@/daemon/rpcError";
import type { AgentConfig, KeeperEntry, KeeperPreset } from "@/protocol";

const { client } = vi.hoisted(() => ({
  client: {
    getState: () => ({ snapshot: { agents: [] } }),
    readKeeper: vi.fn<(project: string, id: string) => Promise<unknown>>(),
    saveKeeper: vi.fn<(...args: unknown[]) => Promise<string>>(() => Promise.resolve("fp2")),
    subscribe: () => () => {},
  },
}));
vi.mock("@/daemon", () => ({ daemon: client }));

import { type KeeperEditTarget, KeeperEditor } from "./KeeperEditor";

const presets: KeeperPreset[] = [
  { id: "review", name: "Review", prompt: "Check.", when: "commit" },
];

const agents: AgentConfig[] = [
  {
    acpCommand: "claude",
    displayName: "claude",
    enabled: true,
    id: "claude",
    models: [
      { currentValue: "", id: "model", name: "Model", options: [{ name: "Opus", value: "opus" }] },
      {
        currentValue: "",
        id: "effort",
        name: "Effort",
        options: [{ name: "High", value: "high" }],
      },
    ],
  },
];

const review: KeeperEntry = {
  definition: {
    defaultOn: true,
    id: "review",
    maxRounds: 3,
    minSeverity: "medium",
    name: "Review",
    preset: "review",
    prompt: "",
    result: "findings",
    timeLimitSecs: 900,
    when: "commit",
  },
  id: "review",
};

function file(text: string) {
  client.readKeeper.mockResolvedValue({
    fingerprint: "fp1",
    id: "review",
    path: ".warpforge/keepers/review.yaml",
    text,
  });
}

function open(target: KeeperEditTarget, configured: AgentConfig[] = []) {
  const onSaved = vi.fn<() => void>();
  render(
    <KeeperEditor
      project="demo"
      target={target}
      presets={presets}
      agents={configured}
      onClose={() => {}}
      onSaved={onSaved}
    />,
  );
  return { onSaved, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("KeeperEditor", () => {
  it("overrides a preset keeper's prompt in its file, keeping the file's other lines", async () => {
    file("version: 1\n# ours\npreset: review\nowner: ops\n");
    const { user, onSaved } = open({ entry: review, kind: "edit" });
    expect(await screen.findByLabelText("Preset prompt")).toHaveTextContent("Check.");
    await user.click(screen.getByRole("button", { name: "Edit prompt" }));
    expect(screen.getByText(/stops receiving its updates/)).toBeVisible();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Check.");
    await user.type(screen.getByLabelText("Prompt"), " Also docs.");
    await user.type(screen.getByLabelText("Additional instructions"), "Be brief.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(client.saveKeeper).toHaveBeenCalledWith(
        "demo",
        "review",
        "version: 1\n# ours\npreset: review\nowner: ops\ninstructions: Be brief.\nprompt: Check. Also docs.\n",
        "fp1",
      ),
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it("goes back to the preset prompt by removing the override", async () => {
    file("version: 1\npreset: review\nprompt: Mine.\n");
    const { user } = open({ entry: review, kind: "edit" });
    await user.click(await screen.findByRole("button", { name: "Reset to preset" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(client.saveKeeper).toHaveBeenCalledWith(
        "demo",
        "review",
        "version: 1\npreset: review\n",
        "fp1",
      ),
    );
  });

  it("reloads the file and says so when it changed on disk", async () => {
    file("version: 1\npreset: review\n");
    client.saveKeeper.mockRejectedValueOnce(new DaemonRpcError("config_changed", "changed"));
    const { user, onSaved } = open({ entry: review, kind: "edit" });
    await user.selectOptions(await screen.findByRole("combobox", { name: "When" }), "ready");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk and was reloaded");
    expect(client.readKeeper).toHaveBeenCalledTimes(2);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("writes a new keeper named by its slug, and needs a name and a prompt", async () => {
    const { user } = open({ kind: "new" });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("Name"), "API Docs");
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("Prompt"), "Check the docs.");
    await user.click(save);
    await waitFor(() =>
      expect(client.saveKeeper).toHaveBeenCalledWith(
        "demo",
        "api-docs",
        "version: 1\nname: API Docs\nprompt: Check the docs.\n",
        null,
      ),
    );
  });

  it("sets the harness, model and effort, and unsets them for the task's agent", async () => {
    file("version: 1\npreset: review\nagent: claude\nmodel: opus\n");
    const { user } = open({ entry: review, kind: "edit" }, agents);
    expect(await screen.findByRole("combobox", { name: "Model" })).toHaveValue("opus");
    await user.selectOptions(screen.getByRole("combobox", { name: "Effort" }), "high");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(client.saveKeeper).toHaveBeenLastCalledWith(
        "demo",
        "review",
        "version: 1\npreset: review\nagent: claude\nmodel: opus\neffort: high\n",
        "fp1",
      ),
    );
    cleanup();
    const second = open({ entry: review, kind: "edit" }, agents);
    await second.user.selectOptions(await screen.findByRole("combobox", { name: "Harness" }), "");
    expect(screen.queryByRole("combobox", { name: "Model" })).toBeNull();
    await second.user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(client.saveKeeper).toHaveBeenLastCalledWith(
        "demo",
        "review",
        "version: 1\npreset: review\n",
        "fp1",
      ),
    );
  });
});
