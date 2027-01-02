import { expect, test } from "@playwright/test"
import { card, createPost, createUser, login, resetEmulators } from "./support"

test.beforeEach(resetEmulators)

test.describe("home feed", () => {
  test("shows signed out visitors every post, without author names", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    await createPost(alice, "p1", { title: "Rice", content: "2 bags of rice" })
    await page.goto("/")
    const post = card(page, "Rice")
    await expect(post).toContainText("2 bags of rice")
    await expect(post.getByRole("link", { name: "Member" })).toBeVisible()
  })

  test("shows each post's author, type and action, newest first, without your own", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    const bob = await createUser("Bob", "Jones")
    await createPost(alice, "p1", { type: "exchange", title: "Old bike", content: "for a lamp", at: new Date(Date.UTC(2026, 10, 1)) })
    await createPost(alice, "p2", { type: "donation", title: "Rice", content: "2 bags", at: new Date(Date.UTC(2026, 10, 2)) })
    await createPost(alice, "p3", { type: "request", title: "Blankets", content: "for winter", at: new Date(Date.UTC(2026, 10, 3)) })
    await createPost(bob, "p4", { title: "Bob's own post", content: "mine" })
    await login(page, bob)

    await expect(page.locator("[data-slot=card-title]")).toHaveText(["Alice Smith", "Alice Smith", "Alice Smith"])
    await expect(page.getByText("Bob's own post")).toBeHidden()

    const titles = page.locator("[data-slot=card-content] p.font-semibold")
    await expect(titles).toHaveText(["Blankets", "Rice", "Old bike"])
    await expect(card(page, "Old bike")).toContainText("Posted on 01/11/2026")
    for (const [title, type, action] of [
      ["Old bike", "Exchange", "Accept trade"],
      ["Rice", "Donation", "Accept donation"],
      ["Blankets", "Request", "Gift"],
    ]) {
      await expect(card(page, title).getByText(type, { exact: true })).toBeVisible()
      await expect(card(page, title).getByRole("button", { name: action })).toBeVisible()
      await expect(card(page, title).getByRole("button", { name: "Decline" })).toBeVisible()
    }
  })

  test("loads 20 posts at a time while scrolling, without repeats, until there are none left", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    for (let i = 0; i < 45; i++) {
      // several posts share a timestamp, also across the edge of a batch
      await createPost(alice, `p${i}`, { title: `Post ${i}`, content: "x", at: new Date(Date.UTC(2026, 10, 1, 0, Math.floor(i / 10))) })
    }
    await page.goto("/")
    const cards = page.locator("[data-slot=card]")
    await expect(cards).toHaveCount(20)
    await expect(page.getByText("Post 0", { exact: true })).toBeHidden()

    await cards.last().scrollIntoViewIfNeeded()
    await expect(cards).toHaveCount(40)
    await cards.last().scrollIntoViewIfNeeded()
    await expect(cards).toHaveCount(45)
    await expect(page.getByRole("status")).toBeHidden()

    const titles = await page.locator("[data-slot=card-content] p.font-semibold").allTextContents()
    expect(new Set(titles).size).toBe(45)
    const minutes = titles.map((title) => Math.floor(Number(title.replace("Post ", "")) / 10))
    expect(minutes).toEqual([...minutes].sort((a, b) => b - a))
  })

  test("keeps loading when a whole batch is hidden from you", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    const bob = await createUser("Bob", "Jones")
    await createPost(alice, "old", { title: "Rice", content: "x", at: new Date(Date.UTC(2026, 9, 1)) })
    for (let i = 0; i < 20; i++) {
      await createPost(bob, `p${i}`, { title: `Post ${i}`, content: "x", at: new Date(Date.UTC(2026, 10, 1, 0, i)) })
    }
    await login(page, bob)
    await expect(page.locator("[data-slot=card]")).toHaveCount(1)
    await expect(card(page, "Rice")).toBeVisible()
  })

  test("asks before loading past a long run of hidden posts", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    const bob = await createUser("Bob", "Jones")
    await createPost(alice, "old", { title: "Rice", content: "x", at: new Date(Date.UTC(2026, 9, 1)) })
    // the first batch and the 3 automatic ones are all Bob's own posts
    for (let i = 0; i < 80; i++) {
      await createPost(bob, `p${i}`, { title: `Post ${i}`, content: "x", at: new Date(Date.UTC(2026, 10, 1, 0, i)) })
    }
    await login(page, bob)
    const more = page.getByRole("button", { name: "Load more" })
    await expect(more).toBeVisible()
    await expect(page.locator("[data-slot=card]")).toHaveCount(0)
    await more.click()
    await expect(card(page, "Rice")).toBeVisible()
    await expect(more).toBeHidden()
  })

  test("says when there are no posts", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByText("No posts yet")).toBeVisible()
  })

  test("offers a retry when posts can't be loaded", async ({ page }) => {
    // firestore can take 10 seconds to decide it is offline
    test.setTimeout(60_000)
    const alice = await createUser("Alice", "Smith")
    await createPost(alice, "p1", { title: "Rice", content: "2 bags of rice" })
    await page.route("**/google.firestore.v1.Firestore/**", (route) => route.abort())
    await page.goto("/")
    const retry = page.getByRole("button", { name: "Retry" })
    await expect(retry).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText("No posts yet")).toBeHidden()
    await page.unroute("**/google.firestore.v1.Firestore/**")
    await retry.click()
    await expect(card(page, "Rice")).toBeVisible()
    await expect(retry).toBeHidden()
  })

  test("starts over as a visitor when you log out in another tab", async ({ page, context }) => {
    const alice = await createUser("Alice", "Smith")
    const bob = await createUser("Bob", "Jones")
    const carol = await createUser("Carol", "Brown")
    // Carol is only in the second batch, so her name isn't looked up before the logout
    await createPost(carol, "old", { title: "Rice", content: "x", at: new Date(Date.UTC(2026, 9, 1)) })
    for (let i = 0; i < 20; i++) {
      await createPost(alice, `p${i}`, { title: `Post ${i}`, content: "x", at: new Date(Date.UTC(2026, 10, 1, 0, i)) })
    }
    await login(page, bob)
    const cards = page.locator("[data-slot=card]")
    await expect(cards).toHaveCount(20)

    const other = await context.newPage()
    await other.goto("/")
    await other.getByRole("button", { name: "logout" }).click()
    await expect(other.getByRole("link", { name: "login" })).toBeVisible()

    await expect(page.getByRole("link", { name: "login" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Alice Smith" })).toHaveCount(0)
    await cards.last().scrollIntoViewIfNeeded()
    await expect(card(page, "Rice").getByRole("link", { name: "Member" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Retry" })).toBeHidden()
  })

  test("links an author's name to their profile", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    await createPost(alice, "p1", { title: "Rice", content: "2 bags of rice" })
    await login(page, await createUser("Bob", "Jones"))
    await page.getByRole("link", { name: "Alice Smith" }).click()
    await expect(page).toHaveURL(`/profile/${alice.uid}`)
    await expect(card(page, "Rice")).toContainText("2 bags of rice")
  })

  test("opens the post form from the Post button", async ({ page }) => {
    await login(page, await createUser("Alice", "Smith"))
    await page.getByRole("button", { name: "Post" }).click()
    await expect(page).toHaveURL("/post")
  })
})

test.describe("navigation", () => {
  test("the top bar reaches every page", async ({ page }) => {
    await login(page, await createUser("Alice", "Smith"))
    for (const name of ["exchanges", "chat", "history", "profile", "settings", "home"]) {
      await page.getByRole("link", { name, exact: true }).click()
      await expect(page).toHaveURL(name === "home" ? "/" : `/${name}`)
    }
  })

  test("the exchanges page opens the post form", async ({ page }) => {
    await login(page, await createUser("Alice", "Smith"))
    await page.goto("/exchanges")
    await page.getByRole("button", { name: "Post" }).click()
    await expect(page).toHaveURL("/post")
  })
})
