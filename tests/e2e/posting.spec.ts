import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"
import { card, choose, createUser, login, png, resetEmulators } from "./support"

test.beforeEach(async ({ page }) => {
  await resetEmulators()
  await login(page, await createUser("Alice", "Smith"))
  await page.goto("/post")
})

async function fillPost(page: Page, type: string, title: string, content: string) {
  await choose(page, page.getByRole("combobox"), type)
  await page.getByLabel("Title").fill(title)
  await page.getByLabel("Information").fill(content)
}

const mediaInput = (page: Page) => page.getByLabel(/^Photos and videos/)
const previews = (page: Page) => page.locator("form img, form video")

test("explains each post type", async ({ page }) => {
  await expect(page.getByText("Exchange: What you have to give, and what you want in return")).toBeVisible()
  await expect(page.getByText("Donation: The things you want to give away")).toBeVisible()
  await expect(page.getByText("Request: The things you need")).toBeVisible()
})

for (const type of ["Exchange", "Donation", "Request"]) {
  test(`creates a ${type.toLowerCase()} post and shows it on your profile`, async ({ page }) => {
    await fillPost(page, type, `My ${type}`, "Line one\nLine two")
    await page.getByRole("button", { name: "Post" }).click()
    await expect(page).toHaveURL("/profile")
    const post = card(page, `My ${type}`)
    await expect(post.getByText(type, { exact: true })).toBeVisible()
    await expect(post).toContainText("Line one\nLine two")
    await expect(post).toContainText(`Posted on ${new Date().toLocaleDateString("en-GB")}`)
  })
}

test("uploads images and shows them on the post", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await mediaInput(page).setInputFiles([png("a.png"), png("b.png")])
  await expect(previews(page)).toHaveCount(2)
  await page.getByRole("button", { name: "Post" }).click()

  await expect(page).toHaveURL("/profile")
  const pictures = card(page, "Rice").locator("img")
  await expect(pictures).toHaveCount(2)
  // served by the storage emulator, and actually loaded
  for (const picture of await pictures.all()) {
    await expect(picture).toHaveAttribute("src", /127\.0\.0\.1:9199/)
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
  }
})

// a 1 second vp8 clip of changing colors; webkit on windows can't play webm, so webkit needs linux like CI
const clip = {
  name: "clip.webm",
  mimeType: "video/webm",
  buffer: readFileSync(new URL("./fixtures/clip.webm", import.meta.url)),
}

test("uploads a video with a photo and shows both on the post", async ({ page }) => {
  await fillPost(page, "Donation", "Bike", "a kids' bike")
  await mediaInput(page).setInputFiles([png("a.png"), clip])
  await expect(page.locator("form video")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled()
  await page.getByRole("button", { name: "Post" }).click()

  await expect(page).toHaveURL("/profile")
  const post = card(page, "Bike")
  await expect(post.locator("img")).toHaveCount(1)
  const video = post.locator("video")
  await expect(video).toHaveAttribute("src", /127\.0\.0\.1:9199/)
  // served by the storage emulator, and actually playable
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0)
})

test("adds images picked one after another and can remove them", async ({ page }) => {
  await mediaInput(page).setInputFiles([png("a.png")])
  await mediaInput(page).setInputFiles([png("b.png"), png("c.png")])
  await expect(previews(page)).toHaveCount(3)
  await page.getByRole("button", { name: "Remove attachment" }).first().click()
  await expect(previews(page)).toHaveCount(2)

  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(card(page, "Rice").locator("img")).toHaveCount(2)
})

// chrome plays the clip whatever it is called, so this stands in for a small iphone video
test("converts a small .mov instead of uploading it as it is", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "other browsers may refuse the mislabelled clip")
  await mediaInput(page).setInputFiles({ ...clip, name: "clip.mov", mimeType: "video/quicktime" })
  const preview = page.locator("form video")
  await expect(preview).toHaveCount(1)
  const type = await preview.evaluate(async (element: HTMLVideoElement) => (await (await fetch(element.src)).blob()).type)
  expect(type).toMatch(/^video\/(mp4|webm)$/)
})

