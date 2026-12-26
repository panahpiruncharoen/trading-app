import { readFileSync } from "node:fs"
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { doc, setDoc } from "firebase/firestore"
import { deleteObject, getBytes, listAll, ref, uploadBytes, type StorageReference } from "firebase/storage"

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-trading-app",
    storage: { rules: readFileSync("storage.rules", "utf8") },
  })
})

// env.clearStorage only deletes files outside of any folder
async function clear(folder: StorageReference): Promise<void> {
  const { items, prefixes } = await listAll(folder)
  await Promise.all([...items.map((item) => deleteObject(item)), ...prefixes.map(clear)])
}

beforeEach(async () => {
  await env.withSecurityRulesDisabled((context) => clear(ref(context.storage())))
  await env.clearFirestore()
})

afterAll(async () => {
  await env.cleanup()
})

function as(uid: string) {
  return env.authenticatedContext(uid).storage()
}

function upload(storage: ReturnType<typeof as>, path: string, size = 10, contentType = "image/png") {
  return uploadBytes(ref(storage, path), new Uint8Array(size), { contentType })
}

// lets this user upload this one chat file, the way reserveUpload in app/lib/chat.ts does
async function reserve(from: string, to: string, messageId: string) {
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "chatUploads", from), { to, messageId }))
}

async function uploadReserved(messageId: string, size?: number, contentType?: string) {
  await reserve("alice", "bob", messageId)
  return upload(as("alice"), `chats/alice/bob/${messageId}`, size, contentType)
}

// lets this user upload this many files for this one post, the way reserveUploads in app/routes/post.tsx does
async function reservePost(uid: string, postId: string, files: number) {
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "postUploads", uid), { postId, files }))
}

describe("post media", () => {
  beforeEach(() => reservePost("alice", "p1", 5))

  it("can only be uploaded once reserved, for that post and that many files", async () => {
    await assertFails(upload(as("alice"), "posts/alice/p2/0"))
    await assertFails(upload(as("bob"), "posts/bob/p1/0"))
    await reservePost("alice", "p2", 2)
    await assertFails(upload(as("alice"), "posts/alice/p1/0"))
    await assertFails(upload(as("alice"), "posts/alice/p2/2"))
    await assertSucceeds(upload(as("alice"), "posts/alice/p2/0"))
    await assertSucceeds(upload(as("alice"), "posts/alice/p2/1"))
  })

  it("can be uploaded by the post's author at index 0 to 4", async () => {
    for (const index of [0, 4]) {
      await assertSucceeds(upload(as("alice"), `posts/alice/p1/${index}`))
    }
  })

  it("can't be uploaded past index 4 or with another name", async () => {
    await assertFails(upload(as("alice"), "posts/alice/p1/5"))
    await assertFails(upload(as("alice"), "posts/alice/p1/10"))
    await assertFails(upload(as("alice"), "posts/alice/p1/photo.png"))
  })

  it("can't be uploaded into someone else's folder or while signed out", async () => {
    await assertFails(upload(as("bob"), "posts/alice/p1/0"))
    await assertFails(upload(env.unauthenticatedContext().storage(), "posts/alice/p1/0"))
  })

  it("must be a photo or video, and photos under 5 MB", async () => {
    await assertFails(upload(as("alice"), "posts/alice/p1/0", 10, "text/plain"))
    await assertFails(upload(as("alice"), "posts/alice/p1/1", 5 * 1024 * 1024))
    await assertSucceeds(upload(as("alice"), "posts/alice/p1/2", 5 * 1024 * 1024 - 1))
  })

  it("can be a video under 20 MB", async () => {
    await assertSucceeds(upload(as("alice"), "posts/alice/p1/0", 20 * 1024 * 1024 - 1, "video/mp4"))
    await assertFails(upload(as("alice"), "posts/alice/p1/1", 20 * 1024 * 1024, "video/mp4"))
    // the larger limit is for videos only
    await assertFails(upload(as("alice"), "posts/alice/p1/2", 6 * 1024 * 1024, "image/png"))
  })

  it("can be read by anyone but only deleted by the author", async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await uploadBytes(ref(context.storage(), "posts/alice/p1/0"), new Uint8Array(10), { contentType: "image/png" })
    })
    await assertSucceeds(getBytes(ref(env.unauthenticatedContext().storage(), "posts/alice/p1/0")))
    await assertFails(deleteObject(ref(as("bob"), "posts/alice/p1/0")))
    await assertSucceeds(deleteObject(ref(as("alice"), "posts/alice/p1/0")))
  })
})

