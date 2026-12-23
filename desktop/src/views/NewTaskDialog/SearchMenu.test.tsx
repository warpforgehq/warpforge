import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { SearchMenu } from "./SearchMenu";

const onSelect = vi.fn<(value: string) => void>();

async function openMenu() {
  const user = userEvent.setup();
  render(
    <SearchMenu
      trigger={<button type="button">Pick</button>}
      rows={[
        { hint: "fetches first", key: "a", label: "Alpha", value: "a" },
        { key: "b", label: "Beta", value: "b" },
      ]}
      isSelected={(value) => value === "a"}
      onSelect={onSelect}
      placeholder="Search rows"
      empty={(searching) => (searching ? "No matches" : "Nothing")}
      renderHeader={(resetSearch) => (
        <button type="button" onClick={resetSearch}>
          Other tab
        </button>
      )}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Pick" }));
  const input = screen.getByRole("textbox", { name: "Search" });
  await waitFor(() => expect(input).toHaveFocus());
  return { input, user };
}

it("filters by label and hint, then picks a row", async () => {
  const { input, user } = await openMenu();
  await user.type(input, "beta");
  expect(input).toHaveFocus();
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  await user.clear(input);
  await user.type(input, "FETCHES");
  await user.click(screen.getByRole("menuitem", { name: /Alpha/ }));
  expect(onSelect).toHaveBeenCalledWith("a");
});

it("shows the empty text and lets the header reset the search", async () => {
  const { input, user } = await openMenu();
  await user.type(input, "zzz");
  expect(screen.getByText("No matches")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Other tab" }));
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
});
