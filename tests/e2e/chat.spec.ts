import { expect, test, type Page } from "@playwright/test"
import { blockUser, createUser, login, resetEmulators, type TestUser } from "./support"

let alice: TestUser
let bob: TestUser

test.beforeEach(async () => {
  await resetEmulators()
  alice = await createUser("Alice", "Smith")
  bob = await createUser("Bob", "Jones")
})

// a second, separate browser session for the other user
async function signedIn(browser: import("@playwright/test").Browser, user: TestUser) {
  const page = await (await browser.newContext()).newPage()
  await login(page, user)
  return page
}

const input = (page: Page) => page.getByPlaceholder("Type a message...")
const bubbles = (page: Page) => page.locator("[data-slot=bubble]")

async function send(page: Page, text: string) {
  await input(page).fill(text)
  await page.getByRole("button", { name: "Send" }).click()
}

// the rules throttle each user to one message every 2 seconds
async function sent(page: Page, text: string) {
  await send(page, text)
  await expect(input(page)).toHaveValue("")
  await expect(bubbles(page).filter({ hasText: text })).toBeVisible()
  await page.waitForTimeout(2100)
}

test("starts with no conversations", async ({ page }) => {
  await login(page, alice)
  await page.goto("/chat")
  await expect(page.getByText("No chats yet")).toBeVisible()
  await expect(page.getByText("Select a chat to start messaging.")).toBeVisible()
})

test("an empty conversation invites you to say hello", async ({ page }) => {
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await expect(page.getByText("No messages yet. Say hello!")).toBeVisible()
})

test("messages arrive live in both directions", async ({ browser }) => {
  const alicePage = await signedIn(browser, alice)
  const bobPage = await signedIn(browser, bob)
  await bobPage.goto("/chat")
  await alicePage.goto(`/chat/${bob.uid}`)

  await sent(alicePage, "Hi Bob, is the rice still available?")
  // bob is told about the new conversation without reloading
  const fromAlice = bobPage.getByRole("link", { name: /Alice Smith/ })
  await expect(fromAlice).toContainText("Hi Bob, is the rice still available?")
  // the conversation list, not the chat header, which also links to bob
  const toBob = alicePage.locator(`a[href="/chat/${bob.uid}"]`).filter({ hasText: "Bob Jones" })
  await expect(toBob).toContainText("You: Hi Bob")

  await fromAlice.click()
  await expect(bobPage).toHaveURL(`/chat/${alice.uid}`)
  await expect(bubbles(bobPage)).toHaveText(["Hi Bob, is the rice still available?"])
  await sent(bobPage, "Yes it is")
  await expect(bubbles(alicePage)).toHaveText(["Hi Bob, is the rice still available?", "Yes it is"])
  await expect(toBob).toContainText("Yes it is")
  await expect(toBob).not.toContainText("You:")

  await bobPage.context().close()
  await alicePage.context().close()
})

test("keeps the history after a reload", async ({ page }) => {
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await sent(page, "first")
  await sent(page, "second")
  await page.reload()
  await expect(bubbles(page)).toHaveText(["first", "second"])
})

test("lists conversations newest first and keeps them apart", async ({ page }) => {
  const carol = await createUser("Carol", "White")
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await sent(page, "to bob")
  await page.goto(`/chat/${carol.uid}`)
  await sent(page, "to carol")

  const conversations = page.locator("a[href^='/chat/'] p.font-semibold")
  await expect(conversations).toHaveText(["Carol White", "Bob Jones"])
  await expect(bubbles(page)).toHaveText(["to carol"])
  await page.getByRole("link", { name: /Bob Jones/ }).click()
  await expect(bubbles(page)).toHaveText(["to bob"])
})

test("the partner's name links to their profile", async ({ page }) => {
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await page.getByRole("link", { name: "Bob Jones" }).click()
  await expect(page).toHaveURL(`/profile/${bob.uid}`)
})

test("rejects a second message within 2 seconds", async ({ page }) => {
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await send(page, "one")
  await expect(input(page)).toHaveValue("")
  await send(page, "two")
  await expect(page.getByText(/Message not sent/)).toBeVisible()
  // the message is kept so it can be sent again
  await expect(input(page)).toHaveValue("two")

  await page.waitForTimeout(2100)
  await page.getByRole("button", { name: "Send" }).click()
  await expect(input(page)).toHaveValue("")
  await expect(bubbles(page)).toHaveText(["one", "two"])
})

test("a blocked user can't send messages until unblocked", async ({ page, browser }) => {
  await blockUser(bob, alice)
  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await send(page, "hello?")
  await expect(page.getByText(/this user isn't accepting messages from you/)).toBeVisible()

  // bob unblocks alice from her profile
  const bobPage = await signedIn(browser, bob)
  await bobPage.goto(`/profile/${alice.uid}`)
  await bobPage.getByRole("button", { name: "Unblock" }).click()
  await expect(bobPage.getByRole("button", { name: "Block" })).toBeVisible()
  await bobPage.context().close()

  await page.waitForTimeout(2100)
  await page.reload()
  await sent(page, "hello again")
})

test("blocking from the profile stops their messages", async ({ page, browser }) => {
  const bobPage = await signedIn(browser, bob)
  await bobPage.goto(`/profile/${alice.uid}`)
  await bobPage.getByRole("button", { name: "Block" }).click()
  await expect(bobPage.getByRole("button", { name: "Unblock" })).toBeVisible()
  await bobPage.context().close()

  await login(page, alice)
  await page.goto(`/chat/${bob.uid}`)
  await send(page, "hello?")
  await expect(page.getByText(/Message not sent/)).toBeVisible()
})

test("you can't chat with yourself", async ({ page }) => {
  await login(page, alice)
  await page.goto(`/chat/${alice.uid}`)
  await expect(page).toHaveURL("/chat")
})

test("a user without a profile is shown as unknown", async ({ page }) => {
  await login(page, alice)
  await page.goto("/chat/nobody")
  await expect(page.getByRole("link", { name: "Unknown user" })).toBeVisible()
  await send(page, "hello?")
  await expect(page.getByText(/Message not sent/)).toBeVisible()
})

// a 1x1 png
const PHOTO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

test("a photo can be sent without text and is seen by both users", async ({ browser }) => {
  const alicePage = await signedIn(browser, alice)
  const bobPage = await signedIn(browser, bob)
  await alicePage.goto(`/chat/${bob.uid}`)
  await bobPage.goto(`/chat/${alice.uid}`)

  await alicePage.getByLabel("Photo or video", { exact: true }).setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: PHOTO })
  await expect(alicePage.getByAltText("Photo to send")).toBeVisible()
  await alicePage.getByRole("button", { name: "Send" }).click()
  await expect(alicePage.getByAltText("Photo to send")).toHaveCount(0)

  for (const page of [alicePage, bobPage]) {
    await expect(page.getByAltText("Photo sent in chat")).toBeVisible()
    await expect(page.getByAltText("Photo sent in chat")).toHaveJSProperty("complete", true)
  }
  // the conversation list, not the chat header, which also links to alice
  await expect(bobPage.locator(`a[href="/chat/${alice.uid}"]`).filter({ hasText: "Alice Smith" })).toContainText("Sent a photo")
})
