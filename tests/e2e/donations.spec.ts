import { expect, test, type Browser, type Page } from "@playwright/test"
import { blockUser, card, createPost, createUser, login, resetEmulators, type TestUser } from "./support"

let alice: TestUser
let bob: TestUser

test.beforeEach(async () => {
  await resetEmulators()
  alice = await createUser("Alice", "Smith")
  bob = await createUser("Bob", "Jones")
  await createPost(bob, "req1", { type: "request", title: "Blankets", content: "for winter" })
})

// a second, separate browser session for the other user
async function signedIn(browser: Browser, user: TestUser) {
  const page = await (await browser.newContext()).newPage()
  await login(page, user)
  return page
}

const dialog = (page: Page) => page.getByRole("dialog")
// one step of the tracker in the donation dialog, whose data-state says how far it got
const step = (page: Page, key: string) => dialog(page).locator(`[data-step=${key}]`)

// alice gifts bob's request from the home page, which takes her to their chat
async function gift(page: Page) {
  await card(page, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${bob.uid}\\?donation=req1_${alice.uid}_0$`))
  await expect(dialog(page)).toContainText("You have an unfinished donation")
  await expect(dialog(page)).toContainText("Bob Jones")
  await expect(dialog(page)).toContainText("Requested")
}

// bob opens alice's offer from his donations list
async function openOffer(page: Page) {
  await page.goto("/exchanges")
  await page.getByRole("button", { name: /Blankets.*Alice/ }).click()
  await expect(dialog(page)).toContainText("A donation offer for you")
  await expect(dialog(page)).toContainText("Alice Smith")
}

test("a gift goes from offer to completed, with both sides confirming", async ({ page, browser }) => {
  await login(page, alice)
  await gift(page)
  // the offer is announced in their existing chat
  await expect(page.locator("[data-slot=bubble]")).toContainText(["I'd like to give you \"Blankets\""])

  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Accept" }).click()
  await expect(dialog(bobPage)).toContainText("Accepted")
  // alice's open dialog follows along without reloading
  await expect(dialog(page)).toContainText("Accepted")
  // alice may already have sent the items, so only she can cancel now
  await expect(dialog(bobPage).getByRole("button", { name: "Cancel donation" })).toHaveCount(0)
  await expect(dialog(page).getByRole("button", { name: "Cancel donation" })).toBeVisible()

  // bob can't confirm receiving items alice hasn't marked as sent
  await expect(step(bobPage, "sent")).toHaveAttribute("data-state", "current")
  await expect(dialog(bobPage).getByRole("button", { name: "I received the items" })).toHaveCount(0)

  await dialog(page).getByRole("button", { name: "I sent the items" }).click()
  await expect(step(page, "sent")).toHaveAttribute("data-state", "done")
  await expect(dialog(page)).toContainText("Accepted")
  await expect(step(bobPage, "sent")).toHaveAttribute("data-state", "done")
  await expect(step(bobPage, "received")).toHaveAttribute("data-state", "current")

  await dialog(bobPage).getByRole("button", { name: "I received the items" }).click()
  await expect(dialog(bobPage)).toContainText("Completed")
  await expect(dialog(page)).toContainText("Completed")
  await expect(step(page, "received")).toHaveAttribute("data-state", "done")
  await expect(step(page, "completed")).toHaveAttribute("data-state", "done")

  // a completed donation goes straight to history
  await page.goto("/history")
  await expect(page.getByRole("button", { name: /Blankets/ })).toContainText("Completed")
  await page.goto("/exchanges")
  await expect(page.getByRole("button", { name: /Blankets/ })).toHaveCount(0)
})

test("a completed request takes no more offers from anyone", async ({ page, browser }) => {
  // carol offers too, before the request is fulfilled
  const carol = await createUser("Carol", "Lee")
  const carolPage = await signedIn(browser, carol)
  await card(carolPage, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(carolPage).toHaveURL(new RegExp(`\\?donation=req1_${carol.uid}_0$`))

  await login(page, alice)
  await gift(page)
  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Accept" }).click()
  await dialog(page).getByRole("button", { name: "I sent the items" }).click()
  await expect(step(bobPage, "sent")).toHaveAttribute("data-state", "done")
  await dialog(bobPage).getByRole("button", { name: "I received the items" }).click()
  await expect(dialog(bobPage)).toContainText("Completed")

  // the home page no longer shows it, and bob's profile shows it as fulfilled
  await carolPage.goto("/")
  // the feed renders with the loader's data, so once the search box is up the cards are too
  await expect(carolPage.getByPlaceholder("Search...")).toBeVisible()
  await expect(card(carolPage, "Blankets")).toHaveCount(0)
  await carolPage.goto(`/profile/${bob.uid}`)
  await expect(card(carolPage, "Blankets").getByRole("button", { name: "Fulfilled" })).toBeDisabled()
  // carol's pending offer is closed as inactive for both sides
  await carolPage.goto("/exchanges")
  await expect(carolPage.getByRole("button", { name: /Blankets/ })).toContainText("Inactive")
  await bobPage.goto("/exchanges")
  await expect(bobPage.getByRole("button", { name: /Blankets.*Carol/ })).toContainText("Inactive")
})

test("a request you gifted leaves your home page, and gifting it again shows the unfinished donation", async ({ page }) => {
  await createPost(bob, "req2", { type: "request", title: "Pillows", content: "for guests" })
  await login(page, alice)
  await gift(page)
  await page.goto("/")
  await expect(card(page, "Pillows")).toBeVisible()
  await expect(card(page, "Blankets")).toHaveCount(0)
  await page.goto(`/profile/${bob.uid}`)
  await card(page, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(dialog(page)).toContainText("You have an unfinished donation")
  await expect(page).toHaveURL(`/profile/${bob.uid}`)
  await dialog(page).getByRole("button", { name: "Open chat" }).click()
  await expect(page).toHaveURL(`/chat/${bob.uid}`)
})

test("an accepted gift reserves the request until it is cancelled", async ({ page, browser }) => {
  const carol = await createUser("Carol", "Lee")
  await login(page, alice)
  await gift(page)
  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Accept" }).click()
  await expect(dialog(page)).toContainText("Accepted")

  // nobody else sees it on the home page, and nobody else can offer for it
  const carolPage = await signedIn(browser, carol)
  await createPost(bob, "req2", { type: "request", title: "Pillows", content: "for guests" })
  await carolPage.goto("/")
  await expect(card(carolPage, "Pillows")).toBeVisible()
  await expect(card(carolPage, "Blankets")).toHaveCount(0)
  await carolPage.goto(`/profile/${bob.uid}`)
  await card(carolPage, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(card(carolPage, "Blankets")).toContainText("This request has already accepted someone else's offer")

  // once alice cancels, the request is open to everyone again
  await dialog(page).getByRole("button", { name: "Cancel donation" }).click()
  await dialog(page).getByRole("button", { name: "Yes, cancel donation" }).click()
  await expect(dialog(page)).toContainText("Cancelled")
  await carolPage.goto("/")
  await card(carolPage, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(carolPage).toHaveURL(new RegExp(`\\?donation=req1_${carol.uid}_0$`))
})

test("a rejected offer is shown as rejected and can't be gifted again from the dialog", async ({ page, browser }) => {
  await login(page, alice)
  await gift(page)

  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Reject" }).click()
  await expect(dialog(bobPage)).toContainText("Rejected")
  await expect(dialog(page)).toContainText("Donation rejected")

  await expect(dialog(page).getByRole("button", { name: "Gift again" })).toHaveCount(0)
})

test("a giver can offer again right after their offer is rejected or cancelled", async ({ page, browser }) => {
  await login(page, alice)
  await gift(page)
  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Reject" }).click()
  await expect(dialog(page)).toContainText("Donation rejected")

  // the rejected offer is still listed, but gifting from the home page makes a new attempt
  await page.goto("/")
  await card(page, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(page).toHaveURL(new RegExp(`\\?donation=req1_${alice.uid}_1$`))
  await expect(dialog(page)).toContainText("Requested")

  await dialog(page).getByRole("button", { name: "Cancel donation" }).click()
  await dialog(page).getByRole("button", { name: "Yes, cancel donation" }).click()
  await expect(dialog(page)).toContainText("Cancelled")

  await page.goto("/")
  await card(page, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(page).toHaveURL(new RegExp(`\\?donation=req1_${alice.uid}_2$`))
  await expect(dialog(page)).toContainText("Requested")
})

test("either side can cancel, after confirming they mean it", async ({ page }) => {
  await login(page, alice)
  await gift(page)
  await dialog(page).getByRole("button", { name: "Cancel donation" }).click()
  await dialog(page).getByRole("button", { name: "Yes, cancel donation" }).click()
  await expect(dialog(page)).toContainText("Cancelled")
  await expect(dialog(page).getByRole("button", { name: "Cancel donation" })).toBeHidden()
})

test("blocking the requester cancels the open donation", async ({ page }) => {
  await login(page, alice)
  await gift(page)
  await page.goto(`/profile/${bob.uid}`)
  await page.getByRole("button", { name: "Block" }).click()
  await expect(page.getByRole("button", { name: "Unblock" })).toBeVisible()
  // a cancelled donation goes straight to history
  await page.goto("/history")
  await expect(page.getByRole("button", { name: /Blankets/ })).toContainText("Cancelled")
  await page.goto("/exchanges")
  await expect(page.getByRole("button", { name: /Blankets/ })).toHaveCount(0)
})

test("can't gift someone who blocked you", async ({ page }) => {
  await blockUser(bob, alice)
  await login(page, alice)
  await card(page, "Blankets").getByRole("button", { name: "Gift" }).click()
  await expect(page.getByText(/Could not send your offer/)).toBeVisible()
  await expect(page).toHaveURL("/")
})

test("an offer can't be accepted once its request is deleted, and is closed as inactive", async ({ page, browser }) => {
  await login(page, alice)
  await gift(page)
  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)

  // bob deletes the request in another tab while the offer is still open in this one
  const otherTab = await bobPage.context().newPage()
  await otherTab.goto("/profile")
  await card(otherTab, "Blankets").getByRole("button", { name: "Delete" }).click()
  await otherTab.getByRole("button", { name: "Yes, delete post" }).click()
  await expect(otherTab.getByText("No posts yet")).toBeVisible()

  await dialog(bobPage).getByRole("button", { name: "Accept" }).click()
  await expect(dialog(bobPage)).toContainText("This donation's request has been deleted")

  await page.goto("/exchanges")
  await expect(page.getByRole("button", { name: /Blankets/ })).toContainText("Inactive")
  await bobPage.goto("/exchanges")
  await expect(bobPage.getByRole("button", { name: /Blankets.*Alice/ })).toContainText("Inactive")
})

test("a request can't be deleted once an offer for it is accepted", async ({ page, browser }) => {
  await login(page, alice)
  await gift(page)
  const bobPage = await signedIn(browser, bob)
  await openOffer(bobPage)
  await bobPage.getByRole("button", { name: "Accept" }).click()
  await expect(dialog(bobPage)).toContainText("Accepted")
  await bobPage.goto("/profile?deletePost=req1")
  await expect(card(bobPage, "Blankets").getByRole("button", { name: "Edit" })).toBeVisible()
  await expect(bobPage.getByRole("button", { name: /delete/i })).toHaveCount(0)
})
