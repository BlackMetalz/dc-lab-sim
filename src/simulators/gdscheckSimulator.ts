/**
 * gdscheck - GPUDirect Storage platform check
 *
 * Ships with CUDA as /usr/local/cuda-x.y/tools/gdscheck.py. `gdscheck -p` is
 * the first thing run after installing GDS: it reports which filesystems the
 * installed stack can take the direct path on, the cuFile configuration in
 * force, whether each GPU supports GDS, and whether the platform as a whole
 * verifies.
 *
 * Modelled on section 16.9 of the GDS troubleshooting guide:
 *   https://docs.nvidia.com/gpudirect-storage/troubleshooting-guide/displaying-gds-nvidia-fs-driver-statistics.html
 *
 * The line that decides whether GDS is doing anything is
 * properties.use_compat_mode: with it true and no supported filesystem, every
 * cuFile read quietly falls back to POSIX, which gds_stats then counts in its
 * per-GPU posix column.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { DGXNode } from "@/types/hardware";

const GDS_RELEASE_VERSION = "1.9.1";
const NVIDIA_FS_VERSION = "2.20";
const LIBCUFILE_VERSION = "2.12";

/** Filesystems and transports, with whether this stack takes the direct path. */
const DRIVER_SUPPORT: [string, string][] = [
  ["NVMe", "Supported"],
  ["NVMeOF", "Supported"],
  ["SCSI", "Unsupported"],
  ["ScaleFlux CSD", "Unsupported"],
  ["NVMesh", "Unsupported"],
  ["DDN EXAScaler", "Supported"],
  ["IBM Spectrum Scale", "Unsupported"],
  ["NFS", "Unsupported"],
  ["BeeGFS", "Unsupported"],
  ["WekaFS", "Unsupported"],
  ["Userspace RDMA", "Unsupported"],
];

/**
 * cuFile configuration, as /etc/cufile.json would set it.
 *
 * cufile_stats is 3 rather than the guide's sample 0 so that this and
 * gds_stats agree: with it at 0 the library keeps no per-process counters and
 * gds_stats would have nothing to print.
 */
const CUFILE_CONFIGURATION: [string, string][] = [
  ["properties.use_compat_mode", "true"],
  ["properties.force_compat_mode", "false"],
  ["properties.gds_rdma_write_support", "true"],
  ["properties.use_poll_mode", "false"],
  ["properties.poll_mode_max_size_kb", "4"],
  ["properties.max_batch_io_size", "128"],
  ["properties.max_batch_io_timeout_msecs", "5"],
  ["properties.max_direct_io_size_kb", "16384"],
  ["properties.max_device_cache_size_kb", "131072"],
  ["properties.max_device_pinned_mem_size_kb", "33554432"],
  ["properties.posix_pool_slab_size_kb", "4 1024 16384"],
  ["properties.posix_pool_slab_count", "128 64 32"],
  ["properties.rdma_peer_affinity_policy", "RoundRobin"],
  ["properties.rdma_dynamic_routing", "0"],
  ["fs.generic.posix_unaligned_writes", "false"],
  ["fs.lustre.posix_gds_min_kb", "0"],
  ["fs.beegfs.posix_gds_min_kb", "0"],
  ["fs.weka.rdma_write_support", "false"],
  ["fs.gpfs.gds_write_support", "false"],
  ["profile.nvtx", "false"],
  ["profile.cufile_stats", "3"],
  ["miscellaneous.api_check_aggressive", "false"],
  ["execution.max_io_queue_depth", "128"],
  ["execution.max_io_threads", "4"],
  ["execution.parallel_io", "true"],
  ["execution.min_io_threshold_size_kb", "8192"],
  ["execution.max_request_parallelism", "4"],
];