test("waits while the tab is hidden during compression, then finishes", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "other browsers may refuse the mislabelled clip")
  // playwright's tabs always count as visible, so hiding is simulated
  await page.evaluate(() => {
    const state = window as unknown as { setHidden: (hidden: boolean) => void }
    state.setHidden = (hidden) => {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true })
      document.dispatchEvent(new Event("visibilitychange"))
    }
  })
  await mediaInput(page).setInputFiles({ ...clip, name: "clip.mov", mimeType: "video/quicktime" })
  // hides the tab partway through
  await page.waitForFunction(() => {
    const percent = Number(document.body.innerText.match(/(\d+)%/)?.[1] ?? 0)
    if (percent < 10) return false
    ;(window as unknown as { setHidden: (hidden: boolean) => void }).setHidden(true)
    return true
  })
  // longer than the whole clip, so it would have finished if it had kept playing
  await page.waitForTimeout(2500)
  const preview = page.locator("form video")
  await expect(preview).toHaveCount(0)
  const hint = page.getByText("Keep this tab open")
  await expect(hint).toBeVisible()

  await page.evaluate(() => (window as unknown as { setHidden: (hidden: boolean) => void }).setHidden(false))
  await expect(preview).toHaveCount(1)
  await expect(hint).toHaveCount(0)
  // the wait isn't recorded; seeking past the end finds the length when the file doesn't store it
  const length = await preview.evaluate(async (element: HTMLVideoElement) => {
    const video = document.createElement("video")
    video.src = element.src
    await new Promise((resolve) => { video.onloadedmetadata = resolve })
    if (Number.isFinite(video.duration)) return video.duration
    await new Promise((resolve) => {
      video.ontimeupdate = resolve
      video.currentTime = Number.MAX_SAFE_INTEGER
    })
    return video.duration
  })
  expect(length).toBeGreaterThan(0.5)
  expect(length).toBeLessThan(2)
})

test("stops at 5 photos and videos", async ({ page }) => {
  await mediaInput(page).setInputFiles(Array.from({ length: 4 }, (_, i) => png(`${i}.png`)))
  await expect(mediaInput(page)).toBeEnabled()
  await mediaInput(page).setInputFiles([png("4.png"), png("5.png")])
  // the 6th is dropped and the input is disabled until one is removed
  await expect(previews(page)).toHaveCount(5)
  await expect(mediaInput(page)).toBeDisabled()
  await page.getByRole("button", { name: "Remove attachment" }).first().click()
  await expect(mediaInput(page)).toBeEnabled()
})

test("rejects an image of 5 MB or more", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await mediaInput(page).setInputFiles([{ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024) }])
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page.getByText("Photos must be under 5 MB and videos under 20 MB")).toBeVisible()
  await expect(page).toHaveURL("/post")
})

test("rejects a file that isn't a photo or video", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await mediaInput(page).setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") }])
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page.getByText("Photos must be under 5 MB and videos under 20 MB")).toBeVisible()
})

test("needs a type before posting", async ({ page }) => {
  await page.getByLabel("Title").fill("Rice")
  await page.getByLabel("Information").fill("2 bags of rice")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page).toHaveURL("/post")
})

test("posts only once when the button is pressed repeatedly", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await mediaInput(page).setInputFiles([png()])
  const post = page.getByRole("button", { name: "Post" })
  await post.click()
  await post.click({ force: true }).catch(() => {})
  await expect(page).toHaveURL("/profile")
  await expect(card(page, "Rice")).toHaveCount(1)
})

test("shows new posts to other users on the home page", async ({ page, browser }) => {
  await fillPost(page, "Request", "Blankets", "for winter")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page).toHaveURL("/profile")

  const other = await browser.newPage()
  await login(other, await createUser("Bob", "Jones"))
  const post = card(other, "Blankets")
  await expect(post.getByRole("link", { name: "Alice Smith" })).toBeVisible()
  await expect(post.getByRole("button", { name: "Gift" })).toBeVisible()
  await other.close()
})
