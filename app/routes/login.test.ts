import { beforeEach, describe, expect, it, vi } from "vitest"
import { signInWithEmailAndPassword } from "firebase/auth"
import { clientAction, clientLoader } from "~/routes/login"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))

vi.mock("~/lib/firebase", () => ({ auth }))
vi.mock("firebase/auth", () => ({ signInWithEmailAndPassword: vi.fn() }))

function submit(fields: Record<string, string>) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) formData.set(key, value)
  const request = new Request("http://localhost/login", { method: "POST", body: formData })
  return clientAction({ request } as Parameters<typeof clientAction>[0])
}

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = null
  vi.mocked(signInWithEmailAndPassword).mockResolvedValue({} as never)
})

describe("login clientAction", () => {
  it("signs in and goes home", async () => {
    redirectsTo(await submit({ email: "alice@example.com", password: "Secret12" }), "/")
    expect(signInWithEmailAndPassword).toHaveBeenCalledWith(auth, "alice@example.com", "Secret12")
  })

  it.each(["email", "password"])("asks for a missing %s", async (field) => {
    expect(await submit({ email: "alice@example.com", password: "Secret12", [field]: "" })).toBe("Missing credentials")
    expect(signInWithEmailAndPassword).not.toHaveBeenCalled()
  })

  it("reports a failed sign in", async () => {
    vi.mocked(signInWithEmailAndPassword).mockRejectedValue(new Error("auth/invalid-credential"))
    expect(await submit({ email: "alice@example.com", password: "wrong" })).toBe("Invalid credentials")
  })
})

describe("login clientLoader", () => {
  it("sends signed in users home", async () => {
    auth.currentUser = { uid: "alice" }
    redirectsTo(await clientLoader(), "/")
  })

  it("lets signed out users stay", async () => {
    expect(await clientLoader()).toBeUndefined()
  })
})
