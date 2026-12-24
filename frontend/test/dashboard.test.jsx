// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import api, { admin, adminKey, UNAUTHORIZED_EVENT } from "../src/api";
import AdminGate from "../src/components/AdminGate";
import Apps from "../src/pages/Apps";

beforeEach(() => {
  vi.spyOn(admin, "apps").mockResolvedValue({ data: { apps: [] } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const gate = () =>
  render(
    <AdminGate>
      <p>secret dashboard</p>
    </AdminGate>,
  );

function unlockWith(container, key) {
  fireEvent.change(container.querySelector("input[type=password]"), {
    target: { value: key },
  });
  fireEvent.click(screen.getByText("Unlock dashboard"));
}

test("stays locked when the key is rejected", async () => {
  vi.spyOn(admin, "stats").mockRejectedValue({
    response: { data: { error: "Invalid admin key" } },
  });
  const { container } = gate();
  unlockWith(container, "wrong");

  await screen.findByText("Invalid admin key");
  expect(screen.queryByText("secret dashboard")).toBeNull();
  expect(adminKey.get()).toBeNull();
});

test("unlocks with a good key and locks again on a 401", async () => {
  vi.spyOn(admin, "stats").mockResolvedValue({ data: {} });
  const { container } = gate();
  unlockWith(container, "right");

  await screen.findByText("secret dashboard");
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  await waitFor(() =>
    expect(screen.queryByText("secret dashboard")).toBeNull(),
  );
});

test("sends the stored key with every request", async () => {
  adminKey.set("stored-key");
  const adapter = vi.fn(async (config) => ({
    data: {},
    status: 200,
    headers: {},
    config,
  }));
  await api.get("/v1/admin/stats", { adapter });
  expect(adapter.mock.calls[0][0].headers["X-Admin-Key"]).toBe("stored-key");
});

test("creates an app with its redirect URIs", async () => {
  const create = vi.spyOn(admin, "createApp").mockResolvedValue({
    data: { client_id: "bx_1", client_secret: "shown-once" },
  });
  const { container } = render(<Apps />);

  fireEvent.click(screen.getByText("+ New App"));
  const [name, redirects] = container.querySelectorAll("input:not([type])");
  fireEvent.change(name, { target: { value: "Ledger" } });
  fireEvent.change(redirects, {
    target: { value: "https://a.test/x, https://b.test/y" },
  });
  fireEvent.click(screen.getByText("Create App", { selector: "button" }));

  await screen.findByText("shown-once");
  expect(create).toHaveBeenCalledWith({
    name: "Ledger",
    sandbox_mode: true,
    redirect_uris: ["https://a.test/x", "https://b.test/y"],
  });
});
