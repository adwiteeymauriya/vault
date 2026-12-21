import {
  ROOT_EMAIL,
  ROOT_PASSWORD,
  about,
  expect,
  step,
  test,
  useServer,
} from "../harness/index.ts";
import { openFromSidebar } from "./support.ts";

const app = useServer();

/** The Users page's own file, as Vite names it in the build. */
const USERS_PAGE = /\/assets\/Users\.page-[\w-]+\.js$/;

test(
  "a slow page shows a bar and marks the sidebar item until it opens",
  {
    tag: "@navigation",
    annotation: about(
      "While the next page's file is still downloading, the clicked sidebar item is marked at once and a thin bar shows along the top of the window. Both clear when the page opens.",
    ),
  },
  async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(USERS_PAGE, async (route) => {
      await held;
      await route.continue();
    });
    await app.signIn(page);

    await step("Click Users in the sidebar", async () => {
      await openFromSidebar(page, "Users");
    });
    await step("Users is marked and the bar shows", async () => {
      const users = page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Users", exact: true });
      await expect(users).toHaveAttribute("data-pending", "true");
      await expect(
        page.getByRole("progressbar", { name: "Loading page" }),
      ).toBeVisible();
      // The open page stays the current one until Users arrives.
      await expect(page).toHaveURL(/\/projects$/);
    });
    await step("The file arrives and Users opens", async () => {
      release();
      await expect(page).toHaveURL(/\/users$/);
      await expect(
        page.getByRole("progressbar", { name: "Loading page" }),
      ).toBeHidden();
      await expect(
        page
          .getByRole("navigation", { name: "Primary" })
          .getByRole("link", { name: "Users", exact: true }),
      ).toHaveAttribute("aria-current", "page");
    });
  },
);

test(
  "a page whose file can't be downloaded reloads once, then offers Try again",
  {
    tag: "@navigation",
    annotation: about(
      "When a page's file fails to load, the console reloads once at that address. If it still fails, a dialog says the page didn't load. Nothing else is on screen then, so it offers only Try again and Escape doesn't close it. It never reloads in a loop, and Try again opens the page once the file is back.",
    ),
  },
  async ({ page }) => {
    let broken = true;
    let downloads = 0;
    await page.route(USERS_PAGE, (route) => {
      downloads++;
      return broken ? route.abort() : route.continue();
    });
    const notice = () =>
      page.getByRole("dialog", { name: "This page didn't load" });
    await app.signIn(page);

    await step("Click Users while its file can't be downloaded", async () => {
      await openFromSidebar(page, "Users");
    });
    await step("After one reload, This page didn't load is shown", async () => {
      await expect(notice()).toBeVisible();
      await expect(notice()).toContainText("Check your connection");
      await expect(page).toHaveURL(/\/users$/);
    });
    await step("Only Try again is offered, and Escape keeps it", async () => {
      await expect(
        notice().getByRole("button", { name: "Close", exact: true }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(notice()).toBeVisible();
    });
    await step("It doesn't reload in a loop", async () => {
      const before = downloads;
      await page.waitForTimeout(1_000);
      expect(downloads - before).toBe(0);
      await expect(notice()).toBeVisible();
    });
    await step("Try again opens Users once the file is back", async () => {
      broken = false;
      await notice().getByRole("button", { name: "Try again" }).click();
      await expect(page).toHaveURL(/\/users$/);
      await expect(
        page.getByRole("heading", { name: "Users", exact: true }),
      ).toBeVisible();
      await expect(notice()).toBeHidden();
    });
  },
);

test(
  "with the server out of reach, a page that can't load leaves the current one open",
  {
    tag: "@navigation",
    annotation: about(
      "When neither the page's file nor the server answers, Vault doesn't reload into the browser's error page. The dialog shows over the page that is open, and Close keeps the person there.",
    ),
  },
  async ({ page }) => {
    // Blocked from the start, so the background download can't fetch it.
    await page.route(USERS_PAGE, (route) => route.abort());
    // The check that the server is there before a reload.
    await page.route(/\/users$/, (route) =>
      route.request().method() === "HEAD" ? route.abort() : route.continue(),
    );
    const notice = () =>
      page.getByRole("dialog", { name: "This page didn't load" });
    await app.signIn(page);

    await step("Click Users", async () => {
      await openFromSidebar(page, "Users");
    });
    await step("This page didn't load shows over Projects", async () => {
      await expect(notice()).toBeVisible();
      await expect(page).toHaveURL(/\/projects$/);
    });
    await step("Close keeps Projects open", async () => {
      await notice()
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await expect(notice()).toBeHidden();
      await expect(page).toHaveURL(/\/projects$/);
      await expect(
        page.getByRole("heading", { name: "Projects", exact: true }),
      ).toBeVisible();
    });
  },
);

test(
  "the Sign in button stays busy until the next page opens",
  {
    tag: "@auth",
    annotation: about(
      "After the password is accepted, Sign in keeps its spinner while the Projects page is still downloading, so a slow network never looks like a click that did nothing.",
    ),
  },
  async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/assets\/Projects\.page-[\w-]+\.js$/, async (route) => {
      await held;
      await route.continue();
    });

    await step("Sign in as root", async () => {
      await page.goto("/login");
      await page.getByLabel("Email").fill(ROOT_EMAIL);
      await page.getByLabel("Password", { exact: true }).fill(ROOT_PASSWORD);
    });
    await step("Sign in stays busy while Projects downloads", async () => {
      const signIn = page.getByRole("button", { name: "Sign in" });
      await signIn.click();
      await expect(signIn).toBeDisabled();
      await expect(page).toHaveURL(/\/login/);
    });
    await step("Projects opens once its file arrives", async () => {
      release();
      await expect(page).toHaveURL(/\/projects$/);
    });
  },
);

test(
  "pointing at a sidebar item starts downloading its page",
  {
    tag: "@navigation",
    annotation: about(
      "Hovering a sidebar item downloads its page before the click, so the click opens it at once. Background loading is off here, as it is for a browser that asks to save data, so only the hover can start the download.",
    ),
  },
  async ({ page }) => {
    // Turn off the background download so only the hover can start it.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: { saveData: true },
        configurable: true,
      });
    });
    await app.signIn(page);
    const audit = page.waitForRequest(/\/assets\/Audit\.page-[\w-]+\.js$/);

    await step("Point at Audit log in the sidebar", async () => {
      await page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Audit log", exact: true })
        .hover();
    });
    await step("Its page downloads before any click", async () => {
      await audit;
      await expect(page).toHaveURL(/\/projects$/);
    });
  },
);

test(
  "a slow start shows the bar while Vault asks who is signed in",
  {
    tag: "@navigation",
    annotation: about(
      "On a cold start the first thing Vault does is ask the server about setup and the session. Over a slow network the bar shows during that wait, before any page has opened.",
    ),
  },
  async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/v1/bootstrap/**", async (route) => {
      await held;
      await route.continue();
    });

    await step("Open Projects with the first request held", async () => {
      await page.goto("/projects", { waitUntil: "domcontentloaded" });
    });
    await step("The bar shows while the request waits", async () => {
      await expect(
        page.getByRole("progressbar", { name: "Loading page" }),
      ).toBeVisible();
    });
    await step("The answer arrives and the bar goes", async () => {
      release();
      await expect(page).toHaveURL(/\/login/);
      await expect(
        page.getByRole("progressbar", { name: "Loading page" }),
      ).toBeHidden();
    });
  },
);