export class GdscheckSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "gdscheck",
      version: GDS_RELEASE_VERSION,
      description: "GPUDirect Storage platform and configuration check",
      commands: [
        {
          name: "gdscheck",
          description:
            "Report whether this platform can take the direct storage-to-GPU path",
          usage: "gdscheck [-p] [-v] [-V] [-f FILE]",
          examples: [
            "gdscheck -p",
            "gdscheck -v",
            "gdscheck -f /mnt/pfs/x.bin",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    const node = this.resolveNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    if (this.hasAnyFlag(parsed, ["v"])) {
      return this.createSuccess(this.formatVersions());
    }

    if (this.hasAnyFlag(parsed, ["V"])) {
      return this.createSuccess(this.formatFsChecks());
    }

    const file = this.getFlagString(parsed, ["f"]);
    if (file) {
      return this.createSuccess(this.formatFileCheck(file));
    }

    if (this.hasAnyFlag(parsed, ["p"])) {
      return this.createSuccess(this.formatPlatformCheck(node));
    }

    return this.createError(this.formatHelp());
  }

  private banner(label: string): string {
    const rule = "=".repeat(label.length + 1);
    return ` ${rule}\n ${label}\n ${rule}\n`;
  }

  private formatPlatformCheck(node: DGXNode): string {
    let out = ` GDS release version: ${GDS_RELEASE_VERSION}\n`;
    out += ` nvidia_fs version:  ${NVIDIA_FS_VERSION} libcufile version: ${LIBCUFILE_VERSION}\n`;
    out += ` Platform: x86_64\n`;

    out += this.banner("ENVIRONMENT:");

    out += this.banner("DRIVER CONFIGURATION:");
    for (const [name, support] of DRIVER_SUPPORT) {
      out += ` ${name.padEnd(18)} : ${support}\n`;
    }
    out += ` --Mellanox PeerDirect : Enabled\n`;
    out += ` --rdma library        : Loaded (libcufile_rdma.so)\n`;
    out += ` --rdma devices        : Configured\n`;
    out += ` --rdma_device_status  : Up: ${node.hcas?.length ?? 0} Down: 0\n`;

    out += this.banner("CUFILE CONFIGURATION:");
    for (const [key, value] of CUFILE_CONFIGURATION) {
      out += ` ${key} : ${value}\n`;
    }

    out += this.banner("GPU INFO:");
    for (const gpu of node.gpus) {
      out +=
        ` GPU index ${gpu.id} ${gpu.name} bar:1 bar size (MiB):131072 ` +
        `supports GDS, IOMMU State: Disabled\n`;
    }

    out += this.banner("PLATFORM INFO:");
    out += ` IOMMU: disabled\n`;
    out += ` Nvidia Driver Info Status: Supported(Nvidia Open Driver Installed)\n`;
    out += ` Cuda Driver Version Installed:  12020\n`;
    out += ` Platform: ${node.systemType ?? "DGX"}, Arch: x86_64(Linux 5.15.0)\n`;
    out += ` Platform verification succeeded\n`;

    return out;
  }

  private formatVersions(): string {
    let out = ` GDS release version: ${GDS_RELEASE_VERSION}\n`;
    out += ` nvidia_fs version:  ${NVIDIA_FS_VERSION} libcufile version: ${LIBCUFILE_VERSION}\n`;
    out += ` cuFile library version check: OK\n`;
    out += ` nvidia-fs kernel module loaded: yes\n`;
    return out;
  }

  private formatFsChecks(): string {
    let out = this.banner("DRIVER CONFIGURATION:");
    for (const [name, support] of DRIVER_SUPPORT) {
      out += ` ${name.padEnd(18)} : ${support}\n`;
    }
    return out;
  }

  private formatFileCheck(file: string): string {
    // GDS needs a filesystem the driver supports; /mnt/pfs is the simulated
    // parallel filesystem, anything else falls back to the POSIX path.
    const onSupportedFs = file.startsWith("/mnt/pfs");

    let out = ` GDS file check: ${file}\n`;
    out += ` Filesystem type       : ${onSupportedFs ? "lustre" : "ext4"}\n`;
    out += ` GDS supported         : ${onSupportedFs ? "Yes" : "No"}\n`;
    if (!onSupportedFs) {
      out += ` \x1b[33mReads on this path use the POSIX compatibility mode, so GDS\n`;
      out += ` buys nothing here. Check gds_stats for a non-zero posix count.\x1b[0m\n`;
    }
    return out;
  }

  private formatHelp(): string {
    let out = `usage: gdscheck.py [-h] [-p] [-f FILE] [-v] [-V]\n\n`;
    out += `options:\n`;
    out += `  -h, --help  show this help message and exit\n`;
    out += `  -p          gds platform check\n`;
    out += `  -f FILE     gds file check\n`;
    out += `  -v          gds version checks\n`;
    out += `  -V          gds fs checks\n`;
    return out;
  }
}
