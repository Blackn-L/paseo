import { test, expect } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedSidebarFooterPreferences } from "../support/helpers/sidebar-nav-settings";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  openCompactSidebar,
  openUsageFromItem,
  refreshAllUsage,
  seedUsagePins,
  showUsageAs,
  usageModal,
} from "../support/helpers/usage-sidebar-item";
import { UsageReportEntrySchema } from "@getpaseo/protocol/messages";
import { fetchUsage } from "../../../../plugins/cursor-usage-source/server/usage";
import { readFileSync } from "node:fs";
import path from "node:path";

const stage = process.env.CURSOR_QA_STAGE!;
const directory = process.env.CURSOR_QA_OUT!;
const icon = readFileSync(path.resolve("../../plugins/cursor-usage-source/icon.svg"), "utf8");
const access = { env: { CURSOR_ACCESS_TOKEN: "fixture-only" } };
async function cursorEntry(planName: string) {
  const report = await fetchUsage(
    { store: "env", locator: "CURSOR_ACCESS_TOKEN" },
    async (url, init) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-only");
      if (String(url).endsWith("/GetPlanInfo")) {
        return Response.json({ planInfo: { planName } });
      }
      expect(String(url)).toContain("/GetCurrentPeriodUsage");
      return Response.json({
        planUsage: { totalPercentUsed: 51, autoPercentUsed: 100, apiPercentUsed: 0 },
        billingCycleEnd: new Date(Date.now() + 3 * 86400000).toISOString(),
      });
    },
    access,
  );
  return UsageReportEntrySchema.parse({
    id: "cursor:qa",
    account: {},
    sourceId: "cursor",
    sourceLabel: "Cursor",
    icon,
    fetchedAt: new Date().toISOString(),
    report,
  });
}

for (const width of [1440, 390]) {
  test("Cursor usage at " + width, async ({ page }) => {
    test.setTimeout(120000);
    const free = await cursorEntry("Free");
    const paid = await cursorEntry("Pro");
    const usage = await installUsageReportsFixture(page, {
      lists: [(req) => [req.forceRefresh ? paid : free]],
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
    await seedUsagePins(page, [
      { sourceId: "cursor", windowId: "plan_usage" },
      { sourceId: "cursor", windowId: "third_party_usage" },
    ]);
    await gotoAppShell(page);
    if (width === 390) await openCompactSidebar(page);
    await openUsageFromItem(page);
    const card = usageModal(page).getByTestId("usage-report-cursor:qa");
    const third = card.getByRole("checkbox", { name: /^Pin Cursor Third Party/ });
    await expect(third).toBeChecked();
    const checked = stage === "after";
    console.log(width, "Free", await third.getAttribute("aria-label"));
    if (checked) {
      await expect(third).toContainText(/unavailable/i);
      await expect(third).not.toContainText(/%|resets/i);
      await expect(card).toContainText(/aggregate/i);
      await expect(card).toContainText(/0%/);
    } else {
      await expect(third).toContainText("0% used");
    }
    await card.screenshot({
      path: path.join(directory, stage + "-" + width + ".png"),
      animations: "disabled",
    });
    await showUsageAs(page, "remaining");
    await expect(card).toContainText("49% left");
    console.log(width, "Free remaining", await third.getAttribute("aria-label"));
    if (checked) await expect(third).not.toContainText(/%|resets/i);
    else await expect(third).toContainText("100% left");
    await card.screenshot({
      path: path.join(directory, stage + "-left-" + width + ".png"),
      animations: "disabled",
    });
    const count = usage.listRequests().length;
    await refreshAllUsage(page);
    await usage.waitForListRequests(count + 1);
    await expect(third).toContainText("100% left");
    await expect(third).toBeChecked();
    await card.screenshot({
      path: path.join(directory, stage + "-pro-" + width + ".png"),
      animations: "disabled",
    });
    console.log(width, "Pro remaining", await third.getAttribute("aria-label"));
  });
}
