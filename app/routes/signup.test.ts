import { beforeEach, describe, expect, it, vi } from "vitest"
import { FirebaseError } from "firebase/app"
import { createUserWithEmailAndPassword, sendEmailVerification, updateProfile } from "firebase/auth"
import { setDoc } from "firebase/firestore"
import { clientAction, clientLoader } from "~/routes/signup"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))
const newUser = { uid: "user1", email: "alice@example.com" }

vi.mock("~/lib/firebase", () => ({ auth, db: {} }))
vi.mock("firebase/auth", () => ({
  createUserWithEmailAndPassword: vi.fn(),
  sendEmailVerification: vi.fn(),
  updateProfile: vi.fn(),
}))
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  serverTimestamp: () => "now",
  setDoc: vi.fn(),
}))

// field names as the signup form sends them
const valid = {
  name: " Alice ",
  lastName: " Smith ",
  country: "Thailand",
  PhoneNumber: " 080 ",
  email: " alice@example.com ",
  password: " Secret12 ",
}

function submit(fields: Record<string, string>) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) formData.set(key, value)
  const request = new Request("http://localhost/signup", { method: "POST", body: formData })
  return clientAction({ request } as Parameters<typeof clientAction>[0])
}

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = null
  vi.mocked(createUserWithEmailAndPassword).mockResolvedValue({ user: newUser } as never)
  vi.mocked(sendEmailVerification).mockResolvedValue()
  vi.mocked(setDoc).mockResolvedValue()
})

describe("signup clientAction", () => {
  it("creates the account and profile, then sends a verification email", async () => {
    redirectsTo(await submit(valid), "/")
    // the password is used exactly as typed
    expect(createUserWithEmailAndPassword).toHaveBeenCalledWith(auth, "alice@example.com", " Secret12 ")
    expect(updateProfile).toHaveBeenCalledWith(newUser, { displayName: "Alice Smith" })
    expect(setDoc).toHaveBeenCalledWith("users/user1", {
      firstName: "Alice",
      lastName: "Smith",
      country: "Thailand",
      phoneNumber: "080",
      email: "alice@example.com",
      createdAt: "now",
    })
    expect(sendEmailVerification).toHaveBeenCalledWith(newUser)
  })

  it.each(Object.keys(valid))("asks for a missing %s", async (field) => {
    expect(await submit({ ...valid, [field]: "" })).toBe("Please fill in all fields")
    expect(createUserWithEmailAndPassword).not.toHaveBeenCalled()
  })

  it("still signs up when the verification email can't be sent", async () => {
    vi.mocked(sendEmailVerification).mockRejectedValue(new Error("quota"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    redirectsTo(await submit(valid), "/")
  })

  it.each([
    ["auth/email-already-in-use", "This email is already registered"],
    ["auth/invalid-email", "Invalid email address"],
    ["auth/weak-password", "Password must be at least 6 characters"],
    ["auth/password-does-not-meet-requirements", "Password must be at least 8 characters with an uppercase letter, a lowercase letter and a number"],
    ["auth/network-request-failed", "Sign up failed, please try again"],
  ])("explains %s", async (code, message) => {
    vi.mocked(createUserWithEmailAndPassword).mockRejectedValue(new FirebaseError(code, "failed"))
    expect(await submit(valid)).toBe(message)
  })

  it("reports a profile that couldn't be saved", async () => {
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    expect(await submit(valid)).toBe("Sign up failed, please try again")
  })
})

describe("signup clientLoader", () => {
  it("sends signed in users home", async () => {
    auth.currentUser = newUser
    redirectsTo(await clientLoader(), "/")
  })

  it("lets signed out users stay", async () => {
    expect(await clientLoader()).toBeUndefined()
  })
})
