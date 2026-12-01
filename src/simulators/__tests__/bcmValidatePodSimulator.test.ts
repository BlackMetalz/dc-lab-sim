import { describe, it, expect, beforeEach } from "vitest";
import { BcmValidatePodSimulator } from "../bcmValidatePodSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import type { ClusterConfig, DGXNode, GPU } from "@/types/hardware";

/** A node with the GPU count its system type specifies, all healthy. */
const makeNode = (id: string, overrides: Partial<DGXNode> = {}): DGXNode => {
  const gpus: GPU[] = Array.from({ length: 8 }, (_, index) => ({
    id: index,
    uuid: `GPU-${id}-${index}`,
    name: "NVIDIA H100 80GB HBM3",
    type: "H100-SXM",
    pciAddress: `0000:1${index}:00.0`,
    temperature: 45,
    powerDraw: 250,
    powerLimit: 700,
    memoryTotal: 81920,
    memoryUsed: 1024,
    utilization: 0,
    clocksSM: 1980,
    clocksMem: 2619,
    eccEnabled: true,
    eccErrors: {
      singleBit: 0,
      doubleBit: 0,
      aggregated: { singleBit: 0, doubleBit: 0 },
    },
    migMode: false,
    migInstances: [],
    nvlinks: [],
    healthStatus: "OK",
    xidErrors: [],
    persistenceMode: true,
  })) as GPU[];

  return {
    id,
    hostname: id,
    systemType: "DGX-H100",
    healthStatus: "OK",
    nvidiaDriverVersion: "535.129.03",
    cudaVersion: "12.2",
    gpus,
    hcas: [
      {
        id: 0,
        devicePath: "/dev/mst/mt4129_pciconf0",
        caType: "ConnectX-7",
        firmwareVersion: "28.39.1002",
        ports: [
          {
            portNumber: 1,
            state: "Active",
            physicalState: "LinkUp",
            rate: 400,
            lid: 1,
            guid: "0x1",
            linkLayer: "InfiniBand",
            errors: {
              symbolErrors: 0,
              linkDowned: 0,
              portRcvErrors: 0,
              portXmitDiscards: 0,
              portXmitWait: 0,
            },
          },
        ],
      },
    ],
    ...overrides,
  } as DGXNode;
};

const makeCluster = (nodes: DGXNode[]): ClusterConfig =>
  ({ nodes }) as ClusterConfig;

describe("BcmValidatePodSimulator", () => {
  let simulator: BcmValidatePodSimulator;

  beforeEach(() => {
    simulator = new BcmValidatePodSimulator();
  });

  const run = (cmd: string, cluster: ClusterConfig) =>
    simulator.execute(parse(cmd), {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
      cluster,
    } as unknown as CommandContext);

  const healthy = () => makeCluster([makeNode("dgx-00"), makeNode("dgx-01")]);

  it("passes a healthy POD", () => {
    const result = run("bcm-validate-pod", healthy());

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("checks passed");
  });

  it("uses the documented check layout", () => {
    const output = run("bcm-validate-pod", healthy()).output;

    expect(output).toContain("Checking slurm on head node:");
    expect(output).toContain(
      "Run: /cm/shared/apps/slurm/current/bin/sinfo --version",
    );
    expect(output).toContain("Checking ubuntu on head node:");
    expect(output).toContain("Run: /usr/bin/lsb_release -a");
    expect(output).toContain("Passed");
  });

  it("shows each command's output only with --verbose", () => {
    expect(run("bcm-validate-pod", healthy()).output).not.toContain(
      "slurm 23.02.7",
    );

    const verbose = run("bcm-validate-pod --verbose", healthy()).output;
    expect(verbose).toContain("slurm 23.02.7");
    expect(verbose).toContain("Distributor ID: Ubuntu");
  });

  it("checks the GPU and fabric state of the compute nodes", () => {
    const output = run("bcm-validate-pod", healthy()).output;

    for (const check of [
      "nvidia driver version",
      "gpu count",
      "gpu health",
      "nvidia fabric manager",
      "infiniband link state",
    ]) {
      expect(output, check).toContain(`Checking ${check} on`);
    }
  });

  it("fails and exits non-zero when a GPU is unhealthy", () => {
    const cluster = healthy();
    cluster.nodes[0].gpus[0].eccErrors = {
      singleBit: 0,
      doubleBit: 3,
      aggregated: { singleBit: 0, doubleBit: 3 },
    };

    const result = run("bcm-validate-pod", cluster);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Failed");
    expect(result.output).toContain("failed the health check");
  });

  it("fails when the compute nodes disagree about the driver", () => {
    const cluster = makeCluster([
      makeNode("dgx-00"),
      makeNode("dgx-01", { nvidiaDriverVersion: "550.54.15" }),
    ]);

    const result = run("bcm-validate-pod", cluster);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("do not agree on a driver version");
  });

  it("fails when a node is short of the GPUs its system type specifies", () => {
    const cluster = healthy();
    cluster.nodes[1].gpus = cluster.nodes[1].gpus.slice(0, 7);

    const result = run("bcm-validate-pod", cluster);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("expected 8 GPUs per node");
  });

  it("fails when an InfiniBand port is not Active", () => {
    const cluster = healthy();
    cluster.nodes[0].hcas[0].ports[0].state = "Down";

    const result = run("bcm-validate-pod", cluster);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("IB port(s) are not Active");
  });

  it("documents the module load step in its help", () => {
    const result = run("bcm-validate-pod --help", healthy());

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("module load bcm-post-install/");
    expect(result.output).toContain("--verbose");
  });
});
