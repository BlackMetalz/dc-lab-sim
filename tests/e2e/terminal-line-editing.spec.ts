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

test.describe("Terminal line editing", () => {
  test("the arrow keys go back into the line to edit it", async ({ page }) => {
    await openTerminal(page);

    await page.keyboard.type("ipmitool", { delay: 20 });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("ZZ", { delay: 20 });
    await page.waitForTimeout(200);

    // Inserted at the caret, not appended at the end.
    expect(await terminalText(page)).toContain("ipmitoZZol");
  });

  test("backspace and delete act at the caret", async ({ page }) => {
    await openTerminal(page);

    await page.keyboard.type("ipmitool", { delay: 20 });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");

    await page.keyboard.press("Backspace");
    await page.waitForTimeout(150);
    expect(await terminalText(page)).toContain("ipmitol");

    await page.keyboard.press("Delete");
    await page.waitForTimeout(150);
    expect(await terminalText(page)).toContain("ipmitl");
  });

  test("Home and End move to each end of the line", async ({ page }) => {
    await openTerminal(page);

    await page.keyboard.type("ipmitool", { delay: 20 });
    await page.keyboard.press("Home");
    await page.keyboard.type("X", { delay: 20 });
    await page.waitForTimeout(150);
    expect(await terminalText(page)).toContain("Xipmitool");

    await page.keyboard.press("End");
    await page.keyboard.type("Y", { delay: 20 });
    await page.waitForTimeout(150);
    expect(await terminalText(page)).toContain("XipmitoolY");
  });

  test("an edited line still runs", async ({ page }) => {
    await openTerminal(page);

    // Type the command with a typo, then go back and fix it.
    await page.keyboard.type("ipmitool sol infoX", { delay: 15 });
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);

    const output = await terminalText(page);
    expect(output).toContain("Payload Port");
    expect(output).not.toContain("command not found");
  });
});

test.describe("Terminal path completion", () => {
  test("Tab walks down a path to a file and runs it", async ({ page }) => {
    await openTerminal(page);

    await page.keyboard.type("cat /proc/dri", { delay: 20 });
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    // A directory completes with a trailing slash, so the next Tab can go on.
    expect(await terminalText(page)).toContain("cat /proc/driver/");

    await page.keyboard.type("nvi", { delay: 20 });
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    expect(await terminalText(page)).toContain("/proc/driver/nvidia/version");

    await page.keyboard.press("Enter");
    await page.waitForTimeout(700);
    expect(await terminalText(page)).toContain("NVRM version:");
  });

  test("Tab offers the MST device nodes", async ({ page }) => {
    await openTerminal(page);

    await page.keyboard.type("mlxconfig -d /dev/ms", { delay: 20 });
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    expect(await terminalText(page)).toContain("/dev/mst/");

    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    expect(await terminalText(page)).toMatch(/mt\d+_pciconf0/);
  });
});
