import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { Window } from "happy-dom";
import {
  createMarkdownRenderer,
  type HeadConfig,
  type MarkdownEnv,
} from "vitepress";
import pkg from "../../package.json" with { type: "json" };
import config, { pageHead } from "../.vitepress/config.mts";
import {
  documentationVersion,
  documentationVersionPlugin,
  replaceVersionPlaceholder,
  transformVersionPlaceholder,
} from "../.vitepress/version.ts";
import {
  archivedDocumentation,
  documentationVersionLinks,
} from "../.vitepress/versions.ts";

const docsDirectory = new URL("..", import.meta.url).pathname;

async function collectMarkdownFiles(directory: string): Promise<string[]> {
  const files: string[] = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    // Older versions under versions/ are frozen and built on their own.
    if (entry.name === "node_modules" || entry.name === "versions") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectMarkdownFiles(path)));
    } else if (entry.name.endsWith(".md")) {
      files.push(path);
    }
  }

  return files;
}

function installBrowserGlobals() {
  // happy-dom's classes stand in for the browser's, so they are assigned as
  // plain properties instead of to the typed DOM globals.
  const window = new Window();
  Object.assign(globalThis, {
    window,
    document: window.document,
    navigator: window.navigator,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    SVGElement: window.SVGElement,
  });
}

async function testMermaidDiagrams() {
  installBrowserGlobals();
  const { default: mermaid } = await import("mermaid");
  const files = await collectMarkdownFiles(docsDirectory);
  let diagramCount = 0;

  for (const file of files) {
    const markdown = await readFile(file, "utf8");
    const diagrams = markdown.matchAll(/```mermaid\s*\n([\s\S]*?)```/g);

    for (const [index, match] of Array.from(diagrams).entries()) {
      await assert.doesNotReject(
        mermaid.parse(match[1]),
        `${relative(docsDirectory, file)} diagram ${index + 1} must contain valid Mermaid syntax`,
      );
      diagramCount += 1;
    }
  }

  assert(diagramCount > 0, "The documentation must contain a Mermaid diagram.");
  console.log(`Validated ${diagramCount} Mermaid diagrams.`);
}

async function testMermaidViewer() {
  const markdown = await createMarkdownRenderer("docs", config.markdown);
  const rendered = await markdown.render(`\`\`\`mermaid
graph TD
  A --> B
\`\`\``);

  assert(
    rendered.includes("<Mermaid"),
    `Mermaid fences must use the interactive viewer component. Received:\n${rendered}`,
  );
  assert(
    !rendered.includes('data-processed="false"'),
    "Mermaid fences must not use the legacy static renderer.",
  );
  console.log("Mermaid fences use the interactive zoom viewer.");
}

async function testImageViewer() {
  const markdown = await createMarkdownRenderer("docs", config.markdown);
  const rendered = await markdown.render("![A screenshot](./shot.png)");

  assert(
    /<ImageViewer alt="A screenshot"><img [^>]*alt="A screenshot"[^>]*><\/ImageViewer>/.test(
      rendered,
    ),
    `Images must open in the full-size viewer. Received:\n${rendered}`,
  );
  console.log("Images open in the full-size viewer.");
}

async function testDocumentationVersion() {
  assert.equal(documentationVersion, pkg.version);

  const source = `---
description: "Vault {{version}} documentation."
---

# Available in {{version}}

Vault v{{version}} is installed.

\`\`\`text
Version {{version}}
\`\`\`
`;

  const plugin = documentationVersionPlugin();
  assert.equal(plugin.transform, transformVersionPlaceholder);

  const result = transformVersionPlaceholder(
    source,
    "/docs/version-check.md?test",
  );
  assert(result);
  assert(!result.code.includes("{{version}}"));
  assert(result.code.includes(`Vault v${pkg.version} is installed.`));
  assert.equal(
    transformVersionPlaceholder(source, "/docs/version-check.vue"),
    null,
  );

  const env: Partial<MarkdownEnv> = {};
  const markdown = await createMarkdownRenderer("docs", config.markdown);
  const rendered = await markdown.render(result.code, env);

  assert.equal(
    env.frontmatter?.description,
    `Vault ${pkg.version} documentation.`,
  );
  assert(rendered.includes(`Available in ${pkg.version}`));
  assert(rendered.includes(`Vault v${pkg.version} is installed.`));
  assert(rendered.includes(`Version ${pkg.version}`));
  console.log(`Documentation placeholders resolve to ${pkg.version}.`);
}

