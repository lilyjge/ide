import { test, expect } from "@playwright/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { git } from "../../apps/server/src/repository.ts";
test("navigate code, attach multiple components, implement through one chat and review", async ({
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
    const scene = page.locator(".react-flow__viewport");
    await page.waitForTimeout(350);
    const srcNode = page
      .locator(".react-flow__node")
      .filter({ has: page.locator(".node-title", { hasText: /^src$/ }) });
    const sourcePosition = await srcNode.evaluate(
      (element) => (element as HTMLElement).style.transform,
    );
    const body = await srcNode.locator(".node-title").boundingBox();
    const beforePan = await scene.getAttribute("style");
    await page.mouse.move(body!.x + 20, body!.y + 10);
    await page.mouse.down();
    await page.mouse.move(body!.x + 90, body!.y + 55, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => scene.getAttribute("style")).not.toBe(beforePan);
    expect(
      await srcNode.evaluate(
        (element) => (element as HTMLElement).style.transform,
      ),
    ).toBe(sourcePosition);
    const overview = page.locator(".react-flow__minimap");
    const overviewBox = await overview.boundingBox();
    const beforeOverview = await scene.getAttribute("style");
    await page.mouse.click(
      overviewBox!.x + overviewBox!.width * 0.75,
      overviewBox!.y + overviewBox!.height * 0.25,
    );
    await expect
      .poll(() => scene.getAttribute("style"))
      .not.toBe(beforeOverview);
    expect(
      await srcNode.evaluate(
        (element) => (element as HTMLElement).style.transform,
      ),
    ).toBe(sourcePosition);
    const beforeOverviewDrag = await scene.getAttribute("style");
    await page.mouse.move(overviewBox!.x + 40, overviewBox!.y + 40);
    await page.mouse.down();
    await page.mouse.move(overviewBox!.x + 60, overviewBox!.y + 50, {
      steps: 6,
    });
    await page.mouse.up();
    await expect
      .poll(() => scene.getAttribute("style"))
      .not.toBe(beforeOverviewDrag);
    const beforeOverviewZoom = (await scene.getAttribute("style"))!.match(
      /scale\(([^)]+)\)/,
    )![1];
    await page.mouse.move(overviewBox!.x + 50, overviewBox!.y + 40);
    await page.mouse.wheel(0, -150);
    await expect
      .poll(
        async () =>
          (await scene.getAttribute("style"))!.match(/scale\(([^)]+)\)/)![1],
      )
      .not.toBe(beforeOverviewZoom);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();

    await page.waitForTimeout(350);
    const zoomBefore = (await scene.getAttribute("style"))!.match(
      /scale\(([^)]+)\)/,
    )![1];
    const canvasBox = await page.locator(".react-flow").boundingBox();
    await page.mouse.move(canvasBox!.x + 80, canvasBox!.y + 80);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Control");
    await expect
      .poll(
        async () =>
          (await scene.getAttribute("style"))!.match(/scale\(([^)]+)\)/)![1],
      )
      .not.toBe(zoomBefore);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await page.waitForTimeout(350);
    await page.getByRole("checkbox", { name: "Move components" }).check();
    const movable = await srcNode.locator(".node-title").boundingBox();
    const positionBeforeMove = await srcNode.evaluate(
      (element) => (element as HTMLElement).style.transform,
    );
    const cameraBeforeMove = await scene.getAttribute("style");
    await page.mouse.move(movable!.x + 20, movable!.y + 10);
    await page.mouse.down();
    await page.mouse.move(movable!.x + 60, movable!.y + 40, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(() =>
        srcNode.evaluate((element) => (element as HTMLElement).style.transform),
      )
      .not.toBe(positionBeforeMove);
    expect(await scene.getAttribute("style")).toBe(cameraBeforeMove);
    await page.getByRole("checkbox", { name: "Move components" }).uncheck();
    await page.waitForTimeout(350);
    const camera = await scene.getAttribute("style");
    await page.getByRole("button", { name: "Expand src", exact: true }).click();
    await page.waitForTimeout(500);
    expect(await scene.getAttribute("style")).toBe(camera);
    await page
      .getByRole("button", { name: "Collapse src", exact: true })
      .click();
    await page.waitForTimeout(350);
    expect(await scene.getAttribute("style")).toBe(camera);
    await page.getByRole("button", { name: "Expand src", exact: true }).click();
    await page.waitForTimeout(350);
    expect(await scene.getAttribute("style")).toBe(camera);

    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Expand services", exact: true }),
    ).toBeVisible();
    const siblingPositions = () =>
      page
        .locator(".react-flow__node")
        .evaluateAll((elements) =>
          Object.fromEntries(
            elements.map((element) => [
              element.getAttribute("data-id"),
              (element as HTMLElement).style.transform,
            ]),
          ),
        );
    const beforeServiceExpansion = await siblingPositions();
    await page
      .getByRole("button", { name: "Expand services", exact: true })
      .click();
    await page.waitForTimeout(350);
    await page
      .getByRole("button", { name: "Collapse services", exact: true })
      .click();
    await page.waitForTimeout(350);
    expect(await siblingPositions()).toEqual(beforeServiceExpansion);
    await page
      .getByRole("button", { name: "Expand services", exact: true })
      .click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: "Expand retrieval-service.ts",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page
        .locator(".react-flow__node")
        .filter({
          has: page.locator(".node-title", {
            hasText: /^retrieval-service\.ts$/,
          }),
        })
        .locator(".node-caption"),
    ).toHaveText(
      "RetrievalService: Retrieves provider results and records normalized queries.",
    );
    await page
      .getByRole("button", { name: "Expand retrieval-service.ts", exact: true })
      .click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: "Expand RetrievalService",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page
        .locator(".react-flow__node")
        .filter({
          has: page.locator(".node-title", { hasText: /^RetrievalService$/ }),
        })
        .locator(".node-caption"),
    ).toHaveText("Retrieves provider results and records normalized queries.");
    await page
      .getByRole("button", { name: "Expand RetrievalService", exact: true })
      .click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await page
      .locator(".react-flow__node")
      .filter({ has: page.locator(".node-title", { hasText: /^retrieve$/ }) })
      .click();
    await expect(page.locator(".context-chips")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Add retrieve to chat", exact: true })
      .click();
    await expect(page.locator(".context-chips")).toContainText("retrieve");
    await page
      .getByRole("button", { name: "Code details", exact: true })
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
        name: "Attach to Pi chat ↗",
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
      .locator(".react-flow__node")
      .filter({
        has: page.locator(".node-title", { hasText: /^RetrievalService$/ }),
      })
      .locator(".node-title")
      .click();
    await expect(page.locator(".context-chips")).not.toContainText(
      "RetrievalService",
    );
    await page
      .getByRole("button", {
        name: "Add RetrievalService to chat",
        exact: true,
      })
      .click();
    await expect(page.locator(".context-chips")).toContainText(
      "RetrievalService",
    );
    await expect(page.locator(".context-chips")).toContainText("retrieve");
    await page
      .getByRole("button", { name: "＋ Attach code", exact: true })
      .click();
    await page.getByLabel("Find code to attach").fill("QueryRepository");
    await page
      .locator(".attachment-results label")
      .filter({ has: page.locator("strong", { hasText: /^QueryRepository$/ }) })
      .getByRole("checkbox")
      .check();
    await page.getByRole("button", { name: /Done ·/ }).click();
    await expect(page.locator(".context-chips")).toContainText(
      "RetrievalService",
    );
    await expect(page.locator(".context-chips")).toContainText(
      "QueryRepository",
    );
    await expect(page.locator(".context-chips")).toContainText("retrieve");
    await expect(page.locator(".workflow-guide")).toHaveCount(0);
    await expect(page.locator(".proposal-drawer")).toHaveCount(0);
    const implementationRequest = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/tasks") && request.method() === "POST",
    );
    await page
      .getByLabel("Message Pi")
      .fill(
        "Implement query caching with normalized queries and invalidation. Preserve retrieval behavior.",
      );
    await page.getByRole("button", { name: "Send →", exact: true }).click();
    expect(
      (await implementationRequest).postDataJSON().selectedIds,
    ).toHaveLength(3);
    await expect(
      page.getByRole("button", { name: "Review task changes ↗" }).last(),
    ).toBeVisible({ timeout: 30000 });

    await page
      .getByRole("button", { name: "Review task changes ↗" })
      .last()
      .click();
    await expect(page.locator(".diff-summary")).toContainText("added");
    await expect(page.locator(".canvas-error")).toHaveCount(0);
    await page.getByRole("button", { name: "Fit View", exact: true }).click();
    await page
      .getByRole("button", { name: "Expand cache-service.ts", exact: true })
      .click();
    await page
      .locator(".react-flow__node")
      .filter({
        has: page.locator(".node-title", { hasText: /^CacheService$/ }),
      })
      .click();
    await page
      .getByRole("button", { name: "Code details", exact: true })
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

