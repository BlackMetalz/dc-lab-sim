/**
 * How much bigger this cluster can get, and what stops it first.
 *
 * A fabric drawing says what was bought. This says what was bought into:
 * every figure here comes from the free ports, spare rack units and kilowatts
 * already in the dataset, so it moves when the design does. The useful
 * answer is rarely the largest number on the page - it is which row is
 * smallest, and whether the next tidy size is reachable at all.
 */

import React from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import {
  fabricHeadroom,
  leafSwapOptions,
  powerGate,
  rackHeadroom,
  scalePaths,
  uniformityNote,
} from "@/utils/demoClusterAnalysis";
import { FABRIC_COLOR } from "@/utils/demoClusterPresentation";
import { COMPUTE_SPINE_COUNT, NODE_COUNT } from "@/data/demoCluster";

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <section className="space-y-2">
    <h3 className="text-[11px] text-gray-500 uppercase tracking-wider">
      {title}
    </h3>
    {children}
  </section>
);

export const HeadroomPanel: React.FC = () => {
  const fabrics = fabricHeadroom();
  const uniformity = uniformityNote();
  const racks = rackHeadroom();
  const swaps = leafSwapOptions();
  const paths = scalePaths();
  const gate = powerGate();

  const limit = fabrics.find((f) => f.bottleneck);
  const growHere = racks.reduce((a, b) => (b.byPower > a.byPower ? b : a));

  return (
    <div data-testid="headroom-panel" className="space-y-5">
      <Section title="How many more nodes fit">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500 border-b border-gray-800">
              <th className="text-left font-normal py-1.5">Fabric</th>
              <th className="text-left font-normal">Fills first</th>
              <th className="text-right font-normal">Free</th>
              <th className="text-right font-normal pr-1">Room for</th>
            </tr>
          </thead>
          <tbody>
            {fabrics.map((row) => (
              <tr
                key={row.fabric}
                className="border-b border-gray-900"
                title={row.reason}
              >
                <td className="py-1.5">
                  <span className="flex items-center gap-2">
                    <span
                      className="w-2 h-2 rounded-sm shrink-0"
                      style={{ background: FABRIC_COLOR[row.fabric] }}
                    />
                    <span
                      className={
                        row.bottleneck ? "text-yellow-500" : "text-gray-300"
                      }
                    >
                      {row.label}
                    </span>
                  </span>
                </td>
                <td className="text-gray-500">
                  {row.tightestSwitchId}
                  <span className="text-gray-700 ml-1.5">
                    {row.tightestModel}
                  </span>
                </td>
                <td className="text-right text-gray-400 tabular-nums">
                  {row.freePorts}
                </td>
                <td
                  className={`text-right pr-1 tabular-nums ${
                    row.bottleneck ? "text-yellow-500" : "text-gray-400"
                  }`}
                >
                  +{row.extraNodes}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {limit && (
          <p className="text-[11px] text-gray-400 leading-relaxed">
            The {limit.label.toLowerCase()} runs out first, at{" "}
            <span className="text-yellow-500">+{limit.extraNodes}</span>.{" "}
            {limit.reason} Everything else has room to spare, so the other
            numbers are not the answer to &ldquo;can we grow&rdquo; &mdash; the
            smallest one is.
          </p>
        )}
      </Section>

      <Section title="The next size that stays symmetrical">
        <div className="border border-yellow-800/40 bg-yellow-900/10 rounded-md p-3 space-y-1.5">
          <p className="text-[11px] text-gray-300 leading-relaxed">
            Uplinks have to divide evenly across the {COMPUTE_SPINE_COUNT}{" "}
            spines, so the tidy sizes are multiples of {COMPUTE_SPINE_COUNT}.
            The next one up from {NODE_COUNT} is{" "}
            <span className="text-white">{uniformity.nextUniformSize}</span>,
            which needs{" "}
            <span className="text-white">
              {uniformity.portsNeededPerLeaf} ports
            </span>{" "}
            on every leaf against the{" "}
            <span className="text-white">
              {uniformity.portsAvailablePerLeaf}
            </span>{" "}
            it has.
          </p>
          <p className="text-[11px] flex gap-1.5 text-yellow-600/90">
            <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
            <span>
              {uniformity.reachable
                ? "Reachable on the current leaf."
                : `Out of reach. ${NODE_COUNT} is the last symmetrical configuration this leaf supports.`}
              {uniformity.awkwardSizes.length > 0 && (
                <>
                  {" "}
                  {uniformity.awkwardSizes.join(", ")} would fit the ports but
                  not the arithmetic: {uniformity.awkwardSizes[0]} uplinks
                  across {COMPUTE_SPINE_COUNT} spines leaves one pair carrying
                  more than its neighbours, and adaptive routing cannot even
                  that out.
                </>
              )}
            </span>
          </p>
        </div>
      </Section>

      <Section title="Rack space against rack power">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500 border-b border-gray-800">
              <th className="text-left font-normal py-1.5">Rack</th>
              <th className="text-right font-normal">Free U</th>
              <th className="text-right font-normal">Now</th>
              <th className="text-right font-normal">Fits by U</th>
              <th className="text-right font-normal pr-1">By power</th>
            </tr>
          </thead>
          <tbody>
            {racks.map((rack) => (
              <tr key={rack.rackId} className="border-b border-gray-900">
                <td className="py-1.5 text-gray-300">{rack.label}</td>
                <td className="text-right text-gray-400 tabular-nums">
                  {rack.freeUnits}U
                </td>
                <td className="text-right text-gray-400 tabular-nums">
                  {rack.powerKw} kW
                </td>
                <td className="text-right text-gray-500 tabular-nums">
                  +{rack.byUnits}
                  <span className="text-gray-700 ml-1">
                    ({rack.powerIfFilled} kW)
                  </span>
                </td>
                <td
                  className={`text-right pr-1 tabular-nums ${
                    rack.byPower > 0 ? "text-nvidia-green" : "text-gray-600"
                  }`}
                >
                  +{rack.byPower}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[11px] text-gray-400 leading-relaxed">
          Spare rack units are not spare capacity. Every full rack has room for
          one more node and no power for it. The half-empty rack is where growth
          actually goes:{" "}
          <span className="text-nvidia-green">
            {growHere.label} takes +{growHere.byPower}
          </span>{" "}
          without passing what the other racks already draw &mdash; and a
          capacity plan drawn in rack units would have missed that.
        </p>
      </Section>

      <Section title="Decide the ceiling before the fibre goes in">
        <p className="text-[11px] text-gray-400 leading-relaxed">
          This choice is forced now whether or not anyone makes it. The leaf is
          where every node cable lands, so changing it later means re-pulling
          fibre from every node in every rack; the spine only has leaf cables on
          it, so growing that is a re-patch inside two network racks. Headroom
          is worth paying for on the leaf and rarely worth paying for on the
          spine.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {paths.map((path) => {
            const recommended = path.id === "leaf-headroom";
            return (
              <div
                key={path.id}
                data-testid={`scale-path-${path.id}`}
                className={`rounded-md p-3 space-y-2 border ${
                  recommended
                    ? "border-nvidia-green/50 bg-nvidia-green/5"
                    : "border-gray-800 bg-gray-900/40"
                }`}
              >
                <div>
                  <div className="text-xs text-gray-200 font-medium">
                    {path.title}
                  </div>
                  {recommended && (
                    <div className="text-[10px] text-nvidia-green mt-0.5">
                      usually the right trade
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-gray-400 leading-relaxed">
                  {path.stance}
                </p>

                <dl className="text-[11px] space-y-0.5">
                  <div className="flex justify-between gap-2">
                    <dt className="text-gray-600">Leaf</dt>
                    <dd className="text-gray-300 text-right">
                      8 x {path.leafModel}
                      <span className="text-gray-600 ml-1">
                        {path.leafPorts}p
                      </span>
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-gray-600">Spine</dt>
                    <dd className="text-gray-300 text-right">
                      {path.spineCount} x {path.spineModel}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-gray-600">Ceiling</dt>
                    <dd
                      className={`text-right ${
                        recommended ? "text-nvidia-green" : "text-gray-300"
                      }`}
                    >
                      {path.ceilingNodes} nodes
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-gray-600">Leaf idle at {NODE_COUNT}</dt>
                    <dd
                      className={`text-right ${
                        path.idleLeafPortsPct > 40
                          ? "text-yellow-600"
                          : "text-gray-300"
                      }`}
                    >
                      {path.idleLeafPortsPct}%
                    </dd>
                  </div>
                </dl>

                <div className="pt-1.5 border-t border-gray-800 space-y-1.5">
                  <p className="text-[11px] text-gray-400 leading-relaxed">
                    <span className="text-gray-600">Outgrowing it: </span>
                    {path.outgrowCost}
                  </p>
                  <p className="text-[11px] text-gray-500 leading-relaxed">
                    <span className="text-gray-600">Pick it if: </span>
                    {path.chooseIf}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        <p className="text-[11px] text-gray-400 leading-relaxed flex gap-1.5">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0 text-yellow-600" />
          <span>
            Settle the power question first. The cluster draws{" "}
            <span className="text-gray-200">{gate.todayKw} kW</span> today, and
            the ceilings above need{" "}
            {gate.ceilings
              .map((c) => `${c.nodeKw} kW at ${c.nodes}`)
              .join(", ")}{" "}
            in node draw alone, before cooling or anything in a network rack.
            Paying for leaf headroom the room can never power is buying a future
            that cannot happen &mdash; and switch capacity is the cheap part of
            this argument.
          </span>
        </p>
      </Section>

      <Section title="What a larger leaf would buy">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500 border-b border-gray-800">
              <th className="text-left font-normal py-1.5">Nodes</th>
              <th className="text-right font-normal">Ports / leaf</th>
              <th className="text-right font-normal">Spines</th>
              <th className="text-right font-normal pr-1">Node power</th>
            </tr>
          </thead>
          <tbody>
            {swaps.map((o) => (
              <tr key={o.nodes} className="border-b border-gray-900">
                <td className="py-1.5 text-gray-300 tabular-nums">
                  {o.nodes}
                  {o.nodes === 72 && (
                    <span className="text-nvidia-green ml-2 text-[10px]">
                      one RA scalable unit
                    </span>
                  )}
                </td>
                <td className="text-right text-gray-400 tabular-nums">
                  {o.portsPerLeaf}/{o.leafPorts}
                </td>
                <td className="text-right text-gray-400 tabular-nums">
                  {o.spinesQ3400} x Q3400
                </td>
                <td className="text-right pr-1 text-gray-400 tabular-nums">
                  {o.nodePowerKw} kW
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[11px] text-gray-400 leading-relaxed flex gap-1.5">
          <ArrowRight className="w-3 h-3 mt-0.5 shrink-0 text-gray-600" />
          <span>
            Q3400-RA leaves carry {NODE_COUNT} nodes on 60 of 144 ports, which
            looks wasteful until the alternative is costed: growing past this
            design on 64-port leaves means replacing all eight of them and
            re-pulling 240 fibres. Power moves faster than ports though &mdash;
            72 nodes is over a megawatt before a single switch is counted, and
            that is usually what stops a plan first.
          </span>
        </p>
      </Section>
    </div>
  );
};
