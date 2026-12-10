import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { daemon } from "@/daemon";
import { DaemonRpcError } from "@/daemon/rpcError";
import type { ReadProjectConfigResult, ServiceInfo } from "@/protocol";

import { ProjectConfigSurface } from "./ProjectConfigSurface";

const SHARED = `# Team services
services:
  api:
    command: bun run dev # dev server
    port: 3000
custom: keep-me
`;

function read(shared = SHARED, fingerprint = "fp1"): ReadProjectConfigResult {
  return {
    configError: null,
    effective: {
      keepers: null,
      linked: [],
      localFields: [],
      name: "demo",
      portforwards: [],
      ports: null,
      services: {},
      worktree: null,
    },
    local: {
      exists: false,
      fingerprint: null,
      path: "/p/.warpforge/workspace.local.yaml",
      text: "",
    },
    localConfigError: null,
    shared: { exists: true, fingerprint, path: "/p/.warpforge/workspace.yaml", text: shared },
    worktreeDetected: { envFiles: [], seed: [] },
  };
}

function renderPage(services: ServiceInfo[] = []) {
  return render(<ProjectConfigSurface project="demo" rootPath="/p" services={services} />);
}

async function expandApi() {
  fireEvent.click(await screen.findByRole("button", { expanded: false, name: /api/ }));
}

function commit(label: string, value: string) {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

let write: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(daemon, "readProjectConfig").mockResolvedValue(read());
  write = vi.spyOn(daemon, "writeProjectConfig").mockResolvedValue({ fingerprint: "fp2" });
});

it("lists services from the config file", async () => {
  renderPage();
  expect(await screen.findByText("api")).toBeInTheDocument();
  expect(screen.getByText("bun run dev")).toBeInTheDocument();
  expect(screen.getByText(".warpforge/workspace.yaml")).toBeInTheDocument();
});

it("saves the edited text with comments intact and the file's fingerprint", async () => {
  renderPage();
  await expandApi();
  commit("Port", "3001");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const params = write.mock.calls[0]![0];
  expect(params).toMatchObject({ base: "fp1", project: "demo", scope: "shared" });
  expect(params.text).toContain("# Team services");
  expect(params.text).toContain("command: bun run dev # dev server");
  expect(params.text).toContain("custom: keep-me");
  expect(params.text).toContain("port: 3001");
});

it("saves a new env variable to Only me by default", async () => {
  renderPage();
  await expandApi();
  fireEvent.change(screen.getByLabelText("New variable name"), { target: { value: "DEBUG" } });
  fireEvent.change(screen.getByLabelText("New variable value"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write).toHaveBeenCalledWith({
    base: null,
    project: "demo",
    scope: "local",
    text: 'services:\n  api:\n    env:\n      DEBUG: "1"\n',
  });
});

it("warns before saving a secret-looking key to the shared file", async () => {
  renderPage();
  await expandApi();
  fireEvent.change(screen.getByLabelText("New variable name"), { target: { value: "API_TOKEN" } });
  fireEvent.change(screen.getByLabelText("New variable value"), { target: { value: "s3cret" } });
  const scope = screen.getByRole("radiogroup", { name: "Save new variable to" });
  fireEvent.click(within(scope).getByRole("radio", { name: "Shared" }));
  fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Save secrets to the shared file?")).toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save to shared" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write.mock.calls[0]![0]).toMatchObject({ scope: "shared" });
});

