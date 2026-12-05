/**
 * The filesystem the terminal simulates.
 *
 * Both the `ls`/`cat` simulator and the terminal's tab completion read from
 * here, so completion can only ever offer a path that is actually there.
 * Paths that depend on the running cluster -- the MST and rshim device nodes
 * under /dev -- are added on top of this at request time.
 */

/** One `ls -l` row: mode, links, owner, group, size, date, name. */
export type DirectoryEntry = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

/** Fixed directory listings, keyed by absolute path. */
export const SIMULATED_DIRECTORIES: Record<string, DirectoryEntry[]> = {
  "/": [
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "bin"],
    ["drwxr-xr-x", "4", "root", "root", "4096", "Jan 10 12:00", "boot"],
    ["drwxr-xr-x", "18", "root", "root", "4200", "Jan 10 12:00", "dev"],
    ["drwxr-xr-x", "130", "root", "root", "12288", "Jan 10 12:00", "etc"],
    ["drwxr-xr-x", "3", "root", "root", "4096", "Jan 10 12:00", "home"],
    ["drwxr-xr-x", "22", "root", "root", "4096", "Jan 10 12:00", "lib"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "lib64"],
    ["drwx------", "2", "root", "root", "16384", "Jan 10 12:00", "lost+found"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "media"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "mnt"],
    ["drwxr-xr-x", "4", "root", "root", "4096", "Jan 10 12:00", "opt"],
    ["dr-xr-xr-x", "580", "root", "root", "0", "Jan 10 12:00", "proc"],
    ["drwx------", "6", "root", "root", "4096", "Jan 10 12:00", "root"],
    ["drwxr-xr-x", "32", "root", "root", "940", "Jan 10 12:00", "run"],
    ["drwxr-xr-x", "2", "root", "root", "12288", "Jan 10 12:00", "sbin"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "srv"],
    ["dr-xr-xr-x", "13", "root", "root", "0", "Jan 10 12:00", "sys"],
    ["drwxrwxrwt", "14", "root", "root", "4096", "Feb 12 08:15", "tmp"],
    ["drwxr-xr-x", "12", "root", "root", "4096", "Jan 10 12:00", "usr"],
    ["drwxr-xr-x", "14", "root", "root", "4096", "Jan 10 12:00", "var"],
  ],
  "/root": [
    ["-rw-r--r--", "1", "root", "root", "3106", "Jan 10 12:00", ".bashrc"],
    ["-rw-r--r--", "1", "root", "root", "161", "Jan 10 12:00", ".profile"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "scripts"],
    ["-rw-r--r--", "1", "root", "root", "2048", "Jan 10 12:00", "HPL.dat"],
  ],
  "/home/admin": [
    ["-rw-r--r--", "1", "admin", "admin", "3106", "Jan 10 12:00", ".bashrc"],
    ["-rw-r--r--", "1", "admin", "admin", "161", "Jan 10 12:00", ".profile"],
    ["drwxr-xr-x", "2", "admin", "admin", "4096", "Jan 10 12:00", "scripts"],
    ["-rw-r--r--", "1", "admin", "admin", "2048", "Jan 10 12:00", "HPL.dat"],
  ],
  "/root/scripts": [
    ["-rwxr-xr-x", "1", "root", "root", "1024", "Jan 10 12:00", "setup.sh"],
    ["-rwxr-xr-x", "1", "root", "root", "2048", "Jan 10 12:00", "backup.sh"],
  ],
  "/home/admin/scripts": [
    ["-rwxr-xr-x", "1", "admin", "admin", "1536", "Jan 10 12:00", "monitor.sh"],
  ],
  "/etc/slurm": [
    ["-rw-r--r--", "1", "root", "root", "1234", "Jan 10 12:00", "slurm.conf"],
    ["-rw-r--r--", "1", "root", "root", "512", "Jan 10 12:00", "gres.conf"],
    ["-rw-r--r--", "1", "root", "root", "256", "Jan 10 12:00", "cgroup.conf"],
  ],
  "/dev": [
    ["crw-rw-rw-", "1", "root", "root", "195,0", "Jan 10 12:00", "nvidia0"],
    ["crw-rw-rw-", "1", "root", "root", "195,1", "Jan 10 12:00", "nvidia1"],
    ["crw-rw-rw-", "1", "root", "root", "195,2", "Jan 10 12:00", "nvidia2"],
    ["crw-rw-rw-", "1", "root", "root", "195,3", "Jan 10 12:00", "nvidia3"],
    ["crw-rw-rw-", "1", "root", "root", "195,4", "Jan 10 12:00", "nvidia4"],
    ["crw-rw-rw-", "1", "root", "root", "195,5", "Jan 10 12:00", "nvidia5"],
    ["crw-rw-rw-", "1", "root", "root", "195,6", "Jan 10 12:00", "nvidia6"],
    ["crw-rw-rw-", "1", "root", "root", "195,7", "Jan 10 12:00", "nvidia7"],
    ["crw-rw-rw-", "1", "root", "root", "195,255", "Jan 10 12:00", "nvidiactl"],
    ["crw-rw-rw-", "1", "root", "root", "235,0", "Jan 10 12:00", "nvidia-uvm"],
  ],
  "/etc": [
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "apt"],
    ["-rw-r--r--", "1", "root", "root", "2981", "Jan 10 12:00", "bash.bashrc"],
    ["-rw-r--r--", "1", "root", "root", "367", "Jan 10 12:00", "hosts"],
    ["-rw-r--r--", "1", "root", "root", "14", "Jan 10 12:00", "hostname"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "network"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "nvidia"],
    ["-rw-r--r--", "1", "root", "root", "552", "Jan 10 12:00", "passwd"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "slurm"],
    ["-rw-r--r--", "1", "root", "root", "1722", "Jan 10 12:00", "sysctl.conf"],
  ],
  "/home": [
    ["drwxr-xr-x", "4", "admin", "admin", "4096", "Jan 10 12:00", "admin"],
  ],
  "/usr": [
    ["drwxr-xr-x", "2", "root", "root", "69632", "Jan 10 12:00", "bin"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "include"],
    ["drwxr-xr-x", "92", "root", "root", "4096", "Jan 10 12:00", "lib"],
    ["drwxr-xr-x", "12", "root", "root", "4096", "Jan 10 12:00", "local"],
    ["drwxr-xr-x", "2", "root", "root", "12288", "Jan 10 12:00", "sbin"],
    ["drwxr-xr-x", "160", "root", "root", "4096", "Jan 10 12:00", "share"],
  ],
  "/usr/bin": [
    ["-rwxr-xr-x", "1", "root", "root", "35312", "Jan 10 12:00", "bash"],
    ["-rwxr-xr-x", "1", "root", "root", "142848", "Jan 10 12:00", "grep"],
    ["-rwxr-xr-x", "1", "root", "root", "59160", "Jan 10 12:00", "less"],
    ["-rwxr-xr-x", "1", "root", "root", "14568", "Jan 10 12:00", "nvidia-smi"],
    ["-rwxr-xr-x", "1", "root", "root", "45896", "Jan 10 12:00", "python3"],
    ["-rwxr-xr-x", "1", "root", "root", "35312", "Jan 10 12:00", "vim"],
  ],
  "/var": [
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "cache"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "lib"],
    ["drwxrwxr-x", "14", "syslog", "adm", "4096", "Feb 12 08:15", "log"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "run"],
    ["drwxr-xr-x", "2", "root", "root", "4096", "Jan 10 12:00", "spool"],
    ["drwxrwxrwt", "2", "root", "root", "4096", "Jan 10 12:00", "tmp"],
  ],
  "/var/log": [
    ["-rw-r-----", "1", "syslog", "adm", "234567", "Feb 12 08:15", "syslog"],
    ["-rw-r-----", "1", "root", "adm", "123456", "Feb 12 08:15", "kern.log"],
    ["-rw-r-----", "1", "root", "adm", "345678", "Feb 12 08:15", "dmesg"],
    ["-rw-r-----", "1", "root", "adm", "67890", "Feb 12 08:15", "auth.log"],
    ["-rw-r-----", "1", "root", "adm", "45678", "Feb 12 08:15", "dpkg.log"],
  ],
};

/**
 * Every path `cat` can read. Tab completion offers these, and a test keeps
 * the two in step by reading each one back through the simulator.
 */
export const READABLE_FILE_PATHS: string[] = [
  "/etc/hostname",
  "/etc/hosts",
  "/etc/fstab",
  "/etc/nccl.conf",
  "/etc/docker/daemon.json",
  "/etc/nvidia-container-runtime/config.toml",
  "/etc/slurm/slurm.conf",
  "/etc/slurm/gres.conf",
  "/proc/driver/nvidia/version",
  "/proc/net/bonding/bond0",
  "/var/log/syslog",
  "/var/log/dmesg",
  "/var/log/kern.log",
  "/root/HPL.dat",
  "/root/scripts/setup.sh",
  "/root/scripts/backup.sh",
  "/home/admin/HPL.dat",
  "/home/admin/scripts/monitor.sh",
];
