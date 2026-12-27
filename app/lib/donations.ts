import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  type DocumentSnapshot,
  type Firestore,
} from "firebase/firestore"
import { getChatId, sendMessage } from "~/lib/chat"

// keep in sync with the donations rules in firestore.rules
export type DonationStatus = "requested" | "accepted" | "rejected" | "cancelled" | "disputed" | "completed" | "inactive"
export type DonationAction = "accept" | "reject" | "cancel" | "confirm"

export type Donation = {
  id: string
  postId: string
  postTitle: string
  giverUid: string
  requesterUid: string
  chatId: string
  attempt: number
  status: DonationStatus
  giverSent: boolean
  requesterReceived: boolean
  createdAt: Date | null
  updatedAt: Date | null
  closedAt: Date | null
}

export const DonationStatusList: Record<DonationStatus, { label: string, description: string }> = {
  requested: { label: "Requested", description: "Waiting for the requester to accept or reject the offer" },
  accepted: { label: "Accepted", description: "The giver marks the items as sent, then the requester confirms receiving them" },
  rejected: { label: "Rejected", description: "The requester didn't accept this offer" },
  cancelled: { label: "Cancelled", description: "This donation was cancelled" },
  disputed: { label: "Disputed", description: "Only one side confirmed delivery; the items stay reserved until it's resolved" },
  completed: { label: "Completed", description: "Both sides confirmed delivery" },
  inactive: { label: "Inactive", description: "The request was fulfilled by another donation or deleted before this offer was answered" },
}

const CLOSED: DonationStatus[] = ["rejected", "cancelled", "completed", "inactive"]

export function isClosed(status: DonationStatus) {
  return CLOSED.includes(status)
}

// where a donation is listed; each donation is in exactly one section at a time
// - active: still underway (requested, accepted, disputed)
// - inactive: rejected or inactive less than 3 days ago, on the exchanges page
// - history: cancelled and completed ones straight away, and every other closed one after those 3 days
export type DonationSection = "active" | "inactive" | "history"

export const VISIBLE_AFTER_CLOSING_MS = 3 * 24 * 60 * 60 * 1000

export function getSection(donation: Donation, now = Date.now()): DonationSection {
  if (!isClosed(donation.status)) return "active"
  if (donation.status === "cancelled" || donation.status === "completed") return "history"
  // closedAt is only missing for a moment, before the server's timestamp is estimated
  if (!donation.closedAt) return "inactive"
  return donation.closedAt.getTime() + VISIBLE_AFTER_CLOSING_MS > now ? "inactive" : "history"
}

// when the next inactive donation moves to history, so a page left open can follow it
export function nextSectionChange(donations: Donation[], now = Date.now()) {
  const times = donations
    .filter((donation) => getSection(donation, now) === "inactive" && donation.closedAt)
    .map((donation) => donation.closedAt!.getTime() + VISIBLE_AFTER_CLOSING_MS)
  return times.length > 0 ? Math.min(...times) : null
}

// one id per attempt, so the rules can tell whether the previous attempt is closed
export function getDonationId(postId: string, giverUid: string, attempt: number) {
  return `${postId}_${giverUid}_${attempt}`
}

export function partnerOf(donation: Donation, uid: string) {
  return donation.giverUid === uid ? donation.requesterUid : donation.giverUid
}

export function fromSnapshot(snapshot: DocumentSnapshot): Donation {
  // estimate so a change shows up before the server sets the timestamps
  const data = snapshot.data({ serverTimestamps: "estimate" })!
  return {
    id: snapshot.id,
    postId: data.postId,
    postTitle: data.postTitle,
    giverUid: data.giverUid,
    requesterUid: data.requesterUid,
    chatId: data.chatId,
    attempt: data.attempt,
    status: data.status,
    giverSent: data.giverSent,
    requesterReceived: data.requesterReceived,
    createdAt: data.createdAt?.toDate() ?? null,
    updatedAt: data.updatedAt?.toDate() ?? null,
    closedAt: data.closedAt?.toDate() ?? null,
  }
}

type Transition = {
  status: DonationStatus
  giverSent?: true
  requesterReceived?: true
  // the message sent to the other user, in the existing chat
  message: string
}

