// a file is uploaded before its message or post is made, so a new one may still be waiting for it
export const MIN_AGE_MS = 24 * 60 * 60 * 1000
const PAGE_SIZE = 100

// ids firestore refuses, so no document can have them; looking one up would fail the whole sweep
function canBeId(id) {
  return id !== "" && id !== "." && id !== ".." && !/^__.*__$/.test(id)
}

// deletes old files in a folder whose document, named by one part of the file's path, doesn't use them.
// if the documents can't be read this throws before deleting anything on that page
async function sweep(bucket, db, { folder, idPart, uses }, now) {
  let deleted = 0
  let pageToken
  do {
    const [files, next] = await bucket.getFiles({ prefix: `${folder}/`, maxResults: PAGE_SIZE, pageToken, autoPaginate: false })
    const old = files.filter((file) => now - Date.parse(file.metadata.timeCreated) > MIN_AGE_MS)
    const idOf = (file) => file.name.split("/")[idPart] ?? ""
    const ids = [...new Set(old.map(idOf).filter(canBeId))]
    const found = ids.length > 0 ? await db.getAll(...ids.map((id) => db.doc(`${folder}/${id}`))) : []
    const documents = new Map(found.filter((document) => document.exists).map((document) => [document.id, document]))
    const orphans = old.filter((file) => {
      const document = documents.get(idOf(file))
      return !document || !uses(document, file.name)
    })
    await Promise.all(orphans.map((file) => file.delete({ ignoreNotFound: true })))
    deleted += orphans.length
    pageToken = next?.pageToken
  } while (pageToken)
  return deleted
}

// chats/{from}/{to}/{messageId}, see chatMediaPath in app/lib/chat.ts;
// files with a message are kept, as they may be proof in a dispute
export function sweepChatFiles(bucket, db, now = Date.now()) {
  return sweep(bucket, db, {
    folder: "chats",
    idPart: 3,
    uses: (message, path) => message.get("mediaPath") === path,
  }, now)
}

// posts/{uid}/{postId}/{index}; every file of an existing post is kept, even one missing from its mediaPaths,
// as posts made before that field existed don't have it
export function sweepPostFiles(bucket, db, now = Date.now()) {
  return sweep(bucket, db, {
    folder: "posts",
    idPart: 2,
    uses: (post, path) => post.get("uid") === path.split("/")[1],
  }, now)
}
