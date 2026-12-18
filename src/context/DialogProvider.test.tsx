// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDialog } from "./DialogContext";
import { DialogProvider } from "./DialogProvider";

afterEach(cleanup);

function AlertButton({ onDone }: { onDone: () => void }) {
  const { alert } = useDialog();
  return <button onClick={() => alert("Cato is up to date (1.0.1).").then(onDone)}>Check</button>;
}

describe("alert", () => {
  it("shows the message in a modal with only OK, and resolves when it's dismissed", async () => {
    const onDone = vi.fn();
    render(
      <DialogProvider>
        <AlertButton onDone={onDone} />
      </DialogProvider>,
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Cato is up to date (1.0.1).");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(onDone).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "OK" })));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onDone).toHaveBeenCalled();
  });
});
