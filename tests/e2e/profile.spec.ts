import { expect, test } from "@playwright/test"
import { card, choose, createPost, createUser, login, resetEmulators, type TestUser } from "./support"

let alice: TestUser
let bob: TestUser

test.beforeEach(async () => {
  await resetEmulators()
  alice = await createUser("Alice", "Smith")
  bob = await createUser("Bob", "Jones", { country: "China", phoneNumber: "0899999999" })
})

const profileCard = (page: import("@playwright/test").Page) => card(page, "Member since")

test.describe("your own profile", () => {
  test("shows your details and no posts yet", async ({ page }) => {
    await login(page, alice)
    await page.goto("/profile")
    for (const value of ["Alice", "Smith", "Thailand", "0800000000", "alice@example.com", "15/01/2026"]) {
      await expect(profileCard(page).getByText(value, { exact: true })).toBeVisible()
    }
    await expect(page.getByText("Your posts")).toBeVisible()
    await expect(page.getByText("No posts yet")).toBeVisible()
  })

  test("edits your details, but never your email", async ({ page }) => {
    await login(page, alice)
    await page.goto("/profile")
    await profileCard(page).getByRole("button", { name: "Edit" }).click()
    await expect(page.getByLabel("Email")).toBeDisabled()
    await page.getByLabel("First name").fill("Alicia")
    await page.getByLabel("Last name").fill("Brown")
    await choose(page, page.getByRole("combobox"), "China")
    await page.getByLabel("Phone number").fill("0811111111")
    await page.getByRole("button", { name: "Save" }).click()

    await expect(page).toHaveURL("/profile")
    for (const value of ["Alicia", "Brown", "China", "0811111111", "alice@example.com"]) {
      await expect(profileCard(page).getByText(value, { exact: true })).toBeVisible()
    }
    // the new name is what other users see too
    await createPost(alice, "p1", { title: "Rice", content: "2 bags" })
    await page.getByRole("button", { name: "logout" }).click()
    await expect(page.getByRole("link", { name: "login" })).toBeVisible()
    await login(page, bob)
    await expect(card(page, "Rice").getByRole("link", { name: "Alicia Brown" })).toBeVisible()
  })

  test("cancelling an edit keeps your details", async ({ page }) => {
    await login(page, alice)
    await page.goto("/profile")
    await profileCard(page).getByRole("button", { name: "Edit" }).click()
    await page.getByLabel("First name").fill("Changed")
    await page.getByRole("button", { name: "Cancel" }).click()
    await expect(profileCard(page).getByText("Alice", { exact: true })).toBeVisible()
    await page.reload()
    await expect(profileCard(page).getByText("Alice", { exact: true })).toBeVisible()
  })

  test("lists your posts newest first and edits one", async ({ page }) => {
    await createPost(alice, "p1", { title: "Rice", content: "2 bags", at: new Date(Date.UTC(2026, 10, 1)) })
    await createPost(alice, "p2", { type: "request", title: "Blankets", content: "for winter", at: new Date(Date.UTC(2026, 10, 2)) })
    await login(page, alice)
    await page.goto("/profile")
    await expect(page.locator("[data-slot=card-title]")).toHaveText(["Profile", "Blankets", "Rice"])

    await card(page, "Rice").getByRole("button", { name: "Edit" }).click()
    await page.getByLabel("Title").fill("Brown rice")
    await page.getByLabel("Information").fill("3 bags")
    await page.getByRole("button", { name: "Save" }).click()

    await expect(page).toHaveURL("/profile")
    const post = card(page, "Brown rice")
    await expect(post).toContainText("3 bags")
    // the type and date can't be edited
    await expect(post.getByText("Donation", { exact: true })).toBeVisible()
    await expect(post).toContainText("Posted on 01/11/2026")
    await page.reload()
    await expect(card(page, "Brown rice")).toContainText("3 bags")
  })

  test("cancelling a post edit keeps the post", async ({ page }) => {
    await createPost(alice, "p1", { title: "Rice", content: "2 bags" })
    await login(page, alice)
    await page.goto("/profile")
    await card(page, "Rice").getByRole("button", { name: "Edit" }).click()
    await page.getByLabel("Title").fill("Changed")
    await page.getByRole("button", { name: "Cancel" }).click()
    await expect(card(page, "Rice")).toContainText("2 bags")
    await expect(page.getByText("Changed")).toBeHidden()
  })

  test("deletes a post after confirming", async ({ page }) => {
    await createPost(alice, "p1", { type: "request", title: "Rice", content: "2 bags" })
    await login(page, alice)
    await page.goto("/profile")
    await card(page, "Rice").getByRole("button", { name: "Delete" }).click()
    await page.getByRole("button", { name: "Keep it" }).click()
    await expect(page.getByText("Delete this post?")).toBeHidden()

    await card(page, "Rice").getByRole("button", { name: "Delete", exact: true }).click()
    await page.getByRole("button", { name: "Yes, delete post" }).click()
    await expect(page).toHaveURL("/profile")
    await expect(page.getByText("No posts yet")).toBeVisible()
    await page.reload()
    await expect(page.getByText("No posts yet")).toBeVisible()
  })
})

test.describe("someone else's profile", () => {
  test("shows their details and posts, without edit buttons", async ({ page }) => {
    await createPost(bob, "p1", { title: "Bike", content: "old bike", type: "exchange" })
    await login(page, alice)
    await page.goto(`/profile/${bob.uid}`)
    for (const value of ["Bob", "Jones", "China", "0899999999", "bob@example.com"]) {
      await expect(profileCard(page).getByText(value, { exact: true })).toBeVisible()
    }
    await expect(page.getByText("Account information")).toBeVisible()
    await expect(card(page, "Bike")).toContainText("old bike")
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Chat" })).toBeVisible()
  })

  test("can't be edited through the url", async ({ page }) => {
    await createPost(bob, "p1", { title: "Bike", content: "old bike" })
    await login(page, alice)
    await page.goto(`/profile/${bob.uid}?edit=true&editPost=p1`)
    await expect(page.getByLabel("First name")).toBeHidden()
    await expect(page.getByLabel("Title")).toBeHidden()
  })

  test("blocks and unblocks them", async ({ page }) => {
    await login(page, alice)
    await page.goto(`/profile/${bob.uid}`)
    await page.getByRole("button", { name: "Block" }).click()
    await expect(page.getByRole("button", { name: "Unblock" })).toBeVisible()
    await page.reload()
    await expect(page.getByRole("button", { name: "Unblock" })).toBeVisible()

    await page.getByRole("button", { name: "Unblock" }).click()
    await expect(page.getByRole("button", { name: "Block" })).toBeVisible()
    await page.reload()
    await expect(page.getByRole("button", { name: "Block" })).toBeVisible()
  })

  test("opens a chat with them", async ({ page }) => {
    await login(page, alice)
    await page.goto(`/profile/${bob.uid}`)
    await page.getByRole("button", { name: "Chat" }).click()
    await expect(page).toHaveURL(`/chat/${bob.uid}`)
    await expect(page.getByRole("link", { name: "Bob Jones" })).toBeVisible()
  })

  test("your own uid shows your own profile", async ({ page }) => {
    await login(page, alice)
    await page.goto(`/profile/${alice.uid}`)
    await expect(page.getByText("Your account information")).toBeVisible()
    await expect(page.getByRole("button", { name: "Block" })).toBeHidden()
  })
})
