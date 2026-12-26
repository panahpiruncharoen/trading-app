import { expect, type Page } from "@playwright/test"
import { initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { Timestamp, doc, setDoc } from "firebase/firestore"
import { toPostLocation, type Coordinates } from "../../app/lib/location"

// keep in sync with app/lib/firebase.ts and firebase.json
const PROJECT = "demo-trading-app"
const AUTH = "http://127.0.0.1:9099"
const FIRESTORE = "http://127.0.0.1:8086"

export type TestUser = {
  uid: string
  email: string
  password: string
  firstName: string
  lastName: string
  country: string
  phoneNumber: string
}

let env: Promise<RulesTestEnvironment> | undefined

// writes straight to the emulator, past the security rules, so a test can start from any state
function admin() {
  env ??= initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { host: "127.0.0.1", port: 8086 },
  })
  return env
}

export async function resetEmulators() {
  const responses = await Promise.all([
    fetch(`${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" }),
    fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" }),
  ])
  for (const response of responses) expect(response.ok).toBe(true)
}

// an account with a profile, as if they had signed up through the app
export async function createUser(firstName: string, lastName: string, overrides: Partial<TestUser> = {}): Promise<TestUser> {
  const email = overrides.email ?? `${firstName.toLowerCase()}@example.com`
  const password = overrides.password ?? "Secret123"
  const response = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, displayName: `${firstName} ${lastName}`, returnSecureToken: true }),
  })
  expect(response.ok).toBe(true)
  const { localId: uid } = await response.json()
  const user = { uid, email, password, firstName, lastName, country: "Thailand", phoneNumber: "0800000000", ...overrides }
  await (await admin()).withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "users", uid), {
    firstName: user.firstName,
    lastName: user.lastName,
    country: user.country,
    phoneNumber: user.phoneNumber,
    email,
    createdAt: Timestamp.fromDate(new Date(Date.UTC(2026, 0, 15))),
  }))
  return user
}

export async function createPost(user: TestUser, id: string, fields: { type?: string, title: string, content: string, at?: Date, location?: Coordinates }) {
  await (await admin()).withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "posts", id), {
    uid: user.uid,
    type: fields.type ?? "donation",
    title: fields.title,
    content: fields.content,
    mediaPaths: [],
    mediaTypes: [],
    timestamp: Timestamp.fromDate(fields.at ?? new Date()),
    ...(fields.location && { location: toPostLocation(fields.location) }),
  }))
}

export async function blockUser(blocker: TestUser, blocked: TestUser) {
  await (await admin()).withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore(), "users", blocker.uid, "blocked", blocked.uid), { createdAt: Timestamp.now() }))
}

export async function login(page: Page, user: TestUser) {
  await page.goto("/login")
  await page.getByLabel("Email").fill(user.email)
  await page.getByLabel("Password").fill(user.password)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page).toHaveURL("/")
  await expect(page.getByRole("button", { name: "logout" })).toBeVisible()
}

// the selects are base-ui popups, not native <select>s
export async function choose(page: Page, trigger: ReturnType<Page["getByRole"]>, option: string) {
  await trigger.click()
  await page.getByRole("option", { name: option }).click()
}

// a real 1x1 png, so the browser can actually display it
export function png(name = "photo.png") {
  return {
    name,
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  }
}

// a card by any text inside it
export function card(page: Page, text: string) {
  return page.locator("[data-slot=card]").filter({ hasText: text })
}