test("switch between projects in a monorepo", async ({ page }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-projects-"));
  try {
    for (const name of ["first", "second"]) {
      await fs.mkdir(`${root}/apps/${name}`, { recursive: true });
      await fs.writeFile(
        `${root}/apps/${name}/tsconfig.json`,
        JSON.stringify({
          compilerOptions: { types: [], target: "ES2022" },
          include: ["*.ts"],
        }),
      );
      await fs.writeFile(
        `${root}/apps/${name}/index.ts`,
        `export function ${name}Feature() { return "${name}"; }`,
      );
    }
    await git(root, ["init"]);
    await page.goto("/");
    // The header switcher remains available while a workspace is restored.
    await page.locator(".repository-button").click();
    await page.getByLabel("Repository path").fill(root);
    await page.getByRole("button", { name: "Open repository →" }).click();
    await page
      .getByRole("button", { name: "apps/first/tsconfig.json →", exact: true })
      .click();
    await expect(page.getByLabel("TypeScript project")).toHaveValue(
      "apps/first/tsconfig.json",
    );
    await expect(
      page.getByLabel("TypeScript project").locator("option"),
    ).toHaveCount(2);
    await page
      .getByLabel("TypeScript project")
      .selectOption("apps/second/tsconfig.json");
    await expect(page.getByLabel("TypeScript project")).toHaveValue(
      "apps/second/tsconfig.json",
    );
    await page
      .getByRole("button", { name: "＋ Attach code", exact: true })
      .click();
    await page.getByLabel("Find code to attach").fill("secondFeature");
    await expect(page.locator(".attachment-results")).toContainText(
      "secondFeature",
    );
    await page.getByLabel("Find code to attach").fill("firstFeature");
    await expect(page.locator(".attachment-results label")).toHaveCount(0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
