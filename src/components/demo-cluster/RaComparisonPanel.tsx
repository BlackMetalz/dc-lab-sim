/**
 * This cluster against the reference architecture, row by row.
 *
 * The useful column is the third one. Knowing that the RA says 64 leaves and
 * this says 8 is trivia; knowing that the leaf count follows the rail count
 * and not the node count is the thing that transfers to the next design.
 */

import React from "react";
import { raComparison } from "@/utils/demoClusterAnalysis";
import { SOURCES } from "@/data/demoClusterSources";

export const RaComparisonPanel: React.FC = () => (
  <div data-testid="ra-comparison-panel" className="space-y-3">
    {raComparison().map((row) => {
      const source = SOURCES[row.sourceRef];
      return (
        <div
          key={row.item}
          className="border border-gray-800 rounded-md p-3 bg-gray-900/40"
        >
          <div className="text-xs text-gray-200 font-medium mb-2">
            {row.item}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] mb-2">
            <div>
              <div className="text-gray-600 mb-0.5">This cluster</div>
              <div className="text-nvidia-green">{row.demo}</div>
            </div>
            <div>
              <div className="text-gray-600 mb-0.5">Reference architecture</div>
              <div className="text-gray-300">{row.ra}</div>
            </div>
          </div>
          <p className="text-[11px] text-gray-400 leading-relaxed">
            {row.reading}
          </p>
          {source.url && (
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-[10px] text-blue-400 hover:text-blue-300 mt-1.5 inline-block"
            >
              {source.label}
            </a>
          )}
        </div>
      );
    })}
  </div>
);
