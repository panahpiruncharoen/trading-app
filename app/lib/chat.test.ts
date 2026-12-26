import { describe, expect, it } from "vitest"
import { chatMediaPath, getChatId, groupBySender, previewOf, type Message } from "~/lib/chat"

function message(id: string, from: string): Message {
  return { id, chatId: "ab", content: id, from, to: from === "a" ? "b" : "a", timestamp: new Date(0) }
}

describe("getChatId", () => {
  it("is the same whichever user starts the chat", () => {
    expect(getChatId("alice", "bob")).toBe(getChatId("bob", "alice"))
  })

  it("puts the smaller uid first, as firestore.rules expects", () => {
    expect(getChatId("zed", "amy")).toBe("amyzed")
    expect(getChatId("B", "a")).toBe("Ba")
  })
})

describe("groupBySender", () => {
  it("returns no groups for no messages", () => {
    expect(groupBySender([])).toEqual([])
  })

  it("groups consecutive messages from the same sender", () => {
    const messages = [message("1", "a"), message("2", "a"), message("3", "b"), message("4", "a")]
    expect(groupBySender(messages).map((group) => group.map((m) => m.id))).toEqual([["1", "2"], ["3"], ["4"]])
  })
})

describe("chatMediaPath", () => {
  it("names the file by sender, recipient and message, as storage.rules expects", () => {
    expect(chatMediaPath("alice", "bob", "m1")).toBe("chats/alice/bob/m1")
  })
})

describe("previewOf", () => {
  it("shows the text, or what was sent when there is none", () => {
    expect(previewOf(message("hi", "a"))).toBe("hi")
    expect(previewOf({ ...message("", "a"), media: { path: "p", type: "image" } })).toBe("Sent a photo")
    expect(previewOf({ ...message("", "a"), media: { path: "p", type: "video" } })).toBe("Sent a video")
  })
})
