import { readFileSync } from "node:fs"
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import {
  Timestamp,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from "firebase/firestore"

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-trading-app",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  })
})

beforeEach(async () => {
  await env.clearFirestore()
})

afterAll(async () => {
  await env.cleanup()
})

// the test contexts hand back the compat Firestore type, but it is the same instance the modular API takes
function as(uid: string) {
  return env.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore
}

function signedOut() {
  return env.unauthenticatedContext().firestore() as unknown as Firestore
}

// writes data the way an admin would, so a test can start from any state
async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), path), data))
}

function post(uid: string, overrides: Record<string, unknown> = {}) {
  return { uid, type: "donation", title: "Rice", content: "2 bags of rice", mediaPaths: [], mediaTypes: [], status: "open", timestamp: serverTimestamp(), ...overrides }
}

function profile(uid: string, overrides: Record<string, unknown> = {}) {
  return {
    firstName: "Alice",
    lastName: "Smith",
    country: "Thailand",
    phoneNumber: "0800000000",
    email: `${uid}@example.com`,
    createdAt: serverTimestamp(),
    ...overrides,
  }
}

// sends a message the way app/routes/chat.tsx does, together with its rate limit update
function sendMessage(db: Firestore, from: string, to: string, overrides: Record<string, unknown> = {}) {
  const batch = writeBatch(db)
  batch.set(doc(collection(db, "chats")), {
    chatId: [from, to].sort().join(""),
    content: "hello",
    from,
    to,
    timestamp: serverTimestamp(),
    ...overrides,
  })
  batch.set(doc(db, "rateLimits", from), { lastMessageAt: serverTimestamp() })
  return batch.commit()
}

describe("posts", () => {
  it("can be read by anyone", async () => {
    await seed("posts/p1", { uid: "alice", title: "Rice" })
    await assertSucceeds(getDoc(doc(signedOut(), "posts/p1")))
  })

  it("can be created by a signed in user for themselves", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "posts/p1"), post("alice")))
  })

  it("can't be created while signed out or for someone else", async () => {
    await assertFails(setDoc(doc(signedOut(), "posts/p1"), post("alice")))
    await assertFails(setDoc(doc(as("bob"), "posts/p1"), post("alice")))
  })

  it.each(["exchange", "donation", "request"])("accepts the %s type", async (type) => {
    await assertSucceeds(setDoc(doc(as("alice"), "posts/p1"), post("alice", { type })))
  })

  it("rejects unknown types, extra fields and client timestamps", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { type: "sale" })))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { extra: true })))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { timestamp: Timestamp.fromMillis(0) })))
  })

  it("needs new posts to start open", async () => {
    const db = as("alice")
    const { status, ...noStatus } = post("alice")
    await assertFails(setDoc(doc(db, "posts/p1"), noStatus))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { status: "reserved" })))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { status: "completed" })))
    await assertSucceeds(setDoc(doc(db, "posts/p1"), post("alice", { status: "open" })))
  })

  it("rejects empty or too long titles and content", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { title: "" })))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { title: "a".repeat(201) })))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", { content: "a".repeat(5001) })))
    await assertSucceeds(setDoc(doc(db, "posts/p1"), post("alice", { title: "a".repeat(200), content: "a".repeat(5000) })))
  })

  it("only accepts up to 5 files stored under the post, in index order", async () => {
    const db = as("alice")
    const paths = [0, 1, 2, 3, 4, 5].map((i) => `posts/alice/p1/${i}`)
    const media = (mediaPaths: string[]) => ({ mediaPaths, mediaTypes: mediaPaths.map(() => "image") })
    await assertSucceeds(setDoc(doc(db, "posts/p1"), post("alice", media(paths.slice(0, 5)))))
    await assertFails(setDoc(doc(db, "posts/p2"), post("alice", media(paths.slice(0, 5)))))
    await assertFails(setDoc(doc(db, "posts/p3"), post("alice", media(["posts/alice/p3/1"]))))
    await assertFails(setDoc(doc(db, "posts/p4"), post("alice", media(["posts/bob/p4/0"]))))
    await assertFails(setDoc(doc(db, "posts/p1"), post("alice", media(paths))))
  })

  it("accepts a photo or video type for each of its files", async () => {
    const db = as("alice")
    const paths = (postId: string, n: number) => Array.from({ length: n }, (_, i) => `posts/alice/${postId}/${i}`)
    await assertSucceeds(setDoc(doc(db, "posts/p1"), post("alice", { mediaPaths: paths("p1", 2), mediaTypes: ["image", "video"] })))
    await assertFails(setDoc(doc(db, "posts/p2"), post("alice", { mediaPaths: paths("p2", 2), mediaTypes: ["image"] })))
    await assertFails(setDoc(doc(db, "posts/p3"), post("alice", { mediaPaths: paths("p3", 1), mediaTypes: ["pdf"] })))
    await assertFails(setDoc(doc(db, "posts/p4"), post("alice", { mediaTypes: "video" })))
  })

  it("needs both mediaPaths and mediaTypes", async () => {
    const db = as("alice")
    const { mediaPaths, ...noPaths } = post("alice")
    const { mediaTypes, ...noTypes } = post("alice")
    await assertFails(setDoc(doc(db, "posts/p1"), noPaths))
    await assertFails(setDoc(doc(db, "posts/p2"), noTypes))
  })

  it("can have only its title and content edited, only by its author", async () => {
    await seed("posts/p1", { uid: "alice", type: "donation", title: "Rice", content: "rice", mediaPaths: [], mediaTypes: [] })
    await assertSucceeds(updateDoc(doc(as("alice"), "posts/p1"), { title: "Beans", content: "beans" }))
    await assertFails(updateDoc(doc(as("alice"), "posts/p1"), { type: "request" }))
    await assertFails(updateDoc(doc(as("alice"), "posts/p1"), { title: "" }))
    await assertFails(updateDoc(doc(as("bob"), "posts/p1"), { title: "Mine now" }))
  })

  it("can only be deleted by its author", async () => {
    await seed("posts/p1", { uid: "alice", title: "Rice" })
    await assertFails(deleteDoc(doc(as("bob"), "posts/p1")))
    await assertSucceeds(deleteDoc(doc(as("alice"), "posts/p1")))
  })

  it("can be deleted while it is a request only if that is open", async () => {
    const request = { uid: "alice", type: "request", title: "Rice" }
    for (const status of ["reserved", "completed"]) {
      await seed("posts/p1", { ...request, status })
      await assertFails(deleteDoc(doc(as("alice"), "posts/p1")))
    }
    await seed("posts/p1", { ...request, status: "open" })
    await assertSucceeds(deleteDoc(doc(as("alice"), "posts/p1")))
    // no status yet means open
    await seed("posts/p1", request)
    await assertSucceeds(deleteDoc(doc(as("alice"), "posts/p1")))
    for (const type of ["exchange", "donation"]) {
      await seed("posts/p1", { ...request, type })
      await assertSucceeds(deleteDoc(doc(as("alice"), "posts/p1")))
    }
  })
})

