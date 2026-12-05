import { test, expect, type Page } from "@playwright/test";

const UI_TIMEOUT = 30000;

/** Open the simulator with the welcome screen and guided tour already seen. */
async function openTerminal(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("ncp-aii-welcome-dismissed", "true");
    localStorage.setItem("ncp-aii-tour-simulator-seen", "true");
  });
  await page.goto("/");
  await page.waitForSelector('[data-testid="terminal"]', {
    timeout: UI_TIMEOUT,
  });
  await page.waitForTimeout(1200);
  await page.locator('[data-testid="terminal"]').click();
}

/** The text xterm.js is currently showing. */
async function terminalText(page: Page): Promise<string> {
  const text = await page
    .locator('[data-testid="terminal"] .xterm-rows')
    .textContent();
  return text ?? "";
}

async function runCommand(page: Page, command: string): Promise<string> {
  await page.keyboard.type(command, { delay: 10 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  return terminalText(page);
}

test.describe("firmware tools reached in band", () => {
  test("flint queries a switch by LID", async ({ page }) => {
    await openTerminal(page);

    const output = await runCommand(page, "flint -d lid-20 q");

    expect(output).not.toContain("command not found");
    expect(output).toContain("PSID");
    // The switch model follows the cluster's link rate, so assert the shape
    // of a firmware version rather than one architecture's value.
    expect(output).toMatch(/FW Version:\s*\d+\.\d+\.\d+/);
    expect(output).toMatch(/Board Name:\s*MQM\d+/);
  });

  test("mlxlink refuses a LID no device answers to", async ({ page }) => {
    await openTerminal(page);

    const output = await runCommand(page, "mlxlink -d lid-3 --show_module");

    // The old fallback answered for the local HCA and printed a cable here.
    expect(output).not.toContain("Module Info");
    expect(output).toContain("LID 3");
  });

  test("the LIDs ibswitches lists are the LIDs flint can open", async ({
    page,
  }) => {
    await openTerminal(page);

    const listed = await runCommand(page, "ibswitches");
    expect(listed).toContain("lid 10");
    expect(listed).toContain("lid 20");

    const queried = await runCommand(page, "flint -d lid-10 q");
    expect(queried).toContain("PSID");
  });
});
