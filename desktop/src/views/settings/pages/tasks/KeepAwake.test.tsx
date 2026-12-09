import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { keepAwakeSettings, setKeepAwake } = vi.hoisted(() => ({
  keepAwakeSettings: vi.fn<() => Promise<{ enabled: boolean }>>(),
  setKeepAwake: vi.fn<(enabled: boolean) => Promise<{ enabled: boolean }>>(),
}));

vi.mock("@/daemon", () => ({ daemon: { keepAwakeSettings, setKeepAwake } }));

import { KeepAwakeSection } from "./KeepAwake";

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KeepAwakeSection />
    </QueryClientProvider>,
  );
}

describe("KeepAwakeSection", () => {
  beforeEach(() => {
    keepAwakeSettings.mockReset();
    setKeepAwake.mockReset();
  });

  it("is off until the daemon says otherwise and says a closed lid still sleeps", async () => {
    keepAwakeSettings.mockResolvedValue({ enabled: false });

    renderSection();

    const toggle = screen.getByRole("switch", { name: "Keep the Mac awake while agents work" });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Closing the lid still puts the Mac to sleep/)).toBeInTheDocument();
  });

  it("turns the setting on through the daemon and shows what it applied", async () => {
    keepAwakeSettings.mockResolvedValue({ enabled: false });
    setKeepAwake.mockResolvedValue({ enabled: true });

    renderSection();
    const toggle = screen.getByRole("switch", { name: "Keep the Mac awake while agents work" });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    expect(setKeepAwake).toHaveBeenCalledWith(true);
  });
});
