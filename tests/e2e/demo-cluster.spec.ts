import { test, expect, type Page } from "@playwright/test";

const UI_TIMEOUT = 30000;

/** Open the Demo Cluster tab with the welcome screen already dismissed. */
async function openDemoCluster(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("ncp-aii-welcome-dismissed", "true");
    localStorage.setItem("ncp-aii-tour-demo-cluster-seen", "true");
  });
  await page.goto("/");

  // The welcome screen covers the nav on a first visit in some builds.
  const welcome = page.locator('[data-testid="welcome-screen"] button');
  if (await welcome.isVisible().catch(() => false)) {
    await welcome.click();
  }

  await page.locator('[data-testid="nav-demo-cluster"]').click();
  await page.waitForSelector('[data-testid="demo-cluster-svg"]', {
    timeout: UI_TIMEOUT,
  });
}

test.describe("Demo Cluster tab", () => {
  test("opens on the compute fabric and names the cluster", async ({
    page,
  }) => {
    await openDemoCluster(page);

    await expect(
      page.getByRole("heading", { name: "Demo cluster: 30x HGX B300" }),
    ).toBeVisible();
    await expect(page.getByText(/240 GPUs/)).toBeVisible();
    await expect(page.getByTestId("demo-fabric-compute")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("draws every fabric and the rack elevation without emptying the canvas", async ({
    page,
  }) => {
    await openDemoCluster(page);

    for (const fabric of [
      "compute",
      "storage",
      "in-band",
      "oob",
      "border",
      "racks",
    ]) {
      await page.getByTestId(`demo-fabric-${fabric}`).click();
      const svg = page.locator('[data-testid="demo-cluster-svg"]');
      await expect(svg.locator("rect").first()).toBeVisible();
      expect(await svg.locator("rect").count(), fabric).toBeGreaterThan(5);
    }
  });

  test("captions a mesh once rather than labelling every line", async ({
    page,
  }) => {
    await openDemoCluster(page);
    const svg = page.locator('[data-testid="demo-cluster-svg"]');

    await expect(
      svg.locator("text", { hasText: "8 x 6 full mesh" }),
    ).toHaveCount(1);
    // The same string must not also appear on each of the 48 lines.
    expect(await svg.locator("text", { hasText: "5x 800G" }).count()).toBe(1);
  });

  test("shows the port budget for whichever fabric is on screen", async ({
    page,
  }) => {
    await openDemoCluster(page);
    const panel = page.getByTestId("port-budget-panel");

    await expect(panel.getByText("Compute-Leaf-01")).toBeVisible();
    // 30 downlinks, 30 uplinks, 60 of 64 ports, 4 free.
    const leafRow = panel.locator("tr", { hasText: "Compute-Leaf-05" });
    await expect(leafRow).toContainText("60/64");

    await page.getByTestId("demo-fabric-storage").click();
    await expect(
      page.getByTestId("port-budget-panel").getByText("Storage-Leaf-A"),
    ).toBeVisible();
  });

  test("traces a user session through the firewall and marks the narrow hop", async ({
    page,
  }) => {
    await openDemoCluster(page);
    await page.getByTestId("demo-fabric-border").click();
    await page.getByTestId("demo-panel-trace").click();

    const panel = page.getByTestId("path-trace-panel");
    await panel
      .getByRole("button", { name: /corp-core to slurm-login-01/ })
      .click();

    await expect(panel.getByText(/Narrowest hop is/)).toBeVisible();
    // The hop list, not the two dropdowns that also carry these names.
    const hops = panel.locator("ol li");
    await expect(hops.first()).toContainText("corp-core");
    await expect(hops.first()).toContainText("ngfw-01");
    await expect(hops.last()).toContainText("slurm-login-01");
  });

  test("inspects a device and says where its figures come from", async ({
    page,
  }) => {
    await openDemoCluster(page);
    await page
      .getByTestId("port-budget-panel")
      .getByText("Compute-Leaf-01")
      .click();

    const inspector = page.getByTestId("demo-inspector");
    await expect(inspector.getByText("Q3200-RA")).toBeVisible();
    await expect(inspector.getByText(/ports used/)).toBeVisible();
  });

  test("counts the bill of materials and compares against the RA", async ({
    page,
  }) => {
    await openDemoCluster(page);

    await page.getByTestId("demo-panel-bom").click();
    await expect(
      page.getByTestId("cable-bom-panel").getByText(/physical links in total/),
    ).toBeVisible();

    await page.getByTestId("demo-panel-ra").click();
    const ra = page.getByTestId("ra-comparison-panel");
    await expect(ra.getByText("Storage fabric tiers")).toBeVisible();
    await expect(ra.getByText(/72 nodes per scalable unit/)).toBeVisible();
  });

  test("shift-click traces between two boxes", async ({ page }) => {
    await openDemoCluster(page);
    const svg = page.locator('[data-testid="demo-cluster-svg"]');

    // Select a rack, then shift-click a leaf: that pair becomes the trace.
    // The box is labelled "Rack 02"; the inspector gives its full name.
    await svg.locator('g[aria-label="Rack 02"]').click();
    const inspector = page.getByTestId("demo-inspector");
    await expect(inspector).toContainText("Compute rack 02");
    await expect(inspector).toContainText("60.2 kW");
    await expect(inspector).toContainText("node-05");

    await svg
      .locator('g[aria-label="Compute-Leaf-03"]')
      .click({ modifiers: ["Shift"] });

    // The view switches to the trace panel with those endpoints loaded.
    const panel = page.getByTestId("path-trace-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator("ol li").first()).toContainText(
      "Compute-Leaf-03",
    );
  });

  test("selecting a box on the traced path keeps the path visible", async ({
    page,
  }) => {
    await openDemoCluster(page);
    await page.getByTestId("demo-panel-trace").click();
    await page
      .getByTestId("path-trace-panel")
      .getByRole("button", { name: /node-07 to node-22/ })
      .click();

    const svg = page.locator('[data-testid="demo-cluster-svg"]');
    const leaf = svg.locator('g[aria-label="Compute-Leaf-01"]');
    // Compute-Leaf-01 carries rail 0, so it is on this path.
    await expect(leaf.locator("rect").first()).toHaveAttribute(
      "stroke",
      "#ffb020",
    );

    await leaf.click();
    // Still amber for the path, plus a white ring for the selection: the
    // two states have to coexist rather than overwrite each other.
    await expect(leaf.locator("rect").first()).toHaveAttribute(
      "stroke",
      "#ffb020",
    );
    await expect(leaf.locator('rect[stroke="#ffffff"]')).toHaveCount(1);
  });

  test("shows the headroom panel with the compute leaf as the limit", async ({
    page,
  }) => {
    await openDemoCluster(page);
    await page.getByTestId("demo-panel-headroom").click();

    const panel = page.getByTestId("headroom-panel");
    await expect(
      panel.getByText(/compute fabric runs out first/i),
    ).toBeVisible();
    await expect(
      panel.getByText(/last symmetrical configuration/),
    ).toBeVisible();
    await expect(panel.getByText("one RA scalable unit")).toBeVisible();

    // Three named strategies, with the middle one marked as the usual trade.
    await expect(panel.getByTestId("scale-path-fixed")).toBeVisible();
    await expect(
      panel
        .getByTestId("scale-path-leaf-headroom")
        .getByText("usually the right trade"),
    ).toBeVisible();
    await expect(panel.getByTestId("scale-path-full-su")).toContainText(
      "72 nodes",
    );
    await expect(
      panel.getByText(/Settle the power question first/),
    ).toBeVisible();
  });

  test("filters the diagram from the search box", async ({ page }) => {
    await openDemoCluster(page);

    await page.getByTestId("demo-cluster-search").fill("Compute-Spine");
    await expect(page.getByTestId("demo-cluster-svg")).toBeVisible();

    await page.getByLabel("Clear search").click();
    await expect(page.getByTestId("demo-cluster-search")).toHaveValue("");
  });

  test("states what the model does not claim to know", async ({ page }) => {
    await openDemoCluster(page);
    await expect(
      page.getByText("What this model does not claim to know"),
    ).toBeVisible();
    await expect(
      page.getByText(/30 nodes is not a scalable unit/),
    ).toBeVisible();
  });
});
