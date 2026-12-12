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

const images = (page: Page) => page.getByLabel(/^Images/)
const previews = (page: Page) => page.locator("form img")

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

test("adds images picked one after another and can remove them", async ({ page }) => {
  await images(page).setInputFiles([png("a.png")])
  await images(page).setInputFiles([png("b.png"), png("c.png")])
  await expect(previews(page)).toHaveCount(3)
  await page.getByRole("button", { name: "Remove image" }).first().click()
  await expect(previews(page)).toHaveCount(2)

  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(card(page, "Rice").locator("img")).toHaveCount(2)
})

test("stops at 5 images", async ({ page }) => {
  await images(page).setInputFiles(Array.from({ length: 4 }, (_, i) => png(`${i}.png`)))
  await expect(images(page)).toBeEnabled()
  await images(page).setInputFiles([png("4.png"), png("5.png")])
  // the 6th is dropped and the input is disabled until one is removed
  await expect(previews(page)).toHaveCount(5)
  await expect(images(page)).toBeDisabled()
  await page.getByRole("button", { name: "Remove image" }).first().click()
  await expect(images(page)).toBeEnabled()
})

test("rejects an image of 5 MB or more", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await images(page).setInputFiles([{ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024) }])
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page.getByText("Images must be image files under 5 MB")).toBeVisible()
  await expect(page).toHaveURL("/post")
})

test("rejects a file that isn't an image", async ({ page }) => {
  await fillPost(page, "Donation", "Rice", "2 bags of rice")
  await images(page).setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") }])
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page.getByText("Images must be image files under 5 MB")).toBeVisible()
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
  await expect(post.getByRole("button", { name: "Send items" })).toBeVisible()
  await other.close()
})
