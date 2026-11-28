import { describe, it, expect, beforeEach } from "vitest";
import { NvfwupdSimulator } from "../nvfwupdSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";
import { createCustomCluster } from "@/utils/clusterFactory";

const TARGET = "-t ip=192.168.0.100 user=admin password=dgxadmin";
const PKG = "nvfw_DGX_0005_250415.1.1_prod-signed.fwpkg";

describe("NvfwupdSimulator", () => {
  let simulator: NvfwupdSimulator;
  let context: CommandContext;

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  beforeEach(() => {
    useSimulationStore.setState({
      cluster: createCustomCluster(2, "DGX-H100"),
    });
    simulator = new NvfwupdSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };
  });

  describe("invocation parsing", () => {
    it("reports the documented version", () => {
      const result = run("nvfwupd version");
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvfwupd version 2.1.3");
    });

    it("lists the global options and commands in help", () => {
      const result = run("nvfwupd help");
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvfwupd [ global options ] <command>");
      expect(result.output).toContain("-t, --target");
      expect(result.output).toContain("show_update_progress");
    });

    it("requires a target for system-facing commands", () => {
      const result = run("nvfwupd show_version");
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-t/--target");
    });

    it("does not require a target for package-only commands", () => {
      const result = run(`nvfwupd show_pkg_content -p ${PKG}`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Firmware Devices in Package:");
    });

    it("rejects a target that has an ip but no credentials", () => {
      const result = run("nvfwupd -t ip=192.168.0.100 show_version");
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("missing user or password");
    });

    it("rejects an unsupported servertype", () => {
      const result = run(`nvfwupd ${TARGET} servertype=DGXFOO show_version`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("Unsupported servertype");
      expect(result.output).toContain("GB200");
    });

    it("accepts a documented servertype", () => {
      const result = run(`nvfwupd ${TARGET} servertype=DGX show_version`);
      expect(result.exitCode).toBe(0);
    });

    it("rejects an unknown command", () => {
      const result = run(`nvfwupd ${TARGET} show_everything`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(
        "unrecognized arguments: show_everything",
      );
    });

    it("rejects a flag the subcommand does not take", () => {
      const result = run(`nvfwupd ${TARGET} show_version --wat`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("unrecognized arguments: --wat");
    });
  });

  describe("show_version", () => {
    it("prints the connection header and the device table", () => {
      const result = run(`nvfwupd ${TARGET} show_version`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("System Model: DGXH100");
      expect(result.output).toContain("Connection Status: Successful");
      expect(result.output).toContain("Firmware Devices:");
      expect(result.output).toContain("AP Name");
      expect(result.output).toContain("Sys Version");
      expect(result.output).toContain("Up-To-Date");
      expect(result.output).toContain("Error Code: 0");
    });

    it("reports the same BMC version as the cluster state", () => {
      const node = useSimulationStore.getState().cluster.nodes[0];
      const result = run(`nvfwupd ${TARGET} show_version`);
      expect(result.output).toMatch(
        new RegExp(
          `HostBMC_0\\s+${node.bmc.firmwareVersion.replace(/\./g, "\\.")}`,
        ),
      );
    });

    it("names Hopper GPUs by SXM slot", () => {
      const result = run(`nvfwupd ${TARGET} show_version`);
      expect(result.output).toContain("HGX_FW_GPU_SXM_1");
      expect(result.output).toContain("HGX_FW_GPU_SXM_8");
    });

    it("names Blackwell GPUs zero-indexed", () => {
      useSimulationStore.setState({
        cluster: createCustomCluster(1, "DGX-B200"),
      });
      const result = run(`nvfwupd ${TARGET} show_version`);
      expect(result.output).toContain("HGX_FW_GPU_0");
      expect(result.output).not.toContain("HGX_FW_GPU_SXM_1");
    });

    it("marks everything N/A when no package is given", () => {
      const result = run(`nvfwupd ${TARGET} show_version`);
      expect(result.output).toMatch(/HostBIOS_0\s+1\.2\.3\s+N\/A\s+N\/A/);
    });

    it("compares against a package and flags what is behind", () => {
      const result = run(`nvfwupd ${TARGET} show_version -p ${PKG}`);
      expect(result.output).toContain("DGX_0005_250415.1.1");
      expect(result.output).toMatch(/HostBIOS_0\s+1\.2\.3\s+2\.1\.4\s+No/);
      // Components the bundle does not change report Yes.
      expect(result.output).toMatch(/CPLDMB_0\s+0\.2\.0\.2\s+0\.2\.0\.2\s+Yes/);
    });

    it("shows N/A for components that cannot be written out of band", () => {
      const result = run(`nvfwupd ${TARGET} show_version -p ${PKG}`);
      expect(result.output).toMatch(/PSU_0\s+02\.02\s+N\/A\s+No/);
      expect(result.output).toMatch(/HGX_InfoROM_GPU_SXM_1\s+\S+\s+N\/A\s+No/);
    });

    it("emits JSON with -j", () => {
      const result = run(`nvfwupd ${TARGET} show_version -p ${PKG} -j`);
      const payload = JSON.parse(result.output);
      expect(payload["System Model"]).toBe("DGXH100");
      expect(payload["Error Code"]).toBe(0);
      expect(Array.isArray(payload["Firmware Devices"])).toBe(true);
      const bmc = payload["Firmware Devices"].find(
        (d: { "AP Name": string }) => d["AP Name"] === "HostBMC_0",
      );
      expect(bmc["Up-To-Date"]).toBe("No");
    });

    it("reports nothing staged on a fresh system", () => {
      const result = run(`nvfwupd ${TARGET} show_version -s`);
      expect(result.output).toContain("No staged firmware on this target.");
    });
  });

  describe("update_fw", () => {
    it("requires a package", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -y`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-p/--package");
    });

    it("stops at the confirmation prompt without -y", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG}`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(
        "Ok to proceed with firmware update? <Y/N>",
      );
      expect(result.output).toContain("Re-run with -y");
    });

    it("rejects -j without -b", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -j`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-j/--json is only supported together");
    });

    it("runs the documented foreground transcript", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);
      expect(result.exitCode).toBe(0);
      const lines = result.output.split("\n");
      expect(lines[0]).toBe("Updating ip address: ip=192.168.0.100");
      expect(lines[1]).toBe(`FW package: ['${PKG}']`);
      expect(result.output).toContain("FW update started, Task Id: 1");
      expect(result.output).toContain("Wait for Firmware Update to Start...");
      expect(result.output).toContain("PercentComplete: 100");
      expect(result.output).toContain("Firmware update successful!");
      expect(result.output).toContain("Overall Time Taken:");
      expect(result.output).toContain("Error Code: 0");
    });

    it("returns immediately with -b", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW update started, Task Id: 1");
      expect(result.output).not.toContain("Firmware update successful!");
    });

    it("refuses a second update while one is running", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("still in progress");
      expect(result.output).toContain("-k");
    });

    it("skips the in-progress check with -k", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b -k`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Task Id: 2");
    });

    it("stages firmware rather than making it the running version", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);

      const running = run(`nvfwupd ${TARGET} show_version -p ${PKG}`);
      expect(running.output).toMatch(/HostBIOS_0\s+1\.2\.3\s+2\.1\.4\s+No/);

      const staged = run(`nvfwupd ${TARGET} show_version -s`);
      expect(staged.output).toContain("Staged Version");
      expect(staged.output).toMatch(/HostBIOS_0\s+1\.2\.3\s+2\.1\.4\s+No/);
    });

    it("warns that activation is still required", () => {
      const result = run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);
      expect(result.output).toContain("activate_fw -c PWR_CYCLE");
    });
  });

  describe("show_update_progress", () => {
    it("requires a task id", () => {
      const result = run(`nvfwupd ${TARGET} show_update_progress`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-i/--id");
    });

    it("errors on a task that does not exist", () => {
      const result = run(`nvfwupd ${TARGET} show_update_progress -i 9`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("No task found with Id: 9");
    });

    it("advances the task on each poll until it completes", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);

      const first = run(`nvfwupd ${TARGET} show_update_progress -i 1`);
      expect(first.output).toContain("Task Info for Id: 1");
      expect(first.output).toContain("TaskState: Running");
      expect(first.output).toContain("PercentComplete: 35");

      run(`nvfwupd ${TARGET} show_update_progress -i 1`);
      run(`nvfwupd ${TARGET} show_update_progress -i 1`);

      const last = run(`nvfwupd ${TARGET} show_update_progress -i 1`);
      expect(last.output).toContain("TaskState: Completed");
      expect(last.output).toContain("PercentComplete: 100");
    });

    it("emits the Redfish task shape with -j", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y -b`);
      const result = run(`nvfwupd ${TARGET} show_update_progress -i 1 -j`);
      const payload = JSON.parse(result.output);
      expect(payload["Error Code"]).toBe(0);
      expect(payload.Output[0]["@odata.id"]).toBe(
        "/redfish/v1/TaskService/Tasks/1",
      );
      expect(payload.Output[0].TaskState).toBe("Running");
    });
  });

  describe("activate_fw", () => {
    it("requires -c", () => {
      const result = run(`nvfwupd ${TARGET} activate_fw`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-c/--cmd");
    });

    it("rejects an unsupported activation command", () => {
      const result = run(`nvfwupd ${TARGET} activate_fw -c REBOOT_NOW`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("Unsupported activation command");
      expect(result.output).toContain("RESET_COLD");
    });

    it("reports power state for PWR_STATUS without activating", () => {
      const result = run(`nvfwupd ${TARGET} activate_fw -c PWR_STATUS`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Power Status: On");
      expect(result.output).not.toContain("activation successful");
    });

    it("says there is nothing to activate on a fresh system", () => {
      const result = run(`nvfwupd ${TARGET} activate_fw -c PWR_CYCLE`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("No staged firmware to activate");
    });

    it("promotes staged firmware to the running version", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);
      const activate = run(`nvfwupd ${TARGET} activate_fw -c PWR_CYCLE`);
      expect(activate.exitCode).toBe(0);
      expect(activate.output).toContain("Firmware activation successful!");

      const after = run(`nvfwupd ${TARGET} show_version -p ${PKG}`);
      expect(after.output).toMatch(/HostBIOS_0\s+2\.1\.4\s+2\.1\.4\s+Yes/);
      expect(after.output).toMatch(/HostBMC_0\s+3\.52\.00\s+3\.52\.00\s+Yes/);
    });

    it("writes the new BMC version into cluster state for other tools", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);
      run(`nvfwupd ${TARGET} activate_fw -c PWR_CYCLE`);

      const node = useSimulationStore
        .getState()
        .cluster.nodes.find((n) => n.id === "dgx-00");
      expect(node?.bmc.firmwareVersion).toBe("3.52.00");
    });

    it("leaves other nodes untouched", () => {
      run(`nvfwupd ${TARGET} update_fw -p ${PKG} -y`);
      run(`nvfwupd ${TARGET} activate_fw -c PWR_CYCLE`);

      const other = useSimulationStore
        .getState()
        .cluster.nodes.find((n) => n.id === "dgx-01");
      expect(other?.bmc.firmwareVersion).toBe("3.47.00");
    });
  });

  describe("force_update", () => {
    it("requires a valid action", () => {
      const result = run(`nvfwupd ${TARGET} force_update`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("enable, disable, status");
    });

    it("reports the setting as off by default", () => {
      const result = run(`nvfwupd ${TARGET} force_update status`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ForceUpdate: false");
    });

    it("enables the setting and warns about downgrades", () => {
      const result = run(`nvfwupd ${TARGET} force_update enable`);
      expect(result.output).toContain("ForceUpdate: true");
      expect(result.output).toContain("downgrade");

      const status = run(`nvfwupd ${TARGET} force_update status -j`);
      const payload = JSON.parse(status.output);
      expect(
        payload.Output[0].HttpPushUriOptions.HttpPushUriApplyTime.ForceUpdate,
      ).toBe(true);
    });

    it("disables the setting again", () => {
      run(`nvfwupd ${TARGET} force_update enable`);
      const result = run(`nvfwupd ${TARGET} force_update disable`);
      expect(result.output).toContain("ForceUpdate: false");
    });
  });

  describe("other commands", () => {
    it("unpacks a package to a chosen directory", () => {
      const result = run(`nvfwupd unpack -p ${PKG} -o /tmp/fw`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("/tmp/fw/DGX_0005_250415.1.1.json");
    });

    it("creates update target files", () => {
      const result = run(`nvfwupd ${TARGET} make_upd_targets -o /tmp/t`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("/tmp/t/update_bmc.json");
    });

    it("runs a background copy", () => {
      const result = run(`nvfwupd ${TARGET} background_copy`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("BackgroundCopyStatus: Completed");
    });

    it("submits a factory reset", () => {
      const result = run(`nvfwupd ${TARGET} perform_factory_reset`);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Factory reset submitted");
    });

    it("needs an OS target for the in-band flint path", () => {
      const result = run(`nvfwupd ${TARGET} flint_update -v`);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-o ip=");
    });

    it("queries NIC firmware over the OS target", () => {
      const result = run(
        `nvfwupd ${TARGET} -o ip=10.0.0.10 user=root password=x flint_update -v`,
      );
      expect(result.exitCode).toBe(0);
      const node = useSimulationStore.getState().cluster.nodes[0];
      expect(result.output).toContain(node.hcas[0].firmwareVersion);
    });
  });
});
