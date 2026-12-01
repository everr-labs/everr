import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { seedPersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { AttributeRepositoryLike } from "../repository";
import type { AttributeFilter } from "../schemas";
import { attributeValuesOptions } from "../options";
import { AttributeFilterPill } from "./attribute-filter-pill";

const timeRange = { from: "now-1h", to: "now" };

function renderPill(filter: AttributeFilter, opts: { defaultOpen?: boolean } = {}) {
  const repo = {
    attributeValues: vi.fn().mockResolvedValue(["production", "staging"]),
  } as unknown as AttributeRepositoryLike;
  const onChange = vi.fn();
  const onRemove = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AttributeFilterPill
        repo={repo}
        domain="logs"
        timeRange={timeRange}
        filter={filter}
        defaultOpen={opts.defaultOpen}
        onChange={onChange}
        onRemove={onRemove}
      />
    </QueryClientProvider>,
  );
  return { onChange, onRemove };
}

const baseFilter: AttributeFilter = {
  source: "resource",
  key: "deployment.environment",
  op: "in",
  values: [],
};

describe("AttributeFilterPill", () => {
  it("shows the friendly name, connector and 'any value' for a pending filter, and removes it", () => {
    const { onRemove } = renderPill(baseFilter);
    expect(screen.getByText("Environment")).toBeInTheDocument();
    expect(screen.getByText("is")).toBeInTheDocument();
    expect(screen.getByText("any value")).toBeInTheDocument();
    expect(screen.getByTitle("deployment.environment")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Remove Environment filter"));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("summarizes selected values with an overflow count", () => {
    renderPill({ ...baseFilter, values: ["production", "staging"] });
    expect(screen.getByText("production +1")).toBeInTheDocument();
  });

  it("falls back to the raw key for an unknown attribute", () => {
    renderPill({ ...baseFilter, key: "custom.unknown.thing" });
    expect(screen.getByText("custom.unknown.thing")).toBeInTheDocument();
  });

  it("opens the editor with readable op labels and changes the op", () => {
    const { onChange } = renderPill(baseFilter);
    fireEvent.click(screen.getByText("Environment"));
    expect(screen.getByRole("button", { name: "Exists" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Greater than" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Is not" }));
    expect(onChange).toHaveBeenCalledWith({ ...baseFilter, op: "not_in" });
  });

  it("applies a text operator's value on Enter", () => {
    const { onChange } = renderPill({ ...baseFilter, op: "contains" }, { defaultOpen: true });
    const input = screen.getByRole("textbox", { name: "Value" });
    fireEvent.change(input, { target: { value: "prod" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ ...baseFilter, op: "contains", values: ["prod"] });
  });

  it("keeps the spaces around a text value", () => {
    const { onChange } = renderPill({ ...baseFilter, op: "contains" }, { defaultOpen: true });
    const input = screen.getByRole("textbox", { name: "Value" });
    fireEvent.change(input, { target: { value: " prod " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ ...baseFilter, op: "contains", values: [" prod "] });
  });

  it("does not apply a number operator's value that is not a number", () => {
    const { onChange } = renderPill({ ...baseFilter, op: "gt" }, { defaultOpen: true });
    const input = screen.getByRole("textbox", { name: "Value" });
    fireEvent.change(input, { target: { value: "fast" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("Enter a number.")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("loads and toggles discovered values for in/not_in", async () => {
    const { onChange } = renderPill(baseFilter, { defaultOpen: true });
    expect(screen.getByPlaceholderText("Search values...")).toBeInTheDocument();
    fireEvent.click(await screen.findByText("production"));
    expect(onChange).toHaveBeenCalledWith({
      ...baseFilter,
      values: ["production"],
    });
  });

  it("hides the value picker for exists/missing", () => {
    renderPill({ ...baseFilter, op: "missing" }, { defaultOpen: true });
    expect(screen.queryByPlaceholderText("Search values...")).not.toBeInTheDocument();
  });

  it("offers a free-text 'use exactly' entry for a value past the cutoff", () => {
    const { onChange } = renderPill(baseFilter, { defaultOpen: true });
    fireEvent.change(screen.getByPlaceholderText("Search values..."), {
      target: { value: "us-east-1a" },
    });
    fireEvent.click(screen.getByText(/Use exactly/));
    expect(onChange).toHaveBeenCalledWith({
      ...baseFilter,
      values: ["us-east-1a"],
    });
  });

  it("keeps an already-selected value visible even if discovery omits it", () => {
    renderPill({ ...baseFilter, values: ["legacy-value"] }, { defaultOpen: true });
    // Discovery mock returns production/staging; the selected value must remain
    // a selectable (checked) option so it can be deselected.
    expect(screen.getByRole("option", { name: "legacy-value" })).toBeInTheDocument();
  });

  describe("with a last known list", () => {
    afterEach(async () => {
      await clearPersistentLocalCache();
    });

    async function renderWithStoredValues(
      attributeValues: AttributeRepositoryLike["attributeValues"],
    ) {
      const { queryKey } = attributeValuesOptions(
        { attributeValues } as unknown as AttributeRepositoryLike,
        { timeRange, source: baseFilter.source, key: baseFilter.key },
        { domain: "logs" },
      );
      await seedPersistentLocalCache([[queryKey, ["canary", "production"]]]);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AttributeFilterPill
            repo={{ attributeValues } as unknown as AttributeRepositoryLike}
            domain="logs"
            timeRange={timeRange}
            filter={baseFilter}
            defaultOpen
            onChange={vi.fn()}
            onRemove={vi.fn()}
          />
        </QueryClientProvider>,
      );
    }

    it("lists the stored values before the request returns, then the fresh ones", async () => {
      let settle!: (values: string[]) => void;
      await renderWithStoredValues(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      );

      expect(await screen.findByRole("option", { name: "canary" })).toBeInTheDocument();

      settle(["production", "staging"]);

      expect(await screen.findByRole("option", { name: "staging" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "canary" })).not.toBeInTheDocument();
    });
  });
});
