import { expect, test, type Page } from "@playwright/test"
import { card, choose, createPost, createUser, login, resetEmulators, type TestUser } from "./support"

const here = { lat: 13.75, lng: 100.5 }
// roughly km north of here
const north = (km: number) => ({ lat: here.lat + km / 111.2, lng: here.lng })

const titles = (page: Page) => page.locator("[data-slot=card-content] p.font-semibold")
const searchButton = (page: Page) => page.getByRole("button", { name: "Search", exact: true })

async function searchTerms(page: Page, text: string) {
  await page.getByRole("searchbox").fill(text)
  await searchButton(page).click()
}

async function shareLocation(page: Page) {
  await page.context().grantPermissions(["geolocation"])
  await page.context().setGeolocation({ latitude: here.lat, longitude: here.lng })
}

let alice: TestUser

test.beforeEach(async () => {
  await resetEmulators()
  alice = await createUser("Alice", "Smith")
  await createPost(alice, "p1", { type: "exchange", title: "Old bike", content: "for a lamp", at: new Date(Date.UTC(2026, 10, 1)), location: north(80) })
  await createPost(alice, "p2", { type: "donation", title: "Rice", content: "2 bags", at: new Date(Date.UTC(2026, 10, 2)), location: north(3) })
  await createPost(alice, "p3", { type: "request", title: "Blankets", content: "or a warm LAMP", at: new Date(Date.UTC(2026, 10, 3)), location: north(20) })
  await createPost(alice, "p4", { type: "donation", title: "No location", content: "an older post", at: new Date(Date.UTC(2026, 10, 4)) })
})

test("finds posts by words in the title or content, whatever the case", async ({ page }) => {
  await page.goto("/")
  await searchTerms(page, "lamp")
  await expect(titles(page)).toHaveText(["Blankets", "Old bike"])
  await searchTerms(page, "LAMP bike")
  await expect(titles(page)).toHaveText(["Old bike"])
})

test("says when nothing matches, and an empty search shows every post again", async ({ page }) => {
  await page.goto("/")
  await searchTerms(page, "piano")
  await expect(page.getByText('No posts match "piano"')).toBeVisible()
  await expect(titles(page)).toHaveCount(0)
  await searchTerms(page, "   ")
  await expect(titles(page)).toHaveText(["No location", "Blankets", "Rice", "Old bike"])
  await searchTerms(page, "rice")
  await expect(titles(page)).toHaveText(["Rice"])
  await page.getByRole("button", { name: "Show all" }).click()
  await expect(titles(page)).toHaveCount(4)
})

test("finds a post that hasn't been scrolled to yet", async ({ page }) => {
  for (let i = 0; i < 25; i++) {
    await createPost(alice, `new${i}`, { title: `Post ${i}`, content: "x" })
  }
  await page.goto("/")
  await searchTerms(page, "bike")
  await expect(titles(page)).toHaveText(["Old bike"])
})

test("Near Me shows posts within the chosen distance, nearest first", async ({ page }) => {
  await shareLocation(page)
  await page.goto("/")
  await choose(page, page.getByRole("combobox", { name: "Search by" }), "Near Me")
  await searchButton(page).click()
  await expect(titles(page)).toHaveText(["Rice", "Blankets"])
  await expect(card(page, "Rice")).toContainText("About 3 km away")
  const distance = page.getByRole("combobox", { name: "Distance" })
  await choose(page, distance, "Within 5 km")
  await expect(titles(page)).toHaveText(["Rice"])
  await choose(page, distance, "Within 100 km")
  await expect(titles(page)).toHaveText(["Rice", "Blankets", "Old bike"])
  await expect(page.getByText("Posts without a location aren't included")).toBeVisible()
})

test("Near Me says when nothing is close enough", async ({ page }) => {
  await page.context().grantPermissions(["geolocation"])
  await page.context().setGeolocation({ latitude: 60, longitude: 10 })
  await page.goto("/")
  await choose(page, page.getByRole("combobox", { name: "Search by" }), "Near Me")
  await searchButton(page).click()
  await expect(page.getByText("No posts found within 25 km")).toBeVisible()
})

test("Near Me explains a denied location and keeps showing every post", async ({ page }) => {
  // answers like a browser whose user pressed Block
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_success, failure) =>
      failure?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: "" })
  })
  await page.goto("/")
  await choose(page, page.getByRole("combobox", { name: "Search by" }), "Near Me")
  await searchButton(page).click()
  await expect(page.getByRole("alert")).toContainText("Location permission is off")
  await expect(titles(page)).toHaveCount(4)
  await expect(searchButton(page)).toBeEnabled()
})

test("a new post is saved with its location and found by others nearby", async ({ page, browser }) => {
  await shareLocation(page)
  await login(page, alice)
  await page.goto("/post")
  await choose(page, page.getByRole("combobox"), "Donation")
  await page.getByLabel("Title").fill("Fresh bread")
  await page.getByLabel("Information").fill("baked today")
  await page.getByRole("button", { name: "Post" }).click()
  await expect(page).toHaveURL("/profile")

  const other = await browser.newPage()
  await shareLocation(other)
  await other.goto("/")
  await choose(other, other.getByRole("combobox", { name: "Search by" }), "Near Me")
  await searchButton(other).click()
  await expect(titles(other)).toHaveText(["Fresh bread", "Rice", "Blankets"])
  await other.close()
})
