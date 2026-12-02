import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BookGenrePicker } from "./BookGenrePicker";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function chip(label: string): HTMLButtonElement {
  const el = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find((b) =>
    b.textContent?.endsWith(label),
  );
  if (!el) throw new Error(`chip ${label} not found`);
  return el;
}

describe("BookGenrePicker", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  async function render(genreKeys: string[], onSave = vi.fn(async () => true)) {
    await act(async () => {
      root?.render(<BookGenrePicker genreKeys={genreKeys} locked={false} onSave={onSave} />);
    });
    return onSave;
  }

  it("shows the Kindle folder of the primary genre", async () => {
    await render(["post-apocalyptic", "horror"]);
    expect(document.body.textContent).toContain("Kindle folder: Post-Apocalyptic & Dystopia");
    expect(chip("Horror").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Fantasy").getAttribute("aria-pressed")).toBe("false");
  });

  it("adds a second genre", async () => {
    const onSave = await render(["fantasy"]);
    await act(async () => chip("Horror").click());
    expect(onSave).toHaveBeenCalledWith({ genre_keys: ["fantasy", "horror"] });
  });

  it("replaces the second genre when two are set", async () => {
    const onSave = await render(["fantasy", "horror"]);
    await act(async () => chip("Literary").click());
    expect(onSave).toHaveBeenCalledWith({ genre_keys: ["fantasy", "literary"] });
  });

  it("keeps the last genre", async () => {
    const onSave = await render(["fantasy"]);
    await act(async () => chip("Fantasy").click());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("makes the second genre primary", async () => {
    const onSave = await render(["fantasy", "horror"]);
    const button = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith("Make Horror"),
    )!;
    await act(async () => button.click());
    expect(onSave).toHaveBeenCalledWith({ genre_keys: ["horror", "fantasy"] });
  });
});
