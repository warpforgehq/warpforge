import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useUi } from "../../store/ui";
import { DraftButton } from "./DraftButton";

function renderButton(onDraft = vi.fn<() => void>(), onSetup = vi.fn<() => void>()) {
  render(
    <DraftButton
      className=""
      label="Draft commit message"
      hint="Draft from the diff"
      busy={false}
      onDraft={onDraft}
      onSetup={onSetup}
    />,
  );
  return { onDraft, onSetup };
}

describe("DraftButton", () => {
  afterEach(() => {
    useUi.getState().setTextGenAgentId(null);
    useUi.getState().closeSettings();
  });

  it("drafts when an agent is configured", () => {
    useUi.getState().setTextGenAgentId("claude");
    const { onDraft } = renderButton();

    fireEvent.click(screen.getByRole("button", { name: "Draft commit message" }));

    expect(onDraft).toHaveBeenCalledOnce();
    expect(useUi.getState().settingsOpen).toBe(false);
  });

  it("opens the git text setting when no agent is configured", () => {
    const { onDraft, onSetup } = renderButton();

    const button = screen.getByRole("button", { name: /Settings → Tasks/ });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    expect(onDraft).not.toHaveBeenCalled();
    expect(onSetup).toHaveBeenCalledOnce();
    const ui = useUi.getState();
    expect(ui.settingsOpen).toBe(true);
    expect(ui.settingsPage).toBe("tasks");
    expect(ui.settingsTarget).toEqual({ id: "text-gen-agent" });
  });
});
