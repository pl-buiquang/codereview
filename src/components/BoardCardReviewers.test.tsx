import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReviewersRow } from "./BoardCard";
import type { CardReviewer } from "../lib/types";

const reviewers: CardReviewer[] = [
  { login: "carol", state: "COMMENTED" },
  { login: "alice", state: "APPROVED" },
  { login: "bob", state: "CHANGES_REQUESTED" },
];

function clip(el: HTMLElement, clipped: boolean) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: clipped ? 300 : 100 });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: 100 });
}

describe("ReviewersRow", () => {
  it("lists change requests first, then approvals, then comments", () => {
    const { container } = render(<ReviewersRow reviewers={reviewers} />);
    const row = container.querySelector(".board-card-reviewers")!;
    expect(row.textContent).toBe("✕ bob✓ alice💬 carol");
  });

  it("shows every reviewer in a hover card only when the row is clipped", async () => {
    const user = userEvent.setup();
    const { container } = render(<ReviewersRow reviewers={reviewers} />);
    const row = container.querySelector<HTMLElement>(".board-card-reviewers")!;

    clip(row, false);
    await user.hover(screen.getByText("alice"));
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.unhover(screen.getByText("alice"));

    clip(row, true);
    await user.hover(screen.getByText("alice"));
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("bob requested changes");
    expect(tip).toHaveTextContent("alice approved");
    expect(tip).toHaveTextContent("carol commented");
  });
});
