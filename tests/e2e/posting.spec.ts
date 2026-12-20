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

const images = (page: Page) => page.getByLabel(/^Photos and videos/)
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
  await images(page).setInputFiles([png("a.png"), png("b.png")])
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

// a short video recorded in the browser, as there is no video file in the repo
async function webm(page: Page) {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement("canvas")
    canvas.width = 64
    canvas.height = 64
    const context = canvas.getContext("2d")!
    const recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: "video/webm" })
    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => chunks.push(event.data)
    const stopped = new Promise((resolve) => { recorder.onstop = resolve })
    recorder.start()
    for (let i = 0; i < 10; i++) {
      context.fillStyle = `hsl(${i * 36} 80% 50%)`
      context.fillRect(0, 0, 64, 64)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    recorder.stop()
    await stopped
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
  })
  return { name: "clip.webm", mimeType: "video/webm", buffer: Buffer.from(base64, "base64") }
}

test("uploads a video with a photo and shows both on the post", async ({ page }) => {
  await fillPost(page, "Donation", "Bike", "a kids' bike")
  await images(page).setInputFiles([png("a.png"), await webm(page)])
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
  await images(page).setInputFiles([png("a.png")])
  await images(page).setInputFiles([png("b.png"), png("c.png")])
  await expect(previews(page)).toHaveCount(3)
  await page.getByRole("button", { name: "Remove attachment" }).first().click()
  await expect(previews(page)).toHaveCount(2)

  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(card(page, "Rice").locator("img")).toHaveCount(2)
})

test("stops at 5 photos and videos", async ({ page }) => {
  await images(page).setInputFiles(Array.from({ length: 4 }, (_, i) => png(`${i}.png`)))
  await expect(images(page)).toBeEnabled()
  await images(page).setInputFiles([png("4.png"), png("5.png")])
  // the 6th is dropped and the input is disabled until one is removed
  await expect(previews(page)).toHaveCount(5)
  await expect(images(page)).toBeDisabled()
  await page.getByRole("button", { name: "Remove attachment" }).first().click()
  await expect(images(page)).toBeEnabled()
})

test("rejects an image of 5 MB or more", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await images(page).setInputFiles([{ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024) }])
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page.getByText("Photos must be under 5 MB and videos under 20 MB")).toBeVisible()
  await expect(page).toHaveURL("/post")
})

test("rejects a file that isn't an image", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await images(page).setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") }])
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
  await images(page).setInputFiles([png()])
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
