import assert from "node:assert/strict";
import ejs from "ejs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

async function renderEditor(): Promise<string> {
  return ejs.renderFile(path.join(process.cwd(), "src/views/pages/email-template-edit.ejs"), {
    title: "Edit template",
    appTitle: "RideMatrix Test",
    email: "operator@example.test",
    notice: "",
    error: "",
    template: { eventType: "airport_info", subjectTemplate: "Hi", bodyTemplate: "Body" },
    variables: { passengerName: "Passenger name", airportInfoUrl: "Airport page" },
    preview: { subject: "Hi", body: "Body" },
    csrfField: ""
  });
}

test("placeholders are buttons that copy and insert at the cursor", async (t) => {
  const html = await renderEditor();
  assert.match(html, /data-placeholder="\{\{passengerName\}\}"/);
  assert.match(html, /email-template-placeholders\.js/);

  const executablePath = process.env.CHROMIUM_PATH
    ?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    t.skip("Chromium executable not found");
    return;
  }
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      const copied: string[] = [];
      (window as unknown as { __copied: string[] }).__copied = copied;
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } },
        configurable: true
      });
    });
    await page.setContent(html.replace(/<link\b[^>]*>/g, "").replace(/<script\b[^>]*><\/script>/g, ""));
    await page.addScriptTag({ path: path.join(process.cwd(), "public/js/email-template-placeholders.js") });

    const button = page.locator('[data-placeholder="{{passengerName}}"]');
    await button.click();
    assert.equal(await button.textContent(), "Copied");
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied), ["{{passengerName}}"]);
    assert.equal(await page.locator("#bodyTemplate").inputValue(), "Body");

    await page.locator("#bodyTemplate").focus();
    await page.evaluate(() => (document.querySelector("#bodyTemplate") as HTMLTextAreaElement).setSelectionRange(4, 4));
    await page.locator('[data-placeholder="{{airportInfoUrl}}"]').click();
    assert.equal(await page.locator("#bodyTemplate").inputValue(), "Body{{airportInfoUrl}}");
  } finally {
    await browser.close();
  }
});
