/**
 * NCP-AII exam blueprint - single source of truth.
 *
 * Facts and domain names mirror the official NVIDIA certification page:
 * https://www.nvidia.com/en-us/learn/certification/ai-infrastructure-professional/
 *
 * Every domain label shown anywhere in the app should come from here so the
 * naming cannot drift again.
 */

export type ExamDomainId =
  | "domain1"
  | "domain2"
  | "domain3"
  | "domain4"
  | "domain5";

export interface ExamBlueprintDomain {
  id: ExamDomainId;
  /** Official blueprint section title. */
  name: string;
  /** Condensed label for chips, buttons and narrow columns. */
  shortName: string;
  /** Blueprint weight, percent. */
  weight: number;
  description: string;
  objectives: string[];
}

/** Published exam facts. NVIDIA does not publish a numeric cut score. */
export const EXAM_FACTS = {
  code: "NCP-AII",
  name: "NVIDIA Certified Professional - AI Infrastructure",
  questions: "70-75",
  durationMinutes: 120,
  durationLabel: "120 min",
  /** NVIDIA reports results as pass/fail only; there is no published percentage. */
  scoring: "Pass/Fail",
  priceLabel: "$400",
  language: "English",
  delivery: "Online, remote proctored",
  registrar: "Certiverse",
  registrationUrl:
    "https://www.certiverse.com/#/checkout/nvidia/store-exam/NCP-AII",
  validityYears: 2,
  recommendedExperience:
    "2-3 years deploying, configuring, and validating GPU-based servers and AI clusters",
  prerequisites: "None required",
  officialUrl:
    "https://www.nvidia.com/en-us/learn/certification/ai-infrastructure-professional/",
} as const;

export const EXAM_DOMAINS: Record<ExamDomainId, ExamBlueprintDomain> = {
  domain1: {
    id: "domain1",
    name: "Systems and Server Bring-Up",
    shortName: "Systems & Server Bring-Up",
    weight: 31,
    description:
      "Install GPU servers, validate hardware, cabling, power and cooling, and bring up BMC/OOB management",
    objectives: [
      "Describe the deployment and validation sequence for GPU-based servers",
      "Describe network topologies used in AI factories",
      "Perform initial configuration of BMC, out-of-band management, and TPM",
      "Upgrade firmware (including NVIDIA HGX systems) and detect firmware faults",
      "Validate power and cooling parameters",
      "Install GPU-based servers and physical GPUs",
      "Validate installed hardware and its operation under workloads",
      "Describe and validate cable types and transceivers",
      "Configure initial parameters for third-party storage",
    ],
  },
  domain2: {
    id: "domain2",
    name: "Physical Layer Management",
    shortName: "Physical Layer Management",
    weight: 5,
    description:
      "Configure BlueField network platforms and Multi-Instance GPU partitioning",
    objectives: [
      "Configure and manage a BlueField Network Platform",
      "Configure MIG (Multi-Instance GPU) for AI workloads",
      "Configure MIG for HPC workloads",
    ],
  },
  domain3: {
    id: "domain3",
    name: "Control Plane Installation and Configuration",
    shortName: "Control Plane Installation",
    weight: 19,
    description:
      "Install BCM and HA, the OS, cluster services, drivers, and the container stack",
    objectives: [
      "Install Base Command Manager, configure it, and verify high availability",
      "Install the operating system",
      "Install the cluster: configure categories, interfaces, and Slurm/Enroot/Pyxis",
      "Install, update, and remove NVIDIA GPU and DOCA drivers",
      "Install the NVIDIA Container Toolkit",
      "Demonstrate NVIDIA GPUs working under Docker",
      "Install the NGC CLI on hosts",
    ],
  },
  domain4: {
    id: "domain4",
    name: "Cluster Test and Verification",
    shortName: "Cluster Test & Verification",
    weight: 33,
    description:
      "Stress, benchmark and burn-in the cluster; verify fabric, firmware and storage",
    objectives: [
      "Run single-node stress tests",
      "Execute HPL",
      "Run single-node NCCL tests, including verifying the NVLink Switch",
      "Validate cables by signal quality and confirm cabling",
      "Confirm firmware and software on switches",
      "Confirm firmware and software on BlueField-3",
      "Confirm firmware on transceivers",
      "Run ClusterKit",
      "Run NCCL to verify east-west fabric bandwidth",
      "Perform NCCL, HPL, and NeMo burn-in runs",
      "Test storage",
    ],
  },
  domain5: {
    id: "domain5",
    name: "Troubleshooting and Optimization",
    shortName: "Troubleshooting & Optimization",
    weight: 12,
    description:
      "Isolate and replace faulty hardware, and optimize server and storage performance",
    objectives: [
      "Identify and troubleshoot hardware faults (GPU, fan, network card)",
      "Identify faulty cards, GPUs, and power supplies",
      "Replace faulty cards, GPUs, and power supplies",
      "Optimize performance on AMD and Intel servers",
      "Optimize storage",
    ],
  },
};

export const EXAM_DOMAIN_IDS = Object.keys(EXAM_DOMAINS) as ExamDomainId[];

/** `{ domain1: "Systems and Server Bring-Up", ... }` */
export const EXAM_DOMAIN_NAMES = Object.fromEntries(
  EXAM_DOMAIN_IDS.map((id) => [id, EXAM_DOMAINS[id].name]),
) as Record<ExamDomainId, string>;

/** Condensed labels for chips and buttons. */
export const EXAM_DOMAIN_SHORT_NAMES = Object.fromEntries(
  EXAM_DOMAIN_IDS.map((id) => [id, EXAM_DOMAINS[id].shortName]),
) as Record<ExamDomainId, string>;

/** `{ domain1: "Domain 1: Systems and Server Bring-Up", ... }` */
export const EXAM_DOMAIN_TITLES = Object.fromEntries(
  EXAM_DOMAIN_IDS.map((id, i) => [
    id,
    `Domain ${i + 1}: ${EXAM_DOMAINS[id].name}`,
  ]),
) as Record<ExamDomainId, string>;