it("shows both values when the file changed under an edit, and keeps mine on request", async () => {
  renderPage();
  await expandApi();
  commit("Port", "3001");
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(
    read(SHARED.replace("port: 3000", "port: 4000"), "fp9"),
  );
  write.mockRejectedValueOnce(new DaemonRpcError("config_changed", "changed"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Changed on disk while you were editing")).toBeInTheDocument();
  expect(screen.getByText("4000")).toBeInTheDocument();
  expect(screen.getByText("3001")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.calls[1]![0]).toMatchObject({ base: "fp9" });
  expect(write.mock.calls[1]![0].text).toContain("port: 3001");
});

it("turns read-only with the location while the file does not parse", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue({
    ...read(),
    configError: {
      column: 5,
      file: "/p/.warpforge/workspace.yaml",
      line: 3,
      message: "bad indentation",
    },
    effective: { ...read().effective, services: { api: { ...SERVICE, command: "old" } } },
  });
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(".warpforge/workspace.yaml:3:5");
  expect(alert).toHaveTextContent("bad indentation");
  expect(screen.getByText("old")).toBeInTheDocument();
  expect(screen.queryByLabelText("New service name")).not.toBeInTheDocument();
  await expandApi();
  expect(screen.getByLabelText("Command")).toBeDisabled();
});

it("offers a restart when a service runs on old config", async () => {
  const restart = vi.spyOn(daemon, "request").mockResolvedValue(undefined);
  renderPage([
    {
      allocatedPort: 4001,
      command: "bun run dev",
      logSeq: 0,
      name: "api",
      needsRestart: true,
      originalPort: 3000,
      project: "demo",
      status: "running",
    },
  ]);

  expect(await screen.findByText("Restart to apply")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  expect(restart).toHaveBeenCalledWith("service.restart", { project: "demo", service: "api" });
});

const SERVICE = {
  command: "",
  dependsOn: [],
  env: null,
  healthcheck: null,
  port: null,
  portFallback: null,
  readyPattern: null,
  readyTimeout: null,
};

it("marks Only me values on the summary row and on the field's toggle, not twice", async () => {
  const base = read();
  vi.mocked(daemon.readProjectConfig).mockResolvedValue({
    ...base,
    local: {
      ...base.local,
      exists: true,
      fingerprint: "l1",
      text: "services:\n  api:\n    port: 3100\n",
    },
  });
  renderPage();

  expect(await screen.findByText("Only me", { selector: "span" })).toBeInTheDocument();
  await expandApi();
  expect(screen.getAllByText("Only me", { selector: "span" })).toHaveLength(1);
  const port = screen.getByRole("radiogroup", { name: "Save Port to" });
  expect(within(port).getByRole("radio", { name: "Only me" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

it("turns on running every keeper before the PR in the shared file", async () => {
  renderPage();
  fireEvent.click(
    await screen.findByRole("switch", { name: "Run all keepers before the pull request" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const params = write.mock.calls[0]![0];
  expect(params).toMatchObject({ base: "fp1", scope: "shared" });
  expect(params.text).toContain("custom: keep-me");
  expect(params.text).toContain("keepers:\n  when: ready\n");
});

function readDetected(shared: string) {
  return {
    ...read(shared),
    worktreeDetected: { envFiles: [".env", ".env.local"], seed: ["node_modules", "target"] },
  };
}

it("shows the automatic seed and overrides it with an explicit list", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(readDetected(SHARED));
  renderPage();

  expect(await screen.findByText("Automatic:")).toBeInTheDocument();
  expect(screen.getByText("node_modules")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Remove target" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const params = write.mock.calls[0]![0];
  expect(params.text).toContain("custom: keep-me");
  expect(params.text).toContain("worktree:\n  seed:\n    - node_modules\n");
});

it("turns seeding off with an empty list and back to automatic", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(
    readDetected(`${SHARED}worktree:\n  seed: []\n  setup: bun install\n`),
  );
  renderPage();

  expect(await screen.findByText("Off")).toBeInTheDocument();
  expect(screen.queryByText("node_modules")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use automatic" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const text = write.mock.calls[0]![0].text;
  expect(text).toContain("setup: bun install");
  expect(text).not.toContain("seed");
});

it("offers to copy the ignored env files while Copy is empty", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(readDetected(SHARED));
  renderPage();

  expect(await screen.findByText(".env, .env.local")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add to Copy" }));
  expect(screen.queryByRole("button", { name: "Add to Copy" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write.mock.calls[0]![0].text).toContain(
    "worktree:\n  copy:\n    - .env\n    - .env.local\n",
  );
});

function readSetup(shared: string) {
  const base = readDetected(shared);
  const setup = "bun install --frozen-lockfile && cd desktop && bun install --frozen-lockfile";
  return { ...base, worktreeDetected: { ...base.worktreeDetected, setup } };
}

it("suggests the lockfile install while Setup is empty and writes it in one click", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(readSetup(SHARED));
  renderPage();

  const command = "bun install --frozen-lockfile && cd desktop && bun install --frozen-lockfile";
  expect(await screen.findByText(command)).toBeInTheDocument();
  expect(screen.getByText(/can lag the lockfile/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use as Setup" }));
  expect(screen.queryByRole("button", { name: "Use as Setup" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write.mock.calls[0]![0].text).toContain(`worktree:\n  setup: ${command}\n`);
});

it("hides the setup suggestion once Setup is set or the daemon has none", async () => {
  vi.mocked(daemon.readProjectConfig).mockResolvedValue(
    readSetup(`${SHARED}worktree:\n  setup: make deps\n`),
  );
  const { unmount } = renderPage();
  expect(await screen.findByDisplayValue("make deps")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use as Setup" })).not.toBeInTheDocument();
  unmount();

  vi.mocked(daemon.readProjectConfig).mockResolvedValue(readDetected(SHARED));
  renderPage();
  expect(await screen.findByText("Automatic:")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use as Setup" })).not.toBeInTheDocument();
});