async function testPageMetadata() {
  const markdown = await createMarkdownRenderer("docs", config.markdown);
  const files = await collectMarkdownFiles(docsDirectory);
  const titles = new Map<string, string>();
  const descriptions = new Map<string, string>();

  for (const file of files) {
    const page = relative(docsDirectory, file);
    const env: Partial<MarkdownEnv> = {};
    await markdown.render(
      replaceVersionPlaceholder(await readFile(file, "utf8")),
      env,
    );
    const { title, description, titleTemplate } = env.frontmatter ?? {};

    assert(
      typeof title === "string" && title,
      `${page} must set a title in its frontmatter`,
    );
    const fullTitle = titleTemplate === false ? title : `${title} · Vault`;
    assert(
      fullTitle.length <= 60,
      `${page} title is ${fullTitle.length} characters; keep it within 60`,
    );
    const descriptionLength =
      typeof description === "string" ? description.length : 0;
    assert(
      typeof description === "string" &&
        descriptionLength >= 100 &&
        descriptionLength <= 160,
      `${page} description is ${descriptionLength} characters; use 100 to 160`,
    );
    assert(
      !titles.has(title),
      `${page} repeats the title of ${titles.get(title)}`,
    );
    assert(
      !descriptions.has(description),
      `${page} repeats the description of ${descriptions.get(description)}`,
    );
    titles.set(title, page);
    descriptions.set(description, page);
  }

  console.log(`Checked titles and descriptions of ${files.length} pages.`);
}

async function testHeadTags() {
  const meta = (head: HeadConfig[], key: string) =>
    head.find(
      ([tag, attrs]) =>
        tag === "meta" && (attrs.property === key || attrs.name === key),
    )?.[1].content;
  const jsonLdOf = (head: HeadConfig[]) => {
    const script = head.find(
      ([, attrs]) => attrs.type === "application/ld+json",
    );
    assert(script?.length === 3, "The page must have a JSON-LD script.");
    return JSON.parse(script[2]);
  };

  const head = pageHead(
    {
      relativePath: "guide/quick-start.md",
      title: "Quick start",
      frontmatter: { description: "Install Vault." },
      lastUpdated: Date.UTC(2026, 9, 26),
    },
    "Quick start · Vault",
  );
  assert.equal(meta(head, "og:locale"), "en_US");
  assert.equal(meta(head, "og:title"), "Quick start · Vault");
  assert.equal(meta(head, "twitter:title"), "Quick start · Vault");
  assert.equal(meta(head, "article:modified_time"), "2026-10-26T00:00:00.000Z");

  const jsonLd = jsonLdOf(head);
  const [article, breadcrumbs] = jsonLd["@graph"];
  assert.equal(article.dateModified, "2026-10-26T00:00:00.000Z");
  assert.deepEqual(
    breadcrumbs.itemListElement.map((item: { name: string }) => item.name),
    ["Docs", "Guide", "Quick start"],
  );

  const home = pageHead(
    { relativePath: "index.md", title: "Vault", frontmatter: {} },
    "Vault",
  );
  const homeJsonLd = jsonLdOf(home);
  assert.equal(homeJsonLd["@graph"][1].softwareVersion, pkg.version);

  const notFound = pageHead(
    { relativePath: "404.md", isNotFound: true, title: "404", frontmatter: {} },
    "404 · Vault",
  );
  assert.deepEqual(notFound, [
    ["meta", { name: "robots", content: "noindex" }],
  ]);
  console.log("Head tags carry branded titles, dates, and breadcrumbs.");
}

async function testDocumentationVersions() {
  const links = documentationVersionLinks("v0.2 (latest)");
  assert.deepEqual(links[0], {
    text: "v0.2 (latest)",
    link: "https://docs.dopbase.com/",
    target: "_self",
    rel: "",
  });
  assert.equal(links.length, archivedDocumentation.length + 1);

  for (const version of archivedDocumentation) {
    assert.match(version.base, /^\/v\d+\.\d+\/$/);
    assert(
      links.some(
        (link) => link.link === `https://docs.dopbase.com${version.base}`,
      ),
      `${version.label} must be in the version menu`,
    );
    await assert.doesNotReject(
      access(join(docsDirectory, version.dir, ".vitepress/config.mts")),
      `${version.label} needs its own config in ${version.dir}/.vitepress`,
    );
  }

  assert(
    config.srcExclude?.includes("versions/**"),
    "The latest docs must not build the older versions as pages.",
  );
  console.log(
    `Version menu lists the latest docs and ${archivedDocumentation.length} older version(s).`,
  );
}

await testMermaidDiagrams();
await testMermaidViewer();
await testImageViewer();
await testDocumentationVersion();
await testPageMetadata();
await testHeadTags();
await testDocumentationVersions();