// what `action` by `uid` does to a donation, or null if they aren't allowed to
// mirrors the update rules in firestore.rules, which have the final say
export function getTransition(donation: Donation, uid: string, action: DonationAction): Transition | null {
  const isGiver = uid === donation.giverUid
  const isRequester = uid === donation.requesterUid
  const title = `"${donation.postTitle}"`
  switch (action) {
    case "accept":
    case "reject":
      if (!isRequester || donation.status !== "requested") return null
      return action === "accept"
        ? { status: "accepted", message: `I accepted your offer of ${title}. Let's arrange the delivery here.` }
        : { status: "rejected", message: `Thank you, but I can't accept your offer of ${title}.` }
    case "cancel":
      if (!(isGiver || isRequester) || !["requested", "accepted"].includes(donation.status)) return null
      // once the requester accepts, the giver may already have sent the items without marking
      // them as sent, so only the giver can cancel; the requester can report a problem once
      // the giver confirms sending
      if (isRequester && donation.status === "accepted" && !donation.giverSent) return null
      return donation.giverSent || donation.requesterReceived
        ? { status: "disputed", message: `I reported a problem with the donation of ${title}, so it is now disputed.` }
        : { status: "cancelled", message: `I cancelled the donation of ${title}.` }
    case "confirm": {
      if (!["accepted", "disputed"].includes(donation.status)) return null
      if (isGiver && !donation.giverSent) {
        const status = donation.requesterReceived ? "completed" : donation.status
        return { status, giverSent: true, message: status === "completed"
          ? `I confirmed sending ${title}. The donation is complete!`
          : `I've sent ${title}. Please confirm once you receive it.` }
      }
      // the requester can only confirm receiving items the giver has marked as sent
      if (isRequester && donation.giverSent && !donation.requesterReceived) {
        return { status: "completed", requesterReceived: true,
          message: `I received ${title}. The donation is complete, thank you!` }
      }
      return null
    }
  }
}

export function getAllowedActions(donation: Donation, uid: string) {
  return (["accept", "reject", "confirm", "cancel"] as const)
    .filter((action) => getTransition(donation, uid, action))
}

// the newest attempt is the only one that can still be open
export function getLatest(donations: Donation[]) {
  return donations.reduce<Donation | undefined>(
    (latest, donation) => !latest || donation.attempt > latest.attempt ? donation : latest, undefined)
}

// the message is a courtesy; the donation itself is already saved, so a message
// rejected by the rate limit or a block is only logged
async function notify(db: Firestore, from: string, to: string, content: string) {
  try {
    await sendMessage(db, from, to, content)
  } catch (error) {
    console.error("donation message not sent:", error)
  }
}

async function getGifts(db: Firestore, giverUid: string, postId: string) {
  // giverUid first, so the query can be proven against the read rule
  const snapshot = await getDocs(query(collection(db, "donations"),
    where("giverUid", "==", giverUid), where("postId", "==", postId)))
  return snapshot.docs.map(fromSnapshot)
}

type RequestPost = { id: string, uid: string, title: string }

// keep in sync with posts.status in firestore.rules; posts made before status existed are open
// a request is reserved while the donation the owner accepted for it is underway, and open
// again if that donation is cancelled; a later "partial" status could let several givers
// donate toward one request
export type RequestStatus = "open" | "reserved" | "completed"

export function getRequestStatus(data: { status?: unknown } | undefined): RequestStatus {
  const status = data?.status
  return status === "completed" || status === "reserved" ? status : "open"
}

// a request that is reserved or completed stays, as its status is what stops a second donation
// for it; keep in sync with the posts delete rule in firestore.rules
export function canDeletePost(post: { type?: unknown, status?: unknown }) {
  return post.type !== "request" || getRequestStatus(post) === "open"
}

export const REQUEST_COMPLETED = "This request has already been fulfilled"
export const REQUEST_RESERVED = "This request has already accepted someone else's offer"

// a giver can offer again once their previous attempt was rejected or cancelled (including a
// dispute resolved as unsuccessful), straight away; keep in sync with the donations create rule
export function canOfferAgain(latest: Donation | undefined) {
  return !latest || latest.status === "rejected" || latest.status === "cancelled"
}

// the donation the giver already has for this request, or a new offer when there isn't one
// or the last one failed; a reserved or completed request takes no more offers, though the
// giver it is reserved for or completed by still sees theirs
export async function offerDonation(db: Firestore, giverUid: string, post: RequestPost) {
  const latest = getLatest(await getGifts(db, giverUid, post.id))
  if (latest && !canOfferAgain(latest)) {
    return { id: latest.id, created: false }
  }
  const postSnapshot = await getDoc(doc(db, "posts", post.id))
  const requestStatus = postSnapshot.exists() ? getRequestStatus(postSnapshot.data()) : "open"
  if (requestStatus === "completed") throw new Error(REQUEST_COMPLETED)
  if (requestStatus === "reserved") throw new Error(REQUEST_RESERVED)
  const attempt = latest ? latest.attempt + 1 : 0
  const id = getDonationId(post.id, giverUid, attempt)
  try {
    await setDoc(doc(db, "donations", id), {
      postId: post.id,
      postTitle: post.title,
      giverUid,
      requesterUid: post.uid,
      chatId: getChatId(giverUid, post.uid),
      attempt,
      status: "requested",
      giverSent: false,
      requesterReceived: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      closedAt: null,
    })
  } catch (error) {
    // a double click or a second tab may have made the same offer first
    const current = getLatest(await getGifts(db, giverUid, post.id))
    if (current && !isClosed(current.status)) {
      return { id: current.id, created: false }
    }
    throw error
  }
  await notify(db, giverUid, post.uid, `I'd like to give you "${post.title}". Please accept or reject my offer.`)
  return { id, created: true }
}

