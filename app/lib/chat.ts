import { collection, doc, serverTimestamp, writeBatch, type Firestore } from "firebase/firestore"

export type Message = {
  id: string
  chatId: string
  content: string
  from: string
  to: string
  timestamp: Date
}

// sorted so both users end up with the same chatId
// keep in sync with the chatId check in firestore.rules
export function getChatId(uid1: string, uid2: string) {
  return [uid1, uid2].sort().join("")
}

// the rules only accept a message together with its rate limit update
export function sendMessage(db: Firestore, from: string, to: string, content: string) {
  const batch = writeBatch(db)
  batch.set(doc(collection(db, "chats")), {
    chatId: getChatId(from, to),
    content,
    from,
    to,
    timestamp: serverTimestamp(),
  })
  batch.set(doc(db, "rateLimits", from), { lastMessageAt: serverTimestamp() })
  return batch.commit()
}

// consecutive messages from the same sender are shown as one group
export function groupBySender(messages: Message[]) {
  const groups: Message[][] = []
  for (const message of messages) {
    const last = groups.at(-1)
    if (last && last[0].from === message.from) {
      last.push(message)
    } else {
      groups.push([message])
    }
  }
  return groups
}
