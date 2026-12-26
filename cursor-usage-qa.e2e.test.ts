import { mkdtemp, rm, cp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vitest";
import { BuiltinPluginLoader, resolveBuiltinPluginsRoot } from "./builtin/index.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { DaemonClient } from "../test-utils/daemon-client.js";

test("built-in Cursor report crosses the daemon and client on plan changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "cursor-usage-smoke-"));
  try {
    const dir = join(root, "cursor-usage-source");
    await cp(join(resolveBuiltinPluginsRoot(), "cursor-usage-source"), dir, { recursive: true });
    const index = join(dir, "index.server.ts");
    const plan = join(root, "plan.json");
    const original = await readFile(index, "utf8");
    const injected = original
      .replace("discover() : discoverSession(scope)", "discover(lookup) : Promise.resolve([])")
      .replace(
        "fetch: fetchUsage,",
        "fetch: (input) => fetchUsage(inputSchema.parse(input), fetchApi, lookup),",
      );
    await writeFile(
      index,
      `
      import { readFile } from "node:fs/promises";
      const lookup={platform:"linux",home:${JSON.stringify(root)},env:{CURSOR_ACCESS_TOKEN:"fixture-only"}};
      async function fetchApi(url,init) {
        if (init.headers.Authorization!=="Bearer fixture-only") throw new Error("account mismatch");
        if (url.endsWith("/GetPlanInfo")) {
          const planName=JSON.parse(await readFile(${JSON.stringify(plan)},"utf8"));
          if(planName==="offline") throw new TypeError("offline");
          return Response.json({planInfo:{planName}});
        }
        if(!url.endsWith("/GetCurrentPeriodUsage")) throw new Error("unexpected endpoint");
        return Response.json({planUsage:{totalPercentUsed:51,autoPercentUsed:100,apiPercentUsed:0},
                              billingCycleEnd:"2027-01-02T18:03:47.000Z"});
      }
      ${injected}
    `,
    );
    await writeFile(plan, JSON.stringify("Free"));
    const daemon = await createTestPaseoDaemon({
      pluginsEnabled: false,
      builtinPlugins: new BuiltinPluginLoader(root, ["cursor-usage-source"]),
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.22.4",
    });
    try {
      await client.connect();
      let firstId;
      for (const name of ["Free", "Hobby", "Pro", "offline"]) {
        await writeFile(plan, JSON.stringify(name));
        const entries = (await client.listUsageReports({ forceRefresh: true })).reports.filter(
          (e) => e.sourceId === "cursor",
        );
        expect(entries).toHaveLength(1);
        const entry = entries[0]!;
        firstId ??= entry.id;
        expect(entry.id).toEqual(firstId);
        if (entry.report.status !== "available") throw new Error(JSON.stringify(entry.report));
        const third = entry.report.windows.find((w) => w.id === "third_party_usage");
        console.log(
          "Cursor RPC",
          name,
          entry.report.status,
          "stable account",
          entry.id === firstId,
          JSON.stringify(third),
        );
        if (name === "Hobby" || name === "Free") {
          expect(third).toMatchObject({ usedPct: null, remainingPct: null, resetsAt: null });
          expect(entry.report.details?.[0]?.value).toBe("0%");
        } else {
          expect(third).toMatchObject({
            usedPct: 0,
            remainingPct: 100,
            resetsAt: "2027-01-02T18:03:47.000Z",
          });
        }
      }
    } finally {
      await client.close();
      await daemon.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
