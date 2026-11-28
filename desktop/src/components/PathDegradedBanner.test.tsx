import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PathDegradedBanner } from "./PathDegradedBanner";

describe("PathDegradedBanner", () => {
  it("shows the daemon's reason until PATH recovers", () => {
    const { rerender } = render(<PathDegradedBanner />);
    expect(screen.queryByRole("status")).toBeNull();

    const reason = "login shell timed out after 10 seconds";
    rerender(<PathDegradedBanner reason={reason} />);
    expect(screen.getByRole("status")).toHaveTextContent("PATH degraded");
    expect(screen.getByRole("status")).toHaveTextContent(reason);

    rerender(<PathDegradedBanner reason={null} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