describe("chat media", () => {
  it("can be uploaded by the sender as a photo under 2 MB or a video under 20 MB", async () => {
    await assertSucceeds(uploadReserved("m1", 2 * 1024 * 1024 - 1, "image/jpeg"))
    await assertSucceeds(uploadReserved("m2", 20 * 1024 * 1024 - 1, "video/mp4"))
    await assertFails(uploadReserved("m3", 2 * 1024 * 1024, "image/jpeg"))
    await assertFails(uploadReserved("m4", 20 * 1024 * 1024, "video/mp4"))
    await assertFails(uploadReserved("m5", 10, "application/pdf"))
  })

  it("can't be uploaded as someone else, to yourself, over an existing file or while signed out", async () => {
    await assertSucceeds(uploadReserved("m0"))
    await assertFails(uploadReserved("m0"))
    await reserve("alice", "bob", "m1")
    await assertFails(upload(as("bob"), "chats/alice/bob/m1"))
    await assertFails(upload(env.unauthenticatedContext().storage(), "chats/alice/bob/m1"))
    await reserve("alice", "alice", "m1")
    await assertFails(upload(as("alice"), "chats/alice/alice/m1"))
  })

  it("can only be uploaded once reserved, for that message and recipient", async () => {
    await assertFails(upload(as("alice"), "chats/alice/bob/m1"))
    await reserve("alice", "bob", "m1")
    await assertFails(upload(as("alice"), "chats/alice/bob/m2"))
    await assertFails(upload(as("alice"), "chats/alice/carol/m1"))
    await assertSucceeds(upload(as("alice"), "chats/alice/bob/m1"))
  })

  it("can't be uploaded by a user the recipient has blocked, even if already reserved", async () => {
    await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "users/bob/blocked/alice"), {}))
    await assertFails(uploadReserved("m1"))
  })

  it("can only be seen by the two people in the chat, and only deleted by the sender while it has no message", async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await uploadBytes(ref(context.storage(), "chats/alice/bob/m1"), new Uint8Array(10), { contentType: "image/jpeg" })
    })
    await assertSucceeds(getBytes(ref(as("alice"), "chats/alice/bob/m1")))
    await assertSucceeds(getBytes(ref(as("bob"), "chats/alice/bob/m1")))
    await assertFails(getBytes(ref(as("carol"), "chats/alice/bob/m1")))
    await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), "chats/alice/bob/m1")))
    await assertFails(deleteObject(ref(as("bob"), "chats/alice/bob/m1")))
    await assertSucceeds(deleteObject(ref(as("alice"), "chats/alice/bob/m1")))
  })

  it("can't be deleted or replaced by anyone once its message was sent", async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      for (const id of ["m1", "m2"]) {
        await uploadBytes(ref(context.storage(), `chats/alice/bob/${id}`), new Uint8Array(10), { contentType: "image/jpeg" })
      }
      await setDoc(doc(context.firestore(), "chats/m1"), { from: "alice", to: "bob", mediaPath: "chats/alice/bob/m1", mediaType: "image" })
    })
    await assertFails(deleteObject(ref(as("alice"), "chats/alice/bob/m1")))
    await assertFails(deleteObject(ref(as("bob"), "chats/alice/bob/m1")))
    await assertFails(uploadReserved("m1"))
    await assertSucceeds(getBytes(ref(as("bob"), "chats/alice/bob/m1")))
    // another file's message doesn't matter
    await assertSucceeds(deleteObject(ref(as("alice"), "chats/alice/bob/m2")))
  })
})

it("denies every other path", async () => {
  await assertFails(upload(as("alice"), "avatars/alice"))
  await assertFails(getBytes(ref(as("alice"), "avatars/alice")))
})