describe("users", () => {
  it("can only be read while signed in", async () => {
    await seed("users/alice", { firstName: "Alice" })
    await assertSucceeds(getDoc(doc(as("bob"), "users/alice")))
    await assertFails(getDoc(doc(signedOut(), "users/alice")))
  })

  it("can create only their own profile, with the email they signed in with", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "users/alice"), profile("alice")))
    await assertFails(setDoc(doc(as("bob"), "users/carol"), profile("carol")))
    await assertFails(setDoc(doc(as("dave"), "users/dave"), profile("dave", { email: "someone@example.com" })))
  })

  it("rejects profiles with missing, too long or extra fields", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(db, "users/alice"), profile("alice", { firstName: "" })))
    await assertFails(setDoc(doc(db, "users/alice"), profile("alice", { phoneNumber: "0".repeat(31) })))
    await assertFails(setDoc(doc(db, "users/alice"), profile("alice", { isAdmin: true })))
  })

  it("can update their own details but not their email", async () => {
    await seed("users/alice", { ...profile("alice"), createdAt: Timestamp.now() })
    await assertSucceeds(updateDoc(doc(as("alice"), "users/alice"), { country: "China" }))
    await assertFails(updateDoc(doc(as("alice"), "users/alice"), { email: "new@example.com" }))
    await assertFails(updateDoc(doc(as("bob"), "users/alice"), { country: "China" }))
  })
})

describe("blocked", () => {
  it("can only be managed by the user who blocks", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "users/alice/blocked/bob"), { createdAt: serverTimestamp() }))
    await assertSucceeds(getDoc(doc(as("alice"), "users/alice/blocked/bob")))
    await assertFails(getDoc(doc(as("bob"), "users/alice/blocked/bob")))
    await assertFails(deleteDoc(doc(as("bob"), "users/alice/blocked/bob")))
    await assertSucceeds(deleteDoc(doc(as("alice"), "users/alice/blocked/bob")))
  })

  it("can't block yourself or someone else's contacts", async () => {
    await assertFails(setDoc(doc(as("alice"), "users/alice/blocked/alice"), { createdAt: serverTimestamp() }))
    await assertFails(setDoc(doc(as("bob"), "users/alice/blocked/carol"), { createdAt: serverTimestamp() }))
  })
})

describe("rateLimits", () => {
  it("can only be read by its own user", async () => {
    await seed("rateLimits/alice", { lastMessageAt: Timestamp.now() })
    await assertSucceeds(getDoc(doc(as("alice"), "rateLimits/alice")))
    await assertFails(getDoc(doc(as("bob"), "rateLimits/alice")))
  })

  it("only moves forward to the server time, at most every 2 seconds", async () => {
    await assertFails(setDoc(doc(as("alice"), "rateLimits/alice"), { lastMessageAt: Timestamp.fromMillis(0) }))
    await seed("rateLimits/alice", { lastMessageAt: Timestamp.fromMillis(Date.now() - 10_000) })
    await assertSucceeds(setDoc(doc(as("alice"), "rateLimits/alice"), { lastMessageAt: serverTimestamp() }))
    await assertFails(setDoc(doc(as("alice"), "rateLimits/alice"), { lastMessageAt: serverTimestamp() }))
  })
})

