/**
 * Where every number in the demo cluster comes from.
 *
 * The rule this file enforces: a figure drawn in the Demo Cluster tab either
 * cites a page here, or it is marked `inferred` in the dataset. Nothing sits
 * in between. The RA (NVIDIA DGX SuperPOD reference architecture) is written
 * for one size of cluster; this demo is a different size, so a large part of
 * the model is arithmetic rather than quotation, and the two must stay
 * visibly apart.
 *
 * Quotes are short and verbatim so a reader can search the page for them.
 */

export type SourceRef =
  | "ra-index"
  | "ra-components"
  | "ra-fabrics"
  | "ra-management"
  | "q3400-manual"
  | "quantum-x800"
  | "sn5000-spec"
  | "sn2201-spec"
  | "hgx-b300-smc"
  | "derived";

export interface SourceEntry {
  /** Short name shown next to a figure. */
  label: string;
  /** Empty for `derived`, which has no page behind it. */
  url: string;
  /** Verbatim fragment, so the claim can be checked against the page. */
  quote?: string;
}

const RA_BASE =
  "https://docs.nvidia.com/dgx-superpod/reference-architecture/scalable-infrastructure-b300-xdr/latest";

export const SOURCES: Record<SourceRef, SourceEntry> = {
  "ra-index": {
    label: "DGX SuperPOD B300 XDR RA (RA-11339-001)",
    url: `${RA_BASE}/index.html`,
  },
  "ra-components": {
    label: "B300 XDR RA - Major Components, Table 7",
    url: `${RA_BASE}/components.html`,
    quote: "7 Control Plane Nodes with 4 OSFP (CX7/CX8) connectors each",
  },
  "ra-fabrics": {
    label: "B300 XDR RA - Network Fabrics",
    url: `${RA_BASE}/network-fabrics.html`,
    quote: "Each group of 72 nodes is rail-aligned",
  },
  "ra-management": {
    label: "B300 XDR RA - Management Servers",
    url: `${RA_BASE}/management-servers.html`,
    quote:
      "Base Command Manager in High Availability (HA): 2 Nodes, connects to Inband and OOB",
  },
  "q3400-manual": {
    label: "Q32xx / Q34xx XDR InfiniBand Switch Systems User Manual",
    url: "https://docs.nvidia.com/networking/display/XDRSwitchesUM/Introduction",
    quote: "144 ports at 800Gb/s across 72 OSFP cages",
  },
  "quantum-x800": {
    label: "NVIDIA Quantum-X800 InfiniBand Platform",
    url: "https://www.nvidia.com/en-us/networking/products/infiniband/quantum-x800",
  },
  "sn5000-spec": {
    label: "Spectrum-4 SN5000 2U Switch Systems - Specifications",
    url: "https://docs.nvidia.com/networking/display/SN5000/Specifications",
    quote: "Ports #1-64: 10/25/50/100/200/400GbE; Port #65-66: 1/10/25GbE",
  },
  "sn2201-spec": {
    label: "NVIDIA SN2000 series switches",
    url: "https://www.nvidia.com/content/dam/en-zz/Solutions/networking/br-sn2000-series.pdf",
  },
  "hgx-b300-smc": {
    label: "Supermicro NVIDIA AI Factory Solutions - HGX B300",
    url: "https://www.supermicro.com/datasheet/Datasheet_Supermicro_NVIDIA_AI_Factories_HGX_B300.pdf",
    quote: "Node Max Power Draw (Full Load) | 15kW",
  },
  derived: {
    label: "Derived in this model, not published",
    url: "",
  },
};

export const sourceUrl = (ref: SourceRef): string => SOURCES[ref].url;
