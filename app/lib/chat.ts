import { collection, doc, runTransaction, serverTimestamp, writeBatch, type Firestore } from "firebase/firestore"
import { deleteObject, ref, uploadBytes, type FirebaseStorage } from "firebase/storage"
import { mediaTypeOf, type MediaType } from "~/lib/media"

export type Message = {
  id: string
  chatId: string
  content: string
  from: string
  to: string
  timestamp: Date
  // a photo or video sent with the message, see chatMediaPath
  media?: { path: string, type: MediaType }
}

// sorted so both users end up with the same chatId
// keep in sync with the chatId check in firestore.rules
export function getChatId(uid1: string, uid2: string) {
  return [uid1, uid2].sort().join("")
}

// named by the message it belongs to, so the rules can tie the two together
// keep in sync with storage.rules and the chats rules in firestore.rules
export function chatMediaPath(from: string, to: string, messageId: string) {
  return `chats/${from}/${to}/${messageId}`
}

// what the conversation list shows for a message
export function previewOf(message: Message) {
  if (message.content) return message.content
  return message.media?.type === "video" ? "Sent a video" : "Sent a photo"
}

// photos and videos a user can send per window of at least a day; keep in sync with chatUploads in firestore.rules
export const MAX_UPLOADS = 50

// storage.rules only accepts a chat file that was reserved here first, which is refused once the user has sent too many
function reserveUpload(db: Firestore, from: string, to: string, messageId: string) {
  const reservation = doc(db, "chatUploads", from)
  return runTransaction(db, async (transaction) => {
    const last = (await transaction.get(reservation)).data()
    // a full window is replaced by a new one, which the rules refuse until a day has passed
    const next = last && last.count < MAX_UPLOADS
      ? { windowStart: last.windowStart, count: last.count + 1 }
      : { windowStart: serverTimestamp(), count: 1 }
    transaction.set(reservation, { to, messageId, ...next })
  })
}

// the rules only accept a message together with its rate limit update;
// a photo or video is uploaded first, and removed again if the message is then refused
export async function sendMessage(
  db: Firestore,
  from: string,
  to: string,
  content: string,
  media?: { storage: FirebaseStorage, file: File },
) {
  const message = doc(collection(db, "chats"))
  const type = media ? mediaTypeOf(media.file.type) : null
  const path = chatMediaPath(from, to, message.id)
  if (media) {
    if (!type) throw new Error("Only photos and videos can be sent")
    await reserveUpload(db, from, to, message.id)
    await uploadBytes(ref(media.storage, path), media.file, { contentType: media.file.type })
  }
  const batch = writeBatch(db)
  batch.set(message, {
    chatId: getChatId(from, to),
    content,
    from,
    to,
    timestamp: serverTimestamp(),
    ...(media && { mediaPath: path, mediaType: type }),
  })
  batch.set(doc(db, "rateLimits", from), { lastMessageAt: serverTimestamp() })
  try {
    await batch.commit()
  } catch (error) {
    if (media) await deleteObject(ref(media.storage, path)).catch(() => {})
    throw error
  }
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
