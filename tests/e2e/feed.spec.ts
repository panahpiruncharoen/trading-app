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
      ["Blankets", "Request", "Send items"],
    ]) {
      await expect(card(page, title).getByText(type, { exact: true })).toBeVisible()
      await expect(card(page, title).getByRole("button", { name: action })).toBeVisible()
      await expect(card(page, title).getByRole("button", { name: "Decline" })).toBeVisible()
    }
  })

  test("only loads the 20 newest posts", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    for (let i = 0; i < 21; i++) {
      await createPost(alice, `p${i}`, { title: `Post ${i}`, content: "x", at: new Date(Date.UTC(2026, 10, 1, 0, i)) })
    }
    await page.goto("/")
    await expect(page.locator("[data-slot=card]")).toHaveCount(20)
    await expect(page.getByText("Post 20", { exact: true })).toBeVisible()
    await expect(page.getByText("Post 0", { exact: true })).toBeHidden()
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