describe("chat upload reservations", () => {
  const DAY = 24 * 60 * 60 * 1000
  const ID = "a1B2c3D4e5F6g7H8i9J0"
  const reserve = (uid: string, overrides: Record<string, unknown> = {}, owner = uid) =>
    setDoc(doc(as(uid), "chatUploads", owner), { to: "bob", messageId: ID, windowStart: serverTimestamp(), count: 1, ...overrides })

  beforeEach(async () => {
    await seed("users/alice", { firstName: "Alice" })
    await seed("users/bob", { firstName: "Bob" })
  })

  it("start at 1 now, for yourself only", async () => {
    await assertFails(reserve("alice", { count: 0 }))
    await assertFails(reserve("alice", { count: -100 }))
    await assertFails(reserve("alice", { windowStart: Timestamp.fromMillis(Date.now() - 2 * DAY) }))
    await assertFails(reserve("carol", {}, "alice"))
    await assertSucceeds(reserve("alice"))
  })

  it("count up to 50 without moving the window", async () => {
    const windowStart = Timestamp.fromMillis(Date.now() - DAY / 2)
    await seed("chatUploads/alice", { to: "bob", messageId: ID, windowStart, count: 49 })
    await assertFails(reserve("alice", { windowStart, count: 49 }))
    await assertFails(reserve("alice", { windowStart, count: 51 }))
    await assertFails(reserve("alice", { count: 50 }))
    await assertSucceeds(reserve("alice", { windowStart, count: 50 }))
    await assertFails(reserve("alice", { windowStart, count: 51 }))
  })

  it("can't start over within a day or by deleting the count", async () => {
    await seed("chatUploads/alice", { to: "bob", messageId: ID, windowStart: Timestamp.fromMillis(Date.now() - DAY + 60_000), count: 50 })
    await assertFails(reserve("alice"))
    await assertFails(deleteDoc(doc(as("alice"), "chatUploads/alice")))
    await seed("chatUploads/alice", { to: "bob", messageId: ID, windowStart: Timestamp.fromMillis(Date.now() - DAY - 60_000), count: 50 })
    await assertSucceeds(reserve("alice"))
  })

  it("are refused for yourself, a missing user, a user who blocked you, odd ids and extra fields", async () => {
    await assertFails(reserve("alice", { to: "alice" }))
    await assertFails(reserve("alice", { to: "nobody" }))
    await assertFails(reserve("alice", { messageId: "__x__" }))
    await assertFails(reserve("alice", { extra: true }))
    await seed("users/bob/blocked/alice", { createdAt: Timestamp.now() })
    await assertFails(reserve("alice"))
  })
})

describe("post upload reservations", () => {
  const DAY = 24 * 60 * 60 * 1000
  const ID = "a1B2c3D4e5F6g7H8i9J0"
  const reserve = (uid: string, files: number, overrides: Record<string, unknown> = {}, owner = uid) =>
    setDoc(doc(as(uid), "postUploads", owner), { postId: ID, files, windowStart: serverTimestamp(), count: files, ...overrides })

  it("start with 1 to 5 files now, for yourself only", async () => {
    await assertFails(reserve("alice", 0))
    await assertFails(reserve("alice", 6))
    await assertFails(reserve("alice", 1.5))
    await assertFails(reserve("alice", 5, { count: 1 }))
    await assertFails(reserve("alice", 5, { windowStart: Timestamp.fromMillis(Date.now() - 2 * DAY) }))
    await assertFails(reserve("alice", 5, { postId: "a/b" }))
    await assertFails(reserve("alice", 5, { extra: true }))
    await assertFails(reserve("bob", 5, {}, "alice"))
    await assertSucceeds(reserve("alice", 5))
  })

  it("count every file up to 50 without moving the window", async () => {
    const windowStart = Timestamp.fromMillis(Date.now() - DAY / 2)
    await seed("postUploads/alice", { postId: ID, files: 5, windowStart, count: 46 })
    await assertFails(reserve("alice", 5, { windowStart, count: 51 }))
    await assertFails(reserve("alice", 4, { windowStart, count: 47 }))
    await assertFails(reserve("alice", 4, { count: 50 }))
    await assertSucceeds(reserve("alice", 4, { windowStart, count: 50 }))
    await assertFails(reserve("alice", 1, { windowStart, count: 51 }))
  })

  it("can't start over within a day or by deleting the count", async () => {
    await seed("postUploads/alice", { postId: ID, files: 5, windowStart: Timestamp.fromMillis(Date.now() - DAY + 60_000), count: 50 })
    await assertFails(reserve("alice", 5))
    await assertFails(deleteDoc(doc(as("alice"), "postUploads/alice")))
    await seed("postUploads/alice", { postId: ID, files: 5, windowStart: Timestamp.fromMillis(Date.now() - DAY - 60_000), count: 50 })
    await assertSucceeds(reserve("alice", 5))
  })
})

