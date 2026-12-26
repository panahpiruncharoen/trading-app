// a file is uploaded before its message is sent, so a new one may still be waiting for its message
export const MIN_AGE_MS = 24 * 60 * 60 * 1000
const PAGE_SIZE = 100

// ids firestore refuses, so no message can have them; looking one up would fail the whole sweep
function canBeMessageId(id) {
  return id !== "" && id !== "." && id !== ".." && !/^__.*__$/.test(id)
}

// deletes chat photos and videos that no message points to, such as those whose message was refused;
// files with a message are kept, as they may be proof in a dispute.
// if the messages can't be read this throws before deleting anything on that page
export async function sweepChatFiles(bucket, db, now = Date.now()) {
  let deleted = 0
  let pageToken
  do {
    const [files, next] = await bucket.getFiles({ prefix: "chats/", maxResults: PAGE_SIZE, pageToken, autoPaginate: false })
    const old = files.filter((file) => now - Date.parse(file.metadata.timeCreated) > MIN_AGE_MS)
    // chats/{from}/{to}/{messageId}, see chatMediaPath in app/lib/chat.ts
    const ids = [...new Set(old.map((file) => file.name.split("/").at(-1)).filter(canBeMessageId))]
    const messages = ids.length > 0 ? await db.getAll(...ids.map((id) => db.doc(`chats/${id}`))) : []
    const used = new Set(messages.filter((message) => message.exists).map((message) => message.get("mediaPath")))
    const orphans = old.filter((file) => !used.has(file.name))
    await Promise.all(orphans.map((file) => file.delete({ ignoreNotFound: true })))
    deleted += orphans.length
    pageToken = next?.pageToken
  } while (pageToken)
  return deleted
}
