import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ViewFileButton } from "./ViewFileButton";

function setup(over: Partial<React.ComponentProps<typeof ViewFileButton>> = {}) {
  const props = { onViewFile: vi.fn(), onHistory: vi.fn(), ...over };
  render(<ViewFileButton {...props} />);
  return props;
}

describe("ViewFileButton", () => {
  it("views the file by default", async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole("button", { name: /View file/ }));
    expect(props.onViewFile).toHaveBeenCalledTimes(1);
    expect(props.onHistory).not.toHaveBeenCalled();
  });

  it("opens the file history from the menu", async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole("button", { name: "More file views" }));
    await user.click(screen.getByRole("menuitem", { name: "File history" }));
    expect(props.onHistory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("disables history without a clone", async () => {
    const user = userEvent.setup();
    setup({ historyDisabledReason: "needs a local clone" });
    await user.click(screen.getByRole("button", { name: "More file views" }));
    expect(screen.getByRole("menuitem", { name: "File history" })).toBeDisabled();
  });
});
