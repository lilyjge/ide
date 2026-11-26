import { test, expect } from "@playwright/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { git } from "../../apps/server/src/repository.ts";
test("navigate real code, propose caching, implement and review", async ({
  page,
}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-browser-"));
  await fs.cp(path.resolve("fixtures/retrieval"), root + "/repo", {
    recursive: true,
  });
  await git(root + "/repo", ["init"]);
  await git(root + "/repo", ["add", "."]);
  await git(root + "/repo", [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "initial",
  ]);
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("BROWSER ERROR:", e.stack);
  });
  try {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: /See the system/ }),
    ).toBeVisible();
    await page.screenshot({ path: "test-results/welcome.png", fullPage: true });
    await page
      .getByRole("button", { name: "Open a repository", exact: true })
      .click();
    await page.getByLabel("Repository path").fill(root + "/repo");
    await page.getByRole("button", { name: "Open repository →" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Expand src", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Expand src", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Expand services", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Expand services", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Expand retrieval-service.ts",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Expand retrieval-service.ts", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Expand RetrievalService",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Expand RetrievalService", exact: true })
      .click();
    await page
      .locator(".react-flow__node")
      .filter({ has: page.locator(".node-title", { hasText: /^retrieve$/ }) })
      .click();
    await expect(
      page.getByRole("heading", { name: "retrieve", exact: true }),
    ).toBeVisible();
    await page.locator(".inspector .source-link").click();
    await expect(page.locator(".monaco-editor").first()).toBeVisible({
      timeout: 30000,
    });
    await page
      .getByRole("button", {
        name: "Discuss this code with Pi ↗",
        exact: true,
      })
      .click();
    await page
      .getByLabel("Message Pi")
      .fill("Explain this method and its dependencies.");
    await page.getByRole("button", { name: "Send →", exact: true }).click();
    await expect(page.locator(".agent-message").last()).toContainText(
      "grounded",
      { timeout: 30000 },
    );
    await page
      .getByRole("button", { name: "Code details", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Change plan · optional", exact: true })
      .click();
    await page
      .getByRole("button", { name: "+ Propose component", exact: true })
      .click();
    await page.getByLabel("Component name").fill("CacheService");
    await page
      .locator("#proposal-parent")
      .selectOption({ label: "services services" });
    await page
      .getByPlaceholder("src/services/cache-service.ts")
      .fill("src/services/cache-service.ts");
    await page
      .getByRole("button", { name: "Add proposed component", exact: true })
      .click();
    await expect(page.locator(".proposal-operations")).toContainText(
      "Add class CacheService",
    );
    const serviceNode = page.locator(".react-flow__node").filter({
      has: page.locator(".node-title", { hasText: /^RetrievalService$/ }),
    });
    const cacheNode = page.locator(".react-flow__node").filter({
      has: page.locator(".node-title", { hasText: /^CacheService$/ }),
    });
    await page
      .getByRole("button", { name: "+ Propose relationship", exact: true })
      .click();
    await page
      .getByLabel("From component")
      .selectOption((await serviceNode.getAttribute("data-id"))!);
    await page
      .getByLabel("To component")
      .selectOption((await cacheNode.getAttribute("data-id"))!);
    await expect(
      page.getByRole("dialog", { name: "Propose a relationship" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Add relationship", exact: true })
      .click();
    await expect(page.locator(".proposal-operations")).toContainText("(calls)");
    await page
      .getByLabel("Proposal instructions")
      .fill(
        "Cache normalized query results and expose invalidation. Preserve existing retrieval behavior.",
      );
    await page.getByLabel("Proposal instructions").blur();
    await page
      .getByRole("button", { name: "Implement proposal →", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Start implementation →" }).click();
    await expect(
      page.getByRole("button", { name: "Review task changes ↗" }).last(),
    ).toBeVisible({ timeout: 30000 });
    await expect(page.locator(".reconciliation").last()).toContainText(
      "present",
    );
    await page
      .getByRole("button", { name: "Review task changes ↗" })
      .last()
      .click();
    await expect(page.locator(".diff-summary")).toContainText("added");
    await expect(page.locator(".canvas-error")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Expand cache-service.ts", exact: true })
      .click();
    await page
      .locator(".react-flow__node")
      .filter({
        has: page.locator(".node-title", { hasText: /^CacheService$/ }),
      })
      .click();
    await expect(
      page.getByRole("heading", { name: "CacheService", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Code details", exact: true })
      .click();
    await page.locator(".inspector .source-link").click();
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await expect(
      page.locator(".monaco-diff-editor .line-insert").first(),
    ).toBeVisible();
    await page.screenshot({ path: "test-results/review.png", fullPage: true });
    expect(errors).toEqual([]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