describe("chats", () => {
  beforeEach(async () => {
    await seed("users/alice", { firstName: "Alice" })
    await seed("users/bob", { firstName: "Bob" })
  })

  it("can be sent to another user together with a rate limit update", async () => {
    await assertSucceeds(sendMessage(as("alice"), "alice", "bob"))
  })

  it("can't be sent without updating the rate limit", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(collection(db, "chats")), {
      chatId: "alicebob", content: "hello", from: "alice", to: "bob", timestamp: serverTimestamp(),
    }))
  })

  it("can't be sent again within 2 seconds", async () => {
    const db = as("alice")
    await assertSucceeds(sendMessage(db, "alice", "bob"))
    await assertFails(sendMessage(db, "alice", "bob"))
  })

  it("can be sent again once 2 seconds have passed", async () => {
    await seed("rateLimits/alice", { lastMessageAt: Timestamp.fromMillis(Date.now() - 3_000) })
    await assertSucceeds(sendMessage(as("alice"), "alice", "bob"))
  })

  it("can't be sent by a user who was blocked by the recipient", async () => {
    await seed("users/bob/blocked/alice", { createdAt: Timestamp.now() })
    await assertFails(sendMessage(as("alice"), "alice", "bob"))
  })

  it("can't be sent to yourself, to a missing user or as someone else", async () => {
    await assertFails(sendMessage(as("alice"), "alice", "alice"))
    await assertFails(sendMessage(as("alice"), "alice", "nobody"))
    await assertFails(sendMessage(as("carol"), "alice", "bob"))
  })

  it("rejects a wrong chatId, empty or too long content and extra fields", async () => {
    await assertFails(sendMessage(as("alice"), "alice", "bob", { chatId: "bobalice" }))
    await assertFails(sendMessage(as("alice"), "alice", "bob", { content: "" }))
    await assertFails(sendMessage(as("alice"), "alice", "bob", { content: "a".repeat(2001) }))
    await assertFails(sendMessage(as("alice"), "alice", "bob", { read: false }))
  })

  it("can carry a photo or video named by the message, with or without text", async () => {
    for (const [type, content] of [["image", ""], ["video", "look"]]) {
      await seed("rateLimits/alice", { lastMessageAt: Timestamp.fromMillis(Date.now() - 3_000) })
      const db = as("alice")
      const message = doc(collection(db, "chats"))
      const batch = writeBatch(db)
      batch.set(message, {
        chatId: "alicebob", content, from: "alice", to: "bob", timestamp: serverTimestamp(),
        mediaPath: `chats/alice/bob/${message.id}`, mediaType: type,
      })
      batch.set(doc(db, "rateLimits", "alice"), { lastMessageAt: serverTimestamp() })
      await assertSucceeds(batch.commit())
    }
  })

  it("rejects media at another path, of another type, or without its type", async () => {
    await assertFails(sendMessage(as("alice"), "alice", "bob", { mediaPath: "chats/alice/bob/other", mediaType: "image" }))
    await assertFails(sendMessage(as("alice"), "alice", "bob", { mediaPath: "posts/alice/p1/0", mediaType: "image" }))
    const db = as("alice")
    const message = doc(collection(db, "chats"))
    for (const media of [{ mediaPath: `chats/alice/bob/${message.id}`, mediaType: "pdf" }, { mediaPath: `chats/alice/bob/${message.id}` }, { mediaType: "image", content: "" }]) {
      const batch = writeBatch(db)
      batch.set(message, { chatId: "alicebob", content: "hi", from: "alice", to: "bob", timestamp: serverTimestamp(), ...media })
      batch.set(doc(db, "rateLimits", "alice"), { lastMessageAt: serverTimestamp() })
      await assertFails(batch.commit())
    }
  })

  it("can only be read by the sender and the recipient", async () => {
    await seed("chats/m1", { chatId: "alicebob", content: "hello", from: "alice", to: "bob", timestamp: Timestamp.now() })
    await assertSucceeds(getDoc(doc(as("alice"), "chats/m1")))
    await assertSucceeds(getDoc(doc(as("bob"), "chats/m1")))
    await assertFails(getDoc(doc(as("carol"), "chats/m1")))
    await assertFails(getDoc(doc(signedOut(), "chats/m1")))
  })

  it("allows the queries the chat page makes, but not listing every message", async () => {
    const db = as("alice")
    await assertSucceeds(getDocs(query(collection(db, "chats"), where("from", "==", "alice"))))
    await assertSucceeds(getDocs(query(collection(db, "chats"), where("to", "==", "alice"))))
    await assertFails(getDocs(collection(db, "chats")))
    await assertFails(getDocs(query(collection(db, "chats"), where("to", "==", "bob"))))
  })
})

