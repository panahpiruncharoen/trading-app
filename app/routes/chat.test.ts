import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDoc } from "firebase/firestore"
import { clientAction, clientLoader } from "~/routes/chat"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))
const batch = vi.hoisted(() => ({ set: vi.fn(), commit: vi.fn() }))

vi.mock("~/lib/firebase", () => ({ auth, db: {} }))
vi.mock("firebase/firestore", () => ({
  // a new message doc has no path segments, so it shows up as "chats/new"
  collection: (_db: unknown, name: string) => name,
  doc: (parent: unknown, ...path: string[]) => typeof parent === "string" ? `${parent}/new` : path.join("/"),
  getDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => "now",
  where: vi.fn(),
  writeBatch: () => batch,
}))

function load(uid?: string) {
  return clientLoader({ params: { uid } } as unknown as Parameters<typeof clientLoader>[0])
}

function send(content: string, uid?: string) {
  const formData = new FormData()
  formData.set("content", content)
  const request = new Request("http://localhost/chat", { method: "POST", body: formData })
  return clientAction({ request, params: { uid } } as unknown as Parameters<typeof clientAction>[0])
}

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "alice" }
  batch.commit.mockResolvedValue(undefined)
})

describe("chat clientLoader", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await load("bob"), "/login")
  })

  it("doesn't open a chat with yourself", async () => {
    redirectsTo(await load("alice"), "/chat")
  })

  it("shows no partner when no chat is open", async () => {
    expect(await load()).toEqual({ partnerUid: null, partnerName: null })
    expect(getDoc).not.toHaveBeenCalled()
  })

  it("shows the partner's full name", async () => {
    vi.mocked(getDoc).mockResolvedValue({ data: () => ({ firstName: "Bob", lastName: "Jones" }) } as never)
    expect(await load("bob")).toEqual({ partnerUid: "bob", partnerName: "Bob Jones" })
  })

  it("names a partner without a profile as unknown", async () => {
    vi.mocked(getDoc).mockResolvedValue({ data: () => undefined } as never)
    expect(await load("bob")).toEqual({ partnerUid: "bob", partnerName: "Unknown user" })
  })
})

describe("chat clientAction", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await send("hi", "bob"), "/login")
  })

  it("sends the trimmed message together with the rate limit update", async () => {
    expect(await send("  hi  ", "bob")).toEqual({ error: null })
    expect(batch.set.mock.calls).toEqual([
      ["chats/new", { chatId: "alicebob", content: "hi", from: "alice", to: "bob", timestamp: "now" }],
      ["rateLimits/alice", { lastMessageAt: "now" }],
    ])
    expect(batch.commit).toHaveBeenCalledOnce()
  })

  it.each([["an empty message", " ", "bob"], ["no open chat", "hi", undefined]])("sends nothing for %s", async (_, content, uid) => {
    expect(await send(content, uid)).toEqual({ error: null })
    expect(batch.commit).not.toHaveBeenCalled()
  })

  it("explains a rejected message", async () => {
    batch.commit.mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await send("hi", "bob") as { error: string }).error).toMatch(/^Message not sent/)
  })
})