// read and written in one transaction, so the second delivery confirmation always sees the first;
// accepting a donation reserves its request, cancelling it reopens the request, and completing
// it marks the request completed, each in the same write
export async function updateDonation(db: Firestore, uid: string, id: string, action: DonationAction, { silent = false } = {}) {
  const ref = doc(db, "donations", id)
  const { donation, transition } = await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists()) throw new Error("This donation no longer exists")
    const donation = fromSnapshot(snapshot)
    const transition = getTransition(donation, uid, action)
    if (!transition) throw new Error("This donation has changed, so that is no longer possible")
    const postRef = doc(db, "posts", donation.postId)
    // the request may have been removed since the offer was made
    const touchesPost = action === "accept" || transition.status === "completed" || transition.status === "cancelled"
    const post = touchesPost ? await transaction.get(postRef) : null
    const requestStatus = post?.exists() ? getRequestStatus(post.data()) : null
    const reservedForThis = requestStatus === "reserved" && post?.data()?.reservedBy === id
    if (action === "accept" && requestStatus === null) {
      throw new Error("This donation's request has been deleted, so it can no longer be accepted")
    }
    if (action === "accept" && requestStatus === "completed") {
      throw new Error("This donation's request has already been fulfilled by someone else")
    }
    if (action === "accept" && requestStatus === "reserved") {
      throw new Error("This donation's request has already accepted someone else's offer")
    }
    const { message, ...fields } = transition
    transaction.update(ref, {
      ...fields,
      updatedAt: serverTimestamp(),
      ...(isClosed(fields.status) ? { closedAt: serverTimestamp() } : {}),
    })
    if (action === "accept") {
      transaction.update(postRef, { status: "reserved", reservedBy: id })
    }
    if (transition.status === "cancelled" && reservedForThis) {
      transaction.update(postRef, { status: "open", reservedBy: deleteField() })
    }
    if (transition.status === "completed" && (requestStatus === "open" || reservedForThis)) {
      transaction.update(postRef, { status: "completed", completedBy: id })
    }
    return { donation, transition }
  })
  if (!silent) {
    await notify(db, uid, partnerOf(donation, uid), transition.message)
  }
  return transition.status
}

// offers still waiting for an answer when their request was completed by another donation or
// deleted are closed as inactive by whichever side sees them first; the other giver can't be
// reached from the write that did it, so this happens when either side's donation list loads
export async function closeInactiveOffers(db: Firestore, donations: Donation[]) {
  const pending = donations.filter((donation) => donation.status === "requested")
  const postIds = [...new Set(pending.map((donation) => donation.postId))]
  const posts = await Promise.all(postIds.map((postId) => getDoc(doc(db, "posts", postId))))
  const gone = new Set(posts
    .filter((post) => !post.exists() || getRequestStatus(post.data()) === "completed")
    .map((post) => post.id))
  const stale = pending.filter((donation) => gone.has(donation.postId))
  await Promise.all(stale.map((donation) => runTransaction(db, async (transaction) => {
    const ref = doc(db, "donations", donation.id)
    const snapshot = await transaction.get(ref)
    // the requester may have answered it meanwhile
    if (!snapshot.exists() || snapshot.data().status !== "requested") return
    transaction.update(ref, { status: "inactive", updatedAt: serverTimestamp(), closedAt: serverTimestamp() })
  }).catch((error) => console.error(`donations/${donation.id} not closed as inactive:`, error))))
  return stale.map((donation) => donation.id)
}

// every donation the user gives or receives, kept up to date
export function subscribeDonations(db: Firestore, uid: string, onChange: (donations: Donation[]) => void) {
  // two separate queries instead of or(), so each one matches the security rules exactly
  const given = new Map<string, Donation>()
  const received = new Map<string, Donation>()
  function listen(field: "giverUid" | "requesterUid", into: Map<string, Donation>) {
    return onSnapshot(query(collection(db, "donations"), where(field, "==", uid)), (snapshot) => {
      into.clear()
      for (const donation of snapshot.docs) into.set(donation.id, fromSnapshot(donation))
      const donations = [...given.values(), ...received.values()]
      donations.sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0))
      onChange(donations)
    }, (error) => console.error(`donations where ${field} == uid:`, error))
  }
  const unsubscribeGiven = listen("giverUid", given)
  const unsubscribeReceived = listen("requesterUid", received)
  return () => {
    unsubscribeGiven()
    unsubscribeReceived()
  }
}

// blocking someone cancels the open donations between you, see CLAUDE.md
// ones that already have a delivery confirmation become disputed instead
export async function cancelDonationsBetween(db: Firestore, uid: string, otherUid: string) {
  const snapshots = await Promise.all([
    getDocs(query(collection(db, "donations"), where("giverUid", "==", uid), where("requesterUid", "==", otherUid))),
    getDocs(query(collection(db, "donations"), where("requesterUid", "==", uid), where("giverUid", "==", otherUid))),
  ])
  const open = snapshots.flatMap((snapshot) => snapshot.docs.map(fromSnapshot))
    .filter((donation) => getTransition(donation, uid, "cancel"))
  // no message, as you've just blocked them
  await Promise.all(open.map((donation) => updateDonation(db, uid, donation.id, "cancel", { silent: true })))
}