// a gift offered the way app/lib/donations.ts offers one
function donation(giver: string, overrides: Record<string, unknown> = {}) {
  return {
    postId: "req1",
    postTitle: "Rice",
    giverUid: giver,
    requesterUid: "bob",
    chatId: [giver, "bob"].sort().join(""),
    attempt: 0,
    status: "requested",
    giverSent: false,
    requesterReceived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    closedAt: null,
    ...overrides,
  }
}

// an existing donation from alice to bob, in any state
async function seedDonation(overrides: Record<string, unknown> = {}, id = "req1_alice_0") {
  await seed(`donations/${id}`, {
    ...donation("alice"),
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  })
}

function change(db: Firestore, fields: Record<string, unknown>, id = "req1_alice_0") {
  return updateDoc(doc(db, "donations", id), { updatedAt: serverTimestamp(), ...fields })
}

// accepting reserves the request in the same write, as updateDonation does
function accept(db: Firestore, id = "req1_alice_0") {
  const batch = writeBatch(db)
  batch.update(doc(db, "donations", id), { status: "accepted", updatedAt: serverTimestamp() })
  batch.update(doc(db, "posts/req1"), { status: "reserved", reservedBy: id })
  return batch.commit()
}

// the second confirmation, written with its request marked completed as updateDonation does
function complete(db: Firestore, fields: Record<string, unknown>, id = "req1_alice_0") {
  const batch = writeBatch(db)
  batch.update(doc(db, "donations", id), { updatedAt: serverTimestamp(), status: "completed", closedAt: serverTimestamp(), ...fields })
  batch.update(doc(db, "posts/req1"), { status: "completed", completedBy: id })
  return batch.commit()
}

