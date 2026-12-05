import { expect, test } from "@playwright/test"
import { choose, createUser, login, resetEmulators } from "./support"

test.beforeEach(resetEmulators)

async function fillSignup(page: import("@playwright/test").Page, fields: { email: string, password: string }) {
  await page.goto("/signup")
  await page.getByLabel("FirstName").fill("Alice")
  await page.getByLabel("LastName").fill("Smith")
  await choose(page, page.getByRole("combobox"), "Thailand")
  await page.getByLabel("PhoneNumber").fill("0812345678")
  await page.getByLabel("Email").fill(fields.email)
  await page.getByLabel("Password").fill(fields.password)
  await page.getByRole("button", { name: "Sign up" }).click()
}

test.describe("signup", () => {
  test("creates an account and a profile, and signs the user in", async ({ page }) => {
    await fillSignup(page, { email: "alice@example.com", password: "Secret123" })
    await expect(page).toHaveURL("/")
    await expect(page.getByRole("button", { name: "logout" })).toBeVisible()

    await page.getByRole("link", { name: "profile" }).click()
    await expect(page).toHaveURL("/profile")
    for (const value of ["Alice", "Smith", "Thailand", "0812345678", "alice@example.com"]) {
      await expect(page.getByText(value, { exact: true })).toBeVisible()
    }
    await expect(page.getByText(new Date().toLocaleDateString("en-GB"))).toBeVisible()
  })

  test("rejects an email that is already registered", async ({ page }) => {
    await createUser("Alice", "Smith")
    await fillSignup(page, { email: "alice@example.com", password: "Secret123" })
    await expect(page.getByText("This email is already registered")).toBeVisible()
    await expect(page).toHaveURL("/signup")
  })

  test("rejects a weak password", async ({ page }) => {
    await fillSignup(page, { email: "alice@example.com", password: "123" })
    await expect(page.getByText("Password must be at least 6 characters")).toBeVisible()
  })

  test("links to the login page", async ({ page }) => {
    await page.goto("/signup")
    await page.getByRole("link", { name: "Login" }).click()
    await expect(page).toHaveURL("/login")
  })
})

test.describe("login and logout", () => {
  test("signs in with the right password and out again", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    await login(page, alice)
    await expect(page.getByRole("link", { name: "login" })).toBeHidden()

    await page.getByRole("button", { name: "logout" }).click()
    await expect(page.getByRole("link", { name: "login" })).toBeVisible()
    await expect(page.getByRole("link", { name: "signup" })).toBeVisible()
    // signed out for real, not just hidden links
    await page.goto("/profile")
    await expect(page).toHaveURL("/login")
  })

  test("rejects a wrong password", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    await page.goto("/login")
    await page.getByLabel("Email").fill(alice.email)
    await page.getByLabel("Password").fill("wrong-password")
    await page.getByRole("button", { name: "Login" }).click()
    await expect(page.getByText("Invalid credentials")).toBeVisible()
    await expect(page).toHaveURL("/login")
  })

  test("stays signed in after a reload", async ({ page }) => {
    const alice = await createUser("Alice", "Smith")
    await login(page, alice)
    await page.reload()
    await expect(page.getByRole("button", { name: "logout" })).toBeVisible()
  })
})

test.describe("page access", () => {
  for (const path of ["/post", "/profile", "/chat", "/settings", "/exchanges", "/history"]) {
    test(`sends signed out visitors from ${path} to the login page`, async ({ page }) => {
      await page.goto(path)
      await expect(page).toHaveURL("/login")
    })
  }

  for (const path of ["/login", "/signup"]) {
    test(`sends signed in users from ${path} to the home page`, async ({ page }) => {
      await login(page, await createUser("Alice", "Smith"))
      await page.goto(path)
      await expect(page).toHaveURL("/")
    })
  }

  test("lets signed out visitors see the home page", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByRole("link", { name: "login" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Post" })).toBeHidden()
  })
})