describe("donations", () => {
  beforeEach(async () => {
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [] })
  })

  it("can be offered for someone else's request", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "donations/req1_alice_0"), donation("alice")))
  })

  it("can't be offered for your own request, as someone else, or for a non-request post", async () => {
    await assertFails(setDoc(doc(as("bob"), "donations/req1_bob_0"), donation("bob")))
    await assertFails(setDoc(doc(as("carol"), "donations/req1_alice_0"), donation("alice")))
    await seed("posts/don1", { uid: "bob", type: "donation", title: "Rice" })
    await assertFails(setDoc(doc(as("alice"), "donations/don1_alice_0"), donation("alice", { postId: "don1" })))
    await assertFails(setDoc(doc(as("alice"), "donations/gone_alice_0"), donation("alice", { postId: "gone" })))
  })

  it("must match the post, the id pattern and the chat between the two users", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { postTitle: "Gold" })))
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { requesterUid: "carol" })))
    await assertFails(setDoc(doc(db, "donations/other"), donation("alice")))
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { chatId: "bobalice" })))
  })

  it("must start as a fresh offer", async () => {
    const db = as("alice")
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { status: "accepted" })))
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { giverSent: true })))
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { createdAt: Timestamp.fromMillis(0) })))
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice", { quantity: 5 })))
  })

  it("can't be offered between users who blocked each other", async () => {
    await seed("users/bob/blocked/alice", { createdAt: Timestamp.now() })
    await assertFails(setDoc(doc(as("alice"), "donations/req1_alice_0"), donation("alice")))
    await seed("users/carol/blocked/bob", { createdAt: Timestamp.now() })
    await assertFails(setDoc(doc(as("carol"), "donations/req1_carol_0"), donation("carol")))
  })

  it("never has two open offers from the same giver for the same request", async () => {
    await seedDonation()
    const db = as("alice")
    // overwriting the open offer is an update, which the rules don't allow
    await assertFails(setDoc(doc(db, "donations/req1_alice_0"), donation("alice")))
    await assertFails(setDoc(doc(db, "donations/req1_alice_1"), donation("alice", { attempt: 1 })))
    await assertFails(setDoc(doc(db, "donations/req1_alice_2"), donation("alice", { attempt: 2 })))
  })

  it.each(["rejected", "cancelled"])("can be offered again once the last one is %s", async (status) => {
    await seedDonation({ status, closedAt: Timestamp.now() })
    await assertSucceeds(setDoc(doc(as("alice"), "donations/req1_alice_1"), donation("alice", { attempt: 1 })))
  })

  it("can't be offered again once the last one is completed", async () => {
    await seedDonation({ status: "completed", giverSent: true, requesterReceived: true, closedAt: Timestamp.now() })
    await assertFails(setDoc(doc(as("alice"), "donations/req1_alice_1"), donation("alice", { attempt: 1 })))
  })

  it("can't be offered by anyone once the request is completed", async () => {
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_alice_0" })
    await assertFails(setDoc(doc(as("carol"), "donations/req1_carol_0"), donation("carol")))
  })

  it("can't be accepted once the request is completed or removed", async () => {
    await seed("donations/req1_carol_0", { ...donation("carol"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_alice_0" })
    await assertFails(change(as("bob"), { status: "accepted" }, "req1_carol_0"))
    await env.withSecurityRulesDisabled((context) => deleteDoc(doc(context.firestore(), "posts/req1")))
    await assertFails(change(as("bob"), { status: "accepted" }, "req1_carol_0"))
    // it can still be turned down
    await assertSucceeds(change(as("bob"), { status: "rejected", closedAt: serverTimestamp() }, "req1_carol_0"))
  })

  it("can't be accepted twice by deleting the request in between", async () => {
    await seedDonation()
    await seed("donations/req1_carol_0", { ...donation("carol"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    const db = as("bob")
    // not by accepting and deleting in one write either
    const batch = writeBatch(db)
    batch.update(doc(db, "donations/req1_alice_0"), { status: "accepted", updatedAt: serverTimestamp() })
    batch.delete(doc(db, "posts/req1"))
    await assertFails(batch.commit())
    await assertSucceeds(accept(db))
    await assertFails(deleteDoc(doc(db, "posts/req1")))
    await assertFails(accept(db, "req1_carol_0"))
  })

  it("is closed as inactive by either side once its request is deleted", async () => {
    const inactive = { status: "inactive", closedAt: serverTimestamp() }
    await seedDonation()
    await assertSucceeds(deleteDoc(doc(as("bob"), "posts/req1")))
    await assertFails(change(as("carol"), inactive))
    await assertSucceeds(change(as("alice"), inactive))
    await seedDonation()
    await assertSucceeds(change(as("bob"), inactive))
    // but not once it was accepted
    await seedDonation({ status: "accepted" })
    await assertFails(change(as("bob"), inactive))
  })

  // the request as it is once bob accepted alice's gift
  const reserved = { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "reserved", reservedBy: "req1_alice_0" }

  it("reserves its request in the same write that accepts it", async () => {
    await seedDonation()
    await assertFails(change(as("bob"), { status: "accepted" }))
    await assertSucceeds(accept(as("bob")))
  })

  it("can't reserve a request without accepting a donation for it", async () => {
    await seedDonation()
    await assertFails(updateDoc(doc(as("bob"), "posts/req1"), { status: "reserved", reservedBy: "req1_alice_0" }))
    // only the owner reserves it, even for an accepted donation
    await seedDonation({ status: "accepted" })
    await assertFails(updateDoc(doc(as("alice"), "posts/req1"), { status: "reserved", reservedBy: "req1_alice_0" }))
  })

  it("takes no new offers and can't accept another while reserved", async () => {
    await seedDonation({ status: "accepted" })
    await seed("donations/req1_carol_0", { ...donation("carol"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    await seed("posts/req1", reserved)
    await assertFails(setDoc(doc(as("dave"), "donations/req1_dave_0"), donation("dave")))
    const db = as("bob")
    const batch = writeBatch(db)
    batch.update(doc(db, "donations/req1_carol_0"), { status: "accepted", updatedAt: serverTimestamp() })
    batch.update(doc(db, "posts/req1"), { reservedBy: "req1_carol_0" })
    await assertFails(batch.commit())
    // a waiting offer isn't closed as inactive, as the request may open again
    await assertFails(change(as("carol"), { status: "inactive", closedAt: serverTimestamp() }, "req1_carol_0"))
  })

  it("reopens its request when the giver cancels it", async () => {
    await seedDonation({ status: "accepted" })
    await seed("posts/req1", reserved)
    const cancel = { status: "cancelled", closedAt: serverTimestamp() }
    await assertFails(change(as("alice"), cancel))
    const db = as("alice")
    const batch = writeBatch(db)
    batch.update(doc(db, "donations/req1_alice_0"), { ...cancel, updatedAt: serverTimestamp() })
    batch.update(doc(db, "posts/req1"), { status: "open", reservedBy: deleteField() })
    await assertSucceeds(batch.commit())
    // and someone else can offer once it is open again
    await assertSucceeds(setDoc(doc(as("carol"), "donations/req1_carol_0"), donation("carol")))
  })

  it("can't reopen a reserved request while its donation is still underway", async () => {
    await seedDonation({ status: "disputed", giverSent: true })
    await seed("posts/req1", reserved)
    for (const uid of ["alice", "bob", "carol"]) {
      await assertFails(updateDoc(doc(as(uid), "posts/req1"), { status: "open", reservedBy: deleteField() }))
    }
  })

  it("completes a reserved request only with the donation it is reserved for", async () => {
    await seed("posts/req1", { ...reserved, reservedBy: "req1_carol_0" })
    await seedDonation({ status: "completed", giverSent: true, requesterReceived: true, closedAt: Timestamp.now() })
    await assertFails(updateDoc(doc(as("bob"), "posts/req1"), { status: "completed", completedBy: "req1_alice_0" }))
    await seed("posts/req1", reserved)
    await assertSucceeds(updateDoc(doc(as("bob"), "posts/req1"), { status: "completed", completedBy: "req1_alice_0" }))
  })

  it("marks its request completed in the same write that completes it", async () => {
    await seedDonation({ status: "accepted", giverSent: true })
    const db = as("bob")
    const batch = writeBatch(db)
    batch.update(doc(db, "donations/req1_alice_0"), {
      requesterReceived: true, status: "completed", closedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })
    batch.update(doc(db, "posts/req1"), { status: "completed", completedBy: "req1_alice_0" })
    await assertSucceeds(batch.commit())
  })

  it("can't be completed while its request is left open", async () => {
    await seedDonation({ status: "accepted", giverSent: true })
    const completed = { requesterReceived: true, status: "completed", closedAt: serverTimestamp() }
    await assertFails(change(as("bob"), completed))
    // the giver's confirmation can't skip it either
    await seedDonation({ status: "accepted", requesterReceived: true })
    await assertFails(change(as("alice"), { giverSent: true, status: "completed", closedAt: serverTimestamp() }))
    await assertSucceeds(complete(as("alice"), { giverSent: true }))
  })

  it("can be completed without touching its request once that is already completed or removed", async () => {
    await seedDonation({ status: "accepted", giverSent: true })
    const completed = { requesterReceived: true, status: "completed", closedAt: serverTimestamp() }
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_carol_0" })
    await assertSucceeds(change(as("bob"), completed))
    await seedDonation({ status: "accepted", giverSent: true })
    await env.withSecurityRulesDisabled((context) => deleteDoc(doc(context.firestore(), "posts/req1")))
    await assertSucceeds(change(as("bob"), completed))
  })

  it("can't mark a request completed without completing a donation for it", async () => {
    await seedDonation({ status: "accepted", giverSent: true })
    // the owner, the giver and a stranger alike
    for (const uid of ["bob", "alice", "carol"]) {
      await assertFails(updateDoc(doc(as(uid), "posts/req1"), { status: "completed", completedBy: "req1_alice_0" }))
    }
    // a completed donation for another request doesn't count
    await seed("posts/req2", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [] })
    await seedDonation({ status: "completed", giverSent: true, requesterReceived: true, closedAt: Timestamp.now() })
    await assertFails(updateDoc(doc(as("bob"), "posts/req2"), { status: "completed", completedBy: "req1_alice_0" }))
    // and a stranger can't use someone else's completed donation
    await assertFails(updateDoc(doc(as("carol"), "posts/req1"), { status: "completed", completedBy: "req1_alice_0" }))
    await assertSucceeds(updateDoc(doc(as("alice"), "posts/req1"), { status: "completed", completedBy: "req1_alice_0" }))
  })

  it("is closed as inactive by either side once its request is completed by another donation", async () => {
    await seed("donations/req1_carol_0", { ...donation("carol"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    const inactive = { status: "inactive", closedAt: serverTimestamp() }
    // not while the request is still open
    await assertFails(change(as("bob"), inactive, "req1_carol_0"))
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_alice_0" })
    await assertFails(change(as("alice"), inactive, "req1_carol_0"))
    await assertFails(change(as("bob"), { status: "inactive" }, "req1_carol_0"))
    await assertSucceeds(change(as("carol"), inactive, "req1_carol_0"))
    await seed("donations/req1_carol_0", { ...donation("carol"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    await assertSucceeds(change(as("bob"), inactive, "req1_carol_0"))
  })

  it("isn't closed as inactive once it was accepted", async () => {
    await seed("donations/req1_carol_0", { ...donation("carol"), status: "accepted", createdAt: Timestamp.now(), updatedAt: Timestamp.now() })
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_alice_0" })
    await assertFails(change(as("bob"), { status: "inactive", closedAt: serverTimestamp() }, "req1_carol_0"))
  })

  it("can't reopen a completed request", async () => {
    await seedDonation({ status: "completed", giverSent: true, requesterReceived: true, closedAt: Timestamp.now() })
    await seed("posts/req1", { uid: "bob", type: "request", title: "Rice", content: "need rice", mediaPaths: [], mediaTypes: [], status: "completed", completedBy: "req1_alice_0" })
    await assertFails(updateDoc(doc(as("bob"), "posts/req1"), { status: "open" }))
    await assertFails(updateDoc(doc(as("bob"), "posts/req1"), { completedBy: "other" }))
  })

  it("can only be read by the giver and the requester", async () => {
    await seedDonation()
    await assertSucceeds(getDoc(doc(as("alice"), "donations/req1_alice_0")))
    await assertSucceeds(getDoc(doc(as("bob"), "donations/req1_alice_0")))
    await assertFails(getDoc(doc(as("carol"), "donations/req1_alice_0")))
    await assertFails(getDoc(doc(signedOut(), "donations/req1_alice_0")))
  })

  it("allows the queries the app makes, but not listing every donation", async () => {
    const db = as("alice")
    await assertSucceeds(getDocs(query(collection(db, "donations"), where("giverUid", "==", "alice"))))
    await assertSucceeds(getDocs(query(collection(db, "donations"), where("requesterUid", "==", "alice"))))
    await assertSucceeds(getDocs(query(collection(db, "donations"), where("giverUid", "==", "alice"), where("postId", "==", "req1"))))
    await assertFails(getDocs(collection(db, "donations")))
    await assertFails(getDocs(query(collection(db, "donations"), where("postId", "==", "req1"))))
  })

  it("can only be accepted or rejected by the requester", async () => {
    await seedDonation()
    await assertFails(accept(as("alice")))
    await assertFails(accept(as("carol")))
    await assertSucceeds(accept(as("bob")))
  })

  it("is stamped closed when rejected", async () => {
    await seedDonation()
    await assertFails(change(as("bob"), { status: "rejected" }))
    await assertSucceeds(change(as("bob"), { status: "rejected", closedAt: serverTimestamp() }))
  })

  it("can't be accepted once the users have blocked each other", async () => {
    await seedDonation()
    await seed("users/alice/blocked/bob", { createdAt: Timestamp.now() })
    await assertFails(accept(as("bob")))
  })

  it("can't skip states or change who and what it is for", async () => {
    await seedDonation()
    await assertFails(change(as("bob"), { status: "completed", closedAt: serverTimestamp() }))
    await assertFails(change(as("bob"), { status: "accepted", giverSent: true }))
    await assertFails(change(as("bob"), { status: "accepted", postTitle: "Gold" }))
    await assertFails(change(as("bob"), { status: "accepted", updatedAt: Timestamp.fromMillis(0) }))
  })

  it("can be cancelled by either side before it is accepted", async () => {
    await seedDonation()
    await assertFails(change(as("carol"), { status: "cancelled", closedAt: serverTimestamp() }))
    await assertSucceeds(change(as("bob"), { status: "cancelled", closedAt: serverTimestamp() }))
  })

  it("can't be cancelled by the requester once accepted, as the items may already be on their way", async () => {
    await seedDonation({ status: "accepted" })
    await seed("posts/req1", reserved)
    const db = as("bob")
    const batch = writeBatch(db)
    batch.update(doc(db, "donations/req1_alice_0"), { status: "cancelled", closedAt: serverTimestamp(), updatedAt: serverTimestamp() })
    batch.update(doc(db, "posts/req1"), { status: "open", reservedBy: deleteField() })
    await assertFails(batch.commit())
    await assertFails(change(as("bob"), { status: "disputed" }))
  })

  it("can be cancelled by the giver once accepted", async () => {
    await seedDonation({ status: "accepted" })
    await assertFails(change(as("carol"), { status: "cancelled", closedAt: serverTimestamp() }))
    await assertSucceeds(change(as("alice"), { status: "cancelled", closedAt: serverTimestamp() }))
    // closed for good, and kept as history
    await assertFails(change(as("bob"), { status: "cancelled", closedAt: serverTimestamp() }))
    await assertFails(change(as("alice"), { giverSent: true }))
    await assertFails(deleteDoc(doc(as("alice"), "donations/req1_alice_0")))
  })

  it("becomes disputed instead of cancelled once delivery was confirmed", async () => {
    await seedDonation({ status: "accepted", giverSent: true })
    await assertFails(change(as("bob"), { status: "cancelled", closedAt: serverTimestamp() }))
    await assertSucceeds(change(as("bob"), { status: "disputed" }))
  })

  it("lets each side confirm only their own half of the delivery", async () => {
    await seedDonation({ status: "accepted" })
    await assertFails(change(as("bob"), { giverSent: true }))
    await assertFails(change(as("alice"), { requesterReceived: true }))
    await assertFails(change(as("alice"), { giverSent: true, requesterReceived: true, status: "completed", closedAt: serverTimestamp() }))
    await assertSucceeds(change(as("alice"), { giverSent: true }))
    await assertFails(change(as("alice"), { giverSent: false }))
  })

  it("lets the requester confirm receipt only after the giver marked the items as sent", async () => {
    await seedDonation({ status: "accepted" })
    await assertFails(change(as("bob"), { requesterReceived: true }))
    await assertFails(change(as("bob"), { requesterReceived: true, status: "completed", closedAt: serverTimestamp() }))
  })

  it("can't be confirmed before it is accepted", async () => {
    await seedDonation()
    await assertFails(change(as("alice"), { giverSent: true }))
  })

  it("is completed only by the second confirmation", async () => {
    await seedDonation({ status: "accepted" })
    await assertFails(change(as("alice"), { giverSent: true, status: "completed", closedAt: serverTimestamp() }))
    await assertSucceeds(change(as("alice"), { giverSent: true }))
    await assertFails(change(as("bob"), { requesterReceived: true }))
    await assertSucceeds(complete(as("bob"), { requesterReceived: true }))
  })

  it("can still be completed by both confirmations while disputed", async () => {
    await seedDonation({ status: "disputed", giverSent: true })
    await assertFails(change(as("bob"), { status: "cancelled", closedAt: serverTimestamp() }))
    await assertSucceeds(complete(as("bob"), { requesterReceived: true }))
  })
})

it("denies every other collection", async () => {
  await assertFails(getDoc(doc(as("alice"), "transactions/t1")))
  await assertFails(setDoc(doc(as("alice"), "transactions/t1"), { status: "open" }))
})
